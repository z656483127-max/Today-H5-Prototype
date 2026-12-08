// H10 泳道C 安全加固回归测试（新增）：
//  ① middleware / P5 会话签名的密钥比较必须恒时（禁止回退为 !== 短路比较）
//  ② 天气获取失败必须显式失败，不得把默认值伪装成真实天气
//  ③ .gitignore 必须忽略本地运行态 .data/
// 隔离：不读写 .data/（临时目录注入），不启服务，不联网（fetch 用 stub 替换）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hardening-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
delete process.env.OPERATOR_KEY;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

// middleware 依赖 next/server（Next 打包期解析）；纯 node 测试里用解析钩子映射到 next/server.js。
const hasRegisterHooks = typeof module.registerHooks === 'function';
if (hasRegisterHooks) {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

// llm.js captures the key on import. Model tests use only an intercepted fetch.
process.env.DEEPSEEK_API_KEY = 'sk-placeholder-coverage';
process.env.REAL_MODEL_ENABLED = '0';
// Source transport tests below exercise provider responses with observation enabled.
process.env.REAL_OBSERVATION_ENABLED = '1';
const sources = await import('./sources.js');
const { staticCards, generateBatch, todayCards } = await import('./cards.js');
const { todayKey } = await import('./store.js');
const { executeTool } = await import('./tools.js');
const auth = await import('../server/p5/auth.js');

test.after(() => {
  delete process.env.OPERATOR_KEY;
  fs.rmSync(dir, { recursive: true, force: true });
});

// 包一层，避免 middleware 的 [req] 日志污染测试输出。
function silenceLog(t) {
  const orig = console.log;
  console.log = () => {};
  t.after(() => { console.log = orig; });
}

// ---------------- ① 恒时比较 ----------------

test('源码守卫：middleware.js 与 server/p5/auth.js 均使用恒时比较且不再有 !== 比较', () => {
  const mw = fs.readFileSync(path.join(ROOT, 'middleware.js'), 'utf8');
  const au = fs.readFileSync(path.join(ROOT, 'server', 'p5', 'auth.js'), 'utf8');

  assert.match(mw, /timingSafeEqual/, 'middleware 必须使用恒时比较实现');
  assert.match(mw, /a\.length !== b\.length/, 'middleware 必须先比较长度');
  assert.doesNotMatch(mw, /provided !== key/, 'middleware 不得回退为 !== 比较');

  assert.match(au, /timingSafeEqual/, 'auth 必须使用 crypto.timingSafeEqual');
  assert.match(au, /ba\.length !== bb\.length/, 'auth 必须先比较长度再 timingSafeEqual');
  assert.doesNotMatch(au, /sig !== expect/, 'auth 不得回退为 !== 比较');
});

test('.gitignore：本地运行态 .data/ 已被忽略（不删除已跟踪文件）', () => {
  const gi = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(gi, /^\.data\/$/m, '.gitignore 必须包含 .data/ 规则');
});

test('auth.verifySession：等长伪造/长度不符/垃圾输入一律拒绝且不抛错', () => {
  const SEC = 'test-secret-h10';
  const token = auth.issueSession('alice', { secret: SEC, now: 1000, ttlMs: 60e3 });
  assert.equal(auth.verifySession(token, { secret: SEC, now: 2000 }).actor, 'alice');

  const last = token.at(-1);
  const tampered = token.slice(0, -1) + (last === 'A' ? 'B' : 'A'); // 等长、不同字节
  const r1 = auth.verifySession(tampered, { secret: SEC, now: 2000 });
  assert.equal(r1.ok, false);
  assert.equal(r1.error, 'bad signature');

  const [payload, sig] = token.split('.');
  assert.equal(auth.verifySession(payload + '.' + sig + 'x', { secret: SEC, now: 2000 }).ok, false, '签名更长不抛错');
  assert.equal(auth.verifySession(payload + '.' + sig.slice(0, -1), { secret: SEC, now: 2000 }).ok, false, '签名更短不抛错');
  assert.equal(auth.verifySession(payload + '.' + 'x'.repeat(sig.length), { secret: SEC, now: 2000 }).ok, false, '等长伪造拒绝');

  const garbage = [12345, null, undefined, {}, [], '', '.', 'a.b.c', 'x'.repeat(500), 'a.'.repeat(10)];
  for (const g of garbage) {
    assert.doesNotThrow(() => auth.verifySession(g, { secret: SEC, now: 0 }), `垃圾输入不得抛错: ${String(g).slice(0, 16)}`);
    assert.equal(auth.verifySession(g, { secret: SEC, now: 0 }).ok, false);
  }

  assert.equal(auth.verifySession(token, { secret: SEC, now: 1000 + 60e3 + 1 }).error, 'expired');
  assert.equal(auth.verifySession(token, { secret: 'other', now: 2000 }).ok, false);
  assert.equal(auth.verifySession(token, { now: 2000 }).error, 'secret not configured');
});

test('middleware：错误/等长伪造/长度不符 x-operator-key 一律 401，正确 key 放行', { skip: hasRegisterHooks ? false : 'Node 缺少 module.registerHooks，跳过 middleware 行为测试' }, async (t) => {
  silenceLog(t);
  const KEY = 'correct-horse-battery-staple-32chars';
  process.env.OPERATOR_KEY = KEY;
  t.after(() => { delete process.env.OPERATOR_KEY; });

  const { NextRequest } = await import('next/server');
  const { middleware } = await import('../middleware.js');

  const call = (headers = {}) => middleware(new NextRequest('http://localhost/api/secret', { headers }));

  const cases = [
    ['缺失', {}],
    ['错误等长', { 'x-operator-key': 'x'.repeat(KEY.length) }],
    ['错误更短', { 'x-operator-key': 'x' }],
    ['错误更长', { 'x-operator-key': KEY + 'x' }],
    ['前缀匹配但不等', { 'x-operator-key': KEY.slice(0, -1) }],
  ];
  for (const [name, headers] of cases) {
    const res = await call(headers);
    assert.equal(res.status, 401, `${name} 应 401`);
    const body = await res.json();
    assert.equal(body.code, 'auth.required');
    assert.match(res.headers.get('x-request-id') || '', /^[A-Za-z0-9_-]{8,64}$/);
  }

  const ok = await call({ 'x-operator-key': KEY });
  assert.equal(ok.status, 200, '正确 key 放行');
  assert.match(ok.headers.get('x-request-id') || '', /^[A-Za-z0-9_-]{8,64}$/);

  // cookie 通道等价（provided 为空串/undefined 时不得抛错）
  const viaCookie = await call({ cookie: `operator_key=${KEY}` });
  assert.equal(viaCookie.status, 200, 'cookie 通道放行');

  // /api/health 白名单
  const health = await middleware(new NextRequest('http://localhost/api/health'));
  assert.equal(health.status, 200, '公开路径无需 key');

  // 未配置 OPERATOR_KEY：鉴权关闭（保持既有语义）
  delete process.env.OPERATOR_KEY;
  const open = await call({ 'x-operator-key': 'anything' });
  assert.equal(open.status, 200, '未配置 key 时鉴权关闭');
});

// ---------------- ② 天气失败不伪造 ----------------

test('sources.getWeather：fetch 抛错/非 200 → ok:false 且温度类字段全为 null', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  globalThis.fetch = async () => { throw new Error('ECONNREFUSED'); };
  const w = await sources.getWeather();
  assert.equal(w.ok, false);
  assert.equal(typeof w.error, 'string');
  for (const k of ['temp', 'humidity', 'wind', 'code', 'today', 'tomorrow']) {
    assert.equal(w[k], null, `${k} 必须为 null（不得伪造）`);
  }
  assert.equal(sources.isWeatherUsable(w), false);

  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const w2 = await sources.getWeather();
  assert.equal(w2.ok, false);
  assert.equal(w2.temp, null);
  assert.match(w2.error, /http 503/);
});

test('sources.getWeather：成功 → 数值就绪；weatherText 失败文案无温度、成功文案含温度', async (t) => {
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });

  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      current: { temperature_2m: 18.4, relative_humidity_2m: 61, wind_speed_10m: 3.2, weather_code: 2 },
      daily: { temperature_2m_max: [21, 22], temperature_2m_min: [13, 14], precipitation_probability_max: [10, 20] },
    }),
  });
  const ok = await sources.getWeather();
  assert.equal(ok.ok, true);
  assert.equal(ok.temp, 18.4);
  assert.equal(sources.isWeatherUsable(ok), true);
  const okText = sources.weatherText(ok);
  assert.match(okText, /上海/);
  assert.match(okText, /°C/);
  assert.doesNotMatch(okText, /天气获取失败/);

  const failed = { city: '上海', ok: false, error: 'ECONNREFUSED', temp: null, humidity: null, wind: null, code: null, today: null, tomorrow: null };
  const failText = sources.weatherText(failed);
  assert.equal(failText, '天气获取失败');
  assert.doesNotMatch(failText, /°C/);
  // 残缺数据（ok:true 但缺今日/明日）也不得渲染为真实天气
  assert.equal(sources.weatherText({ ok: true, city: '上海', temp: 20, code: 0, today: null, tomorrow: null }), '天气获取失败');
});

test('cards.staticCards：天气失败不渲染数值天气卡，成功才渲染温度', () => {
  const news = { ok: false, source: 'fallback', items: ['a', 'b', 'c'] };
  const agenda = [{ time: '10:00', text: '周会' }];

  const failedWeather = { city: '上海', ok: false, error: 'ECONNREFUSED', temp: null, humidity: null, wind: null, code: null, today: null, tomorrow: null };
  const failCtx = { weather: failedWeather, news, agenda, weatherText: sources.weatherText(failedWeather) };
  const failCards = staticCards(failCtx, 'batch-fail');
  assert.equal(failCards.length, 3, '仍保留 3 张卡（天气失败不塌成全空）');
  const weatherCard = failCards[0];
  assert.equal(weatherCard.kind, 'weather');
  assert.match(weatherCard.subtitle, /天气获取失败/);
  const failBody = JSON.stringify(weatherCard.body);
  assert.doesNotMatch(failBody, /°C/, '失败卡不得出现温度');
  assert.doesNotMatch(failBody, /null/, '失败卡不得渲染 null');
  assert.doesNotMatch(failBody, /\d{1,2}~\d{1,2}/, '失败卡不得出现温度区间');
  assert.deepEqual(weatherCard.actions, [], '失败卡不提供基于伪造数据的行动');

  // 连 weather 对象都没有时也不能抛错
  const emptyCtx = { weather: undefined, news, agenda, weatherText: '天气获取失败' };
  assert.equal(staticCards(emptyCtx, 'batch-empty').length, 3);

  const okWeather = { city: '上海', ok: true, temp: 18.4, humidity: 61, wind: 3.2, code: 2, today: { max: 21, min: 13, rain: 10 }, tomorrow: { max: 22, min: 14, rain: 20 } };
  const okCtx = { weather: okWeather, news, agenda, weatherText: sources.weatherText(okWeather) };
  const okCards = staticCards(okCtx, 'batch-ok');
  assert.equal(okCards.length, 3);
  assert.match(JSON.stringify(okCards[0].body), /°C/);
  assert.equal(okCards[0].subtitle, sources.weatherText(okWeather));
});

// 本文件仅以上范围；限流接线 helper 用例见 lib/rateLimit-actor-endpoint.test.mjs

test('资讯：RSS 全部失败时数据与聊天工具显式报错并清空标题', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('offline', { status: 503 }));
  const failed = await sources.getNews();
  assert.deepEqual(failed, { ok: false, code: 'news.unavailable', source: null, items: [] });
  const result = await executeTool('news_search', {}, {});
  assert.equal(result.ok, false);
  assert.equal(result.code, failed.code);
  assert.equal(result.text, '资讯源暂时不可用，未取得新闻标题。');
  assert.deepEqual(result.data, failed);
});

test('资讯：仅展示真实 RSS 标题和来源；旧失败对象不生成展开操作', async (t) => {
  let calls = 0;
  const xml = '<rss><channel><item><title>实测甲</title></item><item><title>实测乙</title></item><item><title>实测丙</title></item></channel></rss>';
  t.mock.method(globalThis, 'fetch', async () => new Response(++calls === 1 ? '<rss/>' : xml));
  const news = await sources.getNews();
  assert.equal(news.ok, true);
  assert.equal(news.source, 'https://www.36kr.com/feed');
  const newsCard = (value) => staticCards({ news: value, agenda: [] }).find((c) => c.kind === 'news');
  assert.deepEqual(newsCard(news).body[0].items, ['实测甲', '实测乙', '实测丙']);
  assert.equal(newsCard(news).actions[0].payload, '展开：实测甲');
  const oldFailure = newsCard({ ok: false, source: 'fallback', items: ['遗留样例'] });
  assert.deepEqual(oldFailure.actions, []);
  assert.match(oldFailure.subtitle, /不可用/);
  assert.doesNotMatch(JSON.stringify(oldFailure), /遗留样例|undefined/);
});

test('资讯：模型收到 RSS 失败信息，模型生成的无依据新闻不能成为成功的卡片', async (t) => {
  const previous = process.env.REAL_MODEL_ENABLED;
  process.env.REAL_MODEL_ENABLED = '1';
  t.after(() => { if (previous === undefined) delete process.env.REAL_MODEL_ENABLED; else process.env.REAL_MODEL_ENABLED = previous; });
  const prompts = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (!String(url).endsWith('/chat/completions')) return new Response('offline', { status: 503 });
    prompts.push(JSON.parse(opts.body).messages.at(-1).content);
    const candidate = (kind, title) => ({ kind, title, body: [{ type: 'text', text: title }] });
    const content = JSON.stringify({ cards: [candidate('news', '无依据的突发标题'), candidate('brief', '测试日程')] });
    return Response.json({ choices: [{ message: { content } }], usage: {} });
  });
  const store = { batches: [], memories: [], cards: [], settings: {} };
  const { cards } = await generateBatch(store);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /RSS 获取失败/);
  const info = cards.find((c) => c.kind === 'news');
  assert.match(info.subtitle, /不可用/);
  assert.deepEqual(info.actions, []);
  assert.doesNotMatch(JSON.stringify(store.cards), /无依据的突发标题/);
});

test('资讯：旧卡片在当日列表和批次重放时降级，历史记录保留原值', async () => {
  const date = todayKey();
  const sample = { id: 'c1', kind: 'news', title: '示例标题', subtitle: '来源：内置样例',
    body: [{ type: 'list', items: ['旧标题'] }], actions: [{ payload: '旧标题' }],
    meta: { source: 'static', batchId: 'b1', generatedAt: date + 'T12:00:00.000Z' } };
  const store = { batches: [{ id: 'b1', date, reason: 'manual' }], cards: [sample] };
  const hit = await generateBatch(store);
  assert.equal(hit.cached, true);
  for (const card of [todayCards(store)[0], hit.cards[0]]) {
    assert.equal(card.id, 'c1');
    assert.match(card.subtitle, /不可用/);
    assert.deepEqual(card.actions, []);
    assert.doesNotMatch(JSON.stringify(card), /旧标题|示例标题/);
  }
  assert.equal(store.cards[0].body[0].items[0], '旧标题');
});

test('19 旧卡片生成：观察默认关闭或显式关闭均零尝试，启用后只读取天气和 RSS', async (t) => {
  const previous = process.env.REAL_OBSERVATION_ENABLED;
  t.after(() => { process.env.REAL_OBSERVATION_ENABLED = previous; });
  const hosts = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    hosts.push(new URL(url).hostname);
    if (hosts.length === 1) return Response.json({
      current: { temperature_2m: 15.5, weather_code: 1 },
      daily: { temperature_2m_min: [12, 14], temperature_2m_max: [20, 23], precipitation_probability_max: [0, 1] },
    });
    return new Response('<rss><item><title>甲</title></item><item><title>乙</title></item><item><title>丙</title></item></rss>');
  });
  const fresh = () => ({ batches: [], memories: [], cards: [], settings: {} });
  for (const enabled of [undefined, '0']) {
    if (enabled === undefined) delete process.env.REAL_OBSERVATION_ENABLED;
    else process.env.REAL_OBSERVATION_ENABLED = enabled;
    const result = await generateBatch(fresh());
    assert.equal(result.cards.find((card) => card.kind === 'weather').actions.length, 0);
    assert.deepEqual(hosts, []);
  }
  process.env.REAL_OBSERVATION_ENABLED = '1';
  const result = await generateBatch(fresh());
  assert.deepEqual(hosts, ['api.open-meteo.com', 'sspai.com']);
  assert.match(result.cards.find((card) => card.kind === 'weather').subtitle, /15\.5/);
  assert.deepEqual(result.cards.find((card) => card.kind === 'news').body[0].items, ['甲', '乙', '丙']);
});
