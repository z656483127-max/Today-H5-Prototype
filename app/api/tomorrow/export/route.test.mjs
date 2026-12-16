// app/api/tomorrow/export/route.test.mjs —— PR-08「导出我的数据」验收（GET /api/tomorrow/export）
//
// 合同（本文件逐条断言）：
//   ① 只本人：未登录 401；他人身份（demo 伪造会话）403；authn 双账号各自导出只含本人条目，
//      不含他人 id/文本（记忆/任务/偏好/卡片索引逐块核）；
//   ② 结构完整：object/schemaVersion/generatedAt/ownerId/scope/counts + memory/tasks/preferences/cards
//      四块齐全（另含 agentTasks/relations/agentTaskBudget），chat 原文/密钥不在导出内（notice 明示，
//      且响应体不含测试里种下的他人文本）；
//   ③ 只读：导出前后 memory.json、tck/index.json 逐字节不变（不 touchVisit、不写任何存储）；
//   ④ 响应合同：application/json + Content-Disposition attachment + Cache-Control: private, no-store。
//
// 运行（仓库根）：node --test app/api/tomorrow/export/route.test.mjs
// 本文件不登记进 scripts/p5-manifest.json（p5 清单冻结、避免与并行改动争抢同一份清单）；
// 它直接 node --test 可复跑，作为本卡验收证据，未进 p5 全量门禁这一点在交付报告里如实写明。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tomorrowPageSource, tomorrowHtmlSource } from '../../../../scripts/lib/page-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-export-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(data, 'store'),
  LEGACY_STORE_DIR: path.join(data, 'legacy'),
  P5_STORE_PATH: path.join(data, 'p5.sqlite'),
  TOMORROW_AUTHN_DB: path.join(data, 'authn.sqlite'),
  TOMORROW_MEMORY_PATH: path.join(data, 'memory.json'),
  TOMORROW_RELATIONS_PATH: path.join(data, 'relations.json'),
  TOMORROW_STATE_PATH: path.join(data, 'state.json'),
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_DEMO_ACTOR: 'export-demo-owner',
  TOMORROW_BUSINESS_TZ: 'Asia/Shanghai',
  P5_SESSION_SECRET: 'export-route-test-only-secret',
  RATE_LIMIT_MAX: '1000',
  SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '0',
});
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });
if (process.cwd() !== ROOT) process.chdir(ROOT); // sqlite 迁移/夹具目录按仓库根解析

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') return next('next/server.js', context);
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      const filename = [base, base + '.js', path.join(base, 'index.js')].find((file) => fs.existsSync(file));
      if (filename) return { url: pathToFileURL(filename).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
test.after(() => {
  hooks.deregister();
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  fs.rmSync(data, { recursive: true, force: true });
});

// 迁移触发：先拿 sqlite 句柄建表，再取 store 门面
const { ensureSqlite } = await import('../../../../server/store/sqlite.js');
ensureSqlite();
const { storeForOwner } = await import('@/server/tomorrow/application/persistence');
const { upsertPref } = await import('@/server/tomorrow/application/preferences');
const { createMemoryStore } = await import('@/server/tomorrow/application/x9Ideas');
const { createTckBundleStore, defaultTckDir } = await import('@/server/tck/store/index.mjs');
const { issueSession } = await import('@/server/p5/auth.js');
const { provisionAccount } = await import('@/server/tomorrow/authn/index.js');
const exportRoute = await import('./route.js');

const DEMO = process.env.TOMORROW_DEMO_ACTOR;
const tck = () => createTckBundleStore({ dir: defaultTckDir() });
const mem = () => createMemoryStore();
const hashOf = (ch) => ch.repeat(64);
function get(headers = {}) {
  return exportRoute.GET(new Request('http://127.0.0.1:3912/api/tomorrow/export', { headers }));
}
async function readBody(response) {
  const raw = await response.text();
  return { raw, json: JSON.parse(raw) };
}

// ---------------- ① demo 单 owner：401/403 + 结构 + 只本人 + 只读 ----------------
test('DEMO-1 未登录 401、他人会话 403，且都不触达数据', async () => {
  const noSession = await get();
  assert.equal(noSession.status, 401);
  assert.equal((await noSession.text()).includes('export-demo'), false);
  const forged = await get({ 'x-p5-session': issueSession('someone-else') });
  assert.equal(forged.status, 403);
});

test('DEMO-2 结构完整 + 只含本人：记忆/任务/偏好/卡片索引四块齐全且计数自洽', async () => {
  const owner = 'export-demo-owner';
  const other = 'export-other-owner';
  // 种子：本人 + 他人各一份（记忆/任务/偏好/卡片），导出只该出现本人
  mem().save(owner, { text: '本人偏好早上喝黑咖啡', scope: 'global', certainty: 'stated' });
  mem().save(owner, { text: '本人下周三去杭州出差', scope: 'global', certainty: 'stated' });
  mem().save(other, { text: '他人账号的秘密记忆串', scope: 'global', certainty: 'stated' });
  const taskA = storeForOwner(owner).tasks.create({ id: 'task-export-demo-a', name: '本人导出任务甲', status: 'succeeded' });
  assert.equal(taskA.ok, true);
  upsertPref(storeForOwner(owner), { text: '导出偏好：回答简洁', actor: owner });
  const tstore = tck();
  assert.equal(tstore.save({ hash: hashOf('a'), zip: Buffer.from('zip-a'), ownerId: owner, cardId: 'card-export-a', title: '本人卡片甲' }).ok, true);
  assert.equal(tstore.save({ hash: hashOf('b'), zip: Buffer.from('zip-b'), ownerId: other, cardId: 'card-export-b', title: '他人卡片乙' }).ok, true);

  const beforeMemory = fs.existsSync(process.env.TOMORROW_MEMORY_PATH) ? fs.readFileSync(process.env.TOMORROW_MEMORY_PATH) : null;
  const beforeCards = fs.readFileSync(path.join(defaultTckDir(), 'index.json'));

  const response = await get({ 'x-p5-session': issueSession(owner) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /^application\/json/);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.match(response.headers.get('content-disposition') || '', /^attachment; filename="tomorrow-my-data-\d{4}-\d{2}-\d{2}\.json"$/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');

  const { json, raw } = await readBody(response);
  // 结构
  assert.equal(json.object, 'owner-data-export');
  assert.equal(json.schemaVersion, 'owner-data-export/1');
  assert.equal(json.scope, 'self');
  assert.equal(json.ownerId, owner);
  assert.ok(!Number.isNaN(Date.parse(json.generatedAt)), 'generatedAt 必须是 ISO 时间');
  assert.equal(typeof json.notice, 'string');
  for (const key of ['memory', 'tasks', 'preferences', 'cards']) {
    assert.ok(key in json, '缺少导出块：' + key);
  }
  assert.ok(Array.isArray(json.memory.facts) && Array.isArray(json.memory.histories) && Array.isArray(json.memory.profiles));
  assert.ok(Array.isArray(json.memory.archived) && Array.isArray(json.memory.superseded));
  assert.ok(Array.isArray(json.tasks));
  assert.ok(Array.isArray(json.preferences));
  assert.ok(Array.isArray(json.cards.days) && Array.isArray(json.cards.pins));
  // 计数自洽
  const cardCount = json.cards.days.reduce((n, d) => n + (d.items?.length || 0) + (d.hidden?.length || 0), 0);
  assert.equal(json.counts.memory, json.memory.facts.length);
  assert.equal(json.counts.tasks, json.tasks.length);
  assert.equal(json.counts.preferences, json.preferences.length);
  assert.equal(json.counts.cards, cardCount);
  // 只本人
  assert.ok(json.memory.facts.some((f) => f.text.includes('黑咖啡')));
  assert.ok(!raw.includes('他人账号的秘密记忆串'), '记忆泄露了他人条目');
  assert.ok(!raw.includes('他人卡片乙'), '卡片索引泄露了他人卡片');
  assert.ok(json.tasks.some((t) => t.id === 'task-export-demo-a'));
  assert.ok(!raw.includes('task-export-other'), '任务泄露了他人条目');
  assert.ok(json.preferences.some((p) => String(p.text).includes('回答简洁')));
  // 只读：导出前后权威文件逐字节不变
  const afterMemory = fs.existsSync(process.env.TOMORROW_MEMORY_PATH) ? fs.readFileSync(process.env.TOMORROW_MEMORY_PATH) : null;
  assert.deepEqual(afterMemory, beforeMemory, '导出不得写 memory.json');
  assert.deepEqual(fs.readFileSync(path.join(defaultTckDir(), 'index.json')), beforeCards, '导出不得写 tck/index.json（touchVisit 等写口不应被调用）');
});

// ---------------- ③ 接线与文案静态契约（PR-08 入口可用性 + PR-03 告知） ----------------
test('WIRING-1 账号模式可用性 + 前端入口 + PR-03 第三方处理告知已落地', () => {
  // 账号模式下 middleware 只放行 SCOPED_APIS 登记过的 /api/tomorrow/<首段>；缺 'export' 即 404 门禁。
  const middlewareSrc = fs.readFileSync(path.join(ROOT, 'middleware.js'), 'utf8');
  const scoped = /const SCOPED_APIS = new Set\(\[([\s\S]*?)\]\);/.exec(middlewareSrc);
  assert.ok(scoped, 'SCOPED_APIS 声明存在');
  assert.match(scoped[1], /'export'/, "SCOPED_APIS 必须含 'export'（否则账号模式 404 authn.route_unavailable）");

  // 我的页入口：页面只加一个 script 标签，按钮由独立小文件注入（tomorrow.html 行数门不涨）
  const tomorrow = tomorrowPageSource();
  // B2：旧 defer 脚本已按组打成 hashed bundle；仍然只允许出现一次（直连标签或 defer bundle 二选一）。
  const rawExportTag = '<script src="/tomorrow-export.js" defer></script>';
  if (tomorrow.includes(rawExportTag)) {
    assert.equal(tomorrow.split(rawExportTag).length - 1, 1, '导出脚本标签只允许一处');
  } else {
    const bundleRefs = [
      /data-tm-bundle="defer" src="(\/build\/classic\/classic-defer-[^"]+\.js)"/.exec(tomorrow)?.[1],
      /data-tm-lazy="defer-lazy" data-src="(\/build\/classic\/classic-defer-lazy-[^"]+\.js)"/.exec(tomorrow)?.[1],
    ].filter(Boolean);
    assert.ok(bundleRefs.length, '导出脚本标签未接线（缺少 defer / defer-lazy bundle）');
    const bundle = bundleRefs.map((ref) => fs.readFileSync(path.join(ROOT, 'public', ref.replace(/^\//, '')), 'utf8')).join('\n');
    assert.ok(bundle.includes('/api/tomorrow/export') && bundle.includes('window.TomorrowExport'),
      'defer/defer-lazy bundle 必须包含 tomorrow-export.js 的导出入口');
  }
  const lines = tomorrowHtmlSource().replace(/\r\n/g, '\n').split('\n');
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  assert.ok(lines.length <= 11200, 'tomorrow.html 行数门 ≤11200（E1 瘦身后新门限），实际 ' + lines.length);

  const client = fs.readFileSync(path.join(ROOT, 'public/tomorrow-export.js'), 'utf8');
  assert.match(client, /\/api\/tomorrow\/export/, '前端未调用导出接口');
  assert.match(client, /window\.TomorrowExport/, '未暴露可验收的导出入口');
  assert.match(client, /getElementById\('mineMore'\)/, '入口应挂在「我的」页 #mineMore 前');
  for (const status of ['401', '403', '404', '503']) {
    assert.ok(client.includes('res.status === ' + status), '前端未按 ' + status + ' 给出可读提示');
  }

  // PR-03：占位文案清零 + 第三方处理清单/本地存储/用户权利写清楚
  const login = fs.readFileSync(path.join(ROOT, 'public/user-login.html'), 'utf8');
  assert.doesNotMatch(login, /占位文案/, 'PR-03 占位文案必须清零');
  for (const token of ['DeepSeek', 'DashScope', '火山引擎', 'Tavily', '导出我的数据', '记忆库、向量检索索引', '保存期限', '你的权利']) {
    assert.ok(login.includes(token), '隐私政策/用户协议缺少关键披露：' + token);
  }
  assert.match(login, /对话.*DeepSeek|DeepSeek.*对话/, '未说明对话会发给 DeepSeek');
  assert.match(login, /本地.*不会整库发往第三方|不会整库发往第三方/, '未说明记忆/索引/备份只存本地');
});

// ---------------- ② authn 双账号：只本人（真实账号会话） ----------------
async function loginCookie(username, password) {
  const login = await import(pathToFileURL(path.join(ROOT, 'app/api/tomorrow/authn/login/route.js')).href);
  const request = new Request('http://127.0.0.1:3912/api/tomorrow/authn/login', {
    method: 'POST',
    headers: {
      'content-type': 'application/json', origin: 'http://127.0.0.1:3912', 'x-requested-with': 'fetch',
    },
    body: JSON.stringify({ username, password }),
  });
  const response = await login.POST(request);
  assert.equal(response.status, 200, 'login failed for ' + username);
  const setCookie = response.headers.get('set-cookie');
  assert.ok(/tomorrow_session=/.test(setCookie || ''));
  return setCookie.split(';', 1)[0];
}
async function getWithCookie(cookie) {
  return exportRoute.GET(new Request('http://127.0.0.1:3912/api/tomorrow/export', { headers: { cookie } }));
}

test('AUTHN-1 双账号各自导出只含本人数据，互不泄露', async () => {
  const password = 'export-fixture-passphrase';
  const suffix = Math.random().toString(16).slice(2, 8);
  process.env.TOMORROW_AUTHN_ENABLED = '1';
  try {
    const a = await provisionAccount({ username: 'export-a-' + suffix, password });
    const b = await provisionAccount({ username: 'export-b-' + suffix, password });
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    const cookieA = await loginCookie('export-a-' + suffix, password);
    const cookieB = await loginCookie('export-b-' + suffix, password);

    // 各自的记忆/任务/偏好/卡片
    mem().save(a.ownerId, { text: 'A 账号记忆：对花生过敏', scope: 'global', certainty: 'stated' });
    mem().save(b.ownerId, { text: 'B 账号记忆：周末去爬山', scope: 'global', certainty: 'stated' });
    assert.equal(storeForOwner(a.ownerId).tasks.create({ id: 'task-export-a-1', name: 'A 账号任务', status: 'succeeded' }).ok, true);
    assert.equal(storeForOwner(b.ownerId).tasks.create({ id: 'task-export-b-1', name: 'B 账号任务', status: 'succeeded' }).ok, true);
    upsertPref(storeForOwner(a.ownerId), { text: 'A 的偏好：先给结论', actor: a.ownerId });
    upsertPref(storeForOwner(b.ownerId), { text: 'B 的偏好：晚上少打扰', actor: b.ownerId });
    const tstore = tck();
    assert.equal(tstore.save({ hash: hashOf('c'), zip: Buffer.from('zip-c'), ownerId: a.ownerId, title: 'A 的卡片' }).ok, true);
    assert.equal(tstore.save({ hash: hashOf('d'), zip: Buffer.from('zip-d'), ownerId: b.ownerId, title: 'B 的卡片' }).ok, true);

    const ra = await getWithCookie(cookieA);
    assert.equal(ra.status, 200);
    const { raw: rawA, json: jsonA } = await readBody(ra);
    assert.equal(jsonA.ownerId, a.ownerId);
    assert.ok(jsonA.memory.facts.some((f) => f.text.includes('花生过敏')));
    assert.ok(!rawA.includes('周末去爬山'), 'A 导出泄露 B 记忆');
    assert.ok(!rawA.includes('B 账号任务') && !rawA.includes('task-export-b-1'), 'A 导出泄露 B 任务');
    assert.ok(!rawA.includes('晚上少打扰'), 'A 导出泄露 B 偏好');
    assert.ok(!rawA.includes('B 的卡片'), 'A 导出泄露 B 卡片');
    assert.ok(jsonA.tasks.some((t) => t.id === 'task-export-a-1'));
    assert.ok(jsonA.preferences.some((p) => String(p.text).includes('先给结论')));

    const rb = await getWithCookie(cookieB);
    assert.equal(rb.status, 200);
    const { raw: rawB, json: jsonB } = await readBody(rb);
    assert.equal(jsonB.ownerId, b.ownerId);
    assert.ok(jsonB.memory.facts.some((f) => f.text.includes('周末去爬山')));
    assert.ok(!rawB.includes('花生过敏'), 'B 导出泄露 A 记忆');
    assert.ok(!rawB.includes('task-export-a-1') && !rawB.includes('A 账号任务'), 'B 导出泄露 A 任务');
    assert.ok(!rawB.includes('先给结论'), 'B 导出泄露 A 偏好');
    assert.ok(!rawB.includes('A 的卡片'), 'B 导出泄露 A 卡片');

    // 无会话 / demo 会话令牌在账号模式一律 401（防降级）
    assert.equal((await get()).status, 401);
    assert.equal((await getWithCookie('tomorrow_session=forged')).status, 401);
    assert.equal((await get({ 'x-p5-session': issueSession('demo-operator') })).status, 401);
  } finally {
    delete process.env.TOMORROW_AUTHN_ENABLED;
  }
});

test('关系图谱进导出：只本人、去掉 actor 字段、计数自洽（B3 自动生长后属个人数据，cc 2026-12-08）', async () => {
  const { createRelationStore } = await import('@/server/tomorrow/application/relations');
  const rs = createRelationStore();
  rs.upsert('rel-owner', { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: '老婆' });
  rs.upsert('rel-other', { from: '我', to: '别人家', kind: 'fact', depth: 'core' });
  const out = exportRoute.collectOwnerExport('rel-owner');
  assert.equal(out.counts.relations, 1);
  assert.equal(out.relations[0].to, '王丽'); assert.equal(out.relations[0].label, '老婆');
  assert.equal(out.relations[0].actor, undefined);
  assert.ok(!JSON.stringify(out).includes('别人家'));
  assert.match(out.sources.relations, /relations\.json/);
});

// ---------------- ② 预算账本进导出（cc 复核 ③，2026-12-08） ----------------
test('预算账本进导出：只本人、含 task.run 与 A5 子账、只读不建账、账本缺失也有空块', () => {
  const owner = 'export-budget-owner';
  const other = 'export-budget-other';
  const budgetFile = path.join(process.env.STORE_DATA_DIR, 'agent-task-budget.json');
  const ledger = {
    version: 1,
    actors: {
      [owner]: {
        day: '2026-12-08', runs: 2, tokens: 1500, accounted: { 'task-budget-1': 1500 },
        jobs: {
          'verify.check': { runs: 1, tokens: 23000, accounted: {} },
          'proactive.shadow': { runs: 2, tokens: 120, accounted: {} },
          'memory.relations': { runs: 3, tokens: 1500, accounted: {} },
        },
      },
      [other]: { day: '2026-12-08', runs: 9, tokens: 999999, accounted: { 'task-other': 999999 }, jobs: { 'verify.check': { runs: 9, tokens: 1, accounted: {} } } },
    },
  };
  fs.writeFileSync(budgetFile, JSON.stringify(ledger, null, 2), 'utf8');
  const before = fs.readFileSync(budgetFile);

  const out = exportRoute.collectOwnerExport(owner);
  assert.equal(out.agentTaskBudget.available, true);
  assert.equal(out.agentTaskBudget.day, '2026-12-08');
  assert.equal(out.agentTaskBudget.runs, 2);
  assert.equal(out.agentTaskBudget.tokens, 1500);
  assert.equal(out.agentTaskBudget.jobs['verify.check'].runs, 1);
  assert.equal(out.agentTaskBudget.jobs['proactive.shadow'].tokens, 120);
  assert.equal(out.agentTaskBudget.jobs['memory.relations'].runs, 3);
  assert.ok(!Number.isNaN(Date.parse(out.generatedAt)));
  assert.equal(out.counts.agentTaskBudgetRuns, 2);
  assert.match(out.sources.agentTaskBudget, /agent-task-budget\.json/);
  assert.ok(JSON.stringify(out).includes('预算账本'));
  assert.ok(!JSON.stringify(out).includes('999999'), '他人预算账不得进导出');
  assert.ok(!JSON.stringify(out).includes(other));
  assert.deepEqual(fs.readFileSync(budgetFile), before, '导出不得写预算账本（不建账/不对账）');

  // 账本文件不存在：仍有空块（available=false, 零值），且导出不得创建该文件
  fs.rmSync(budgetFile);
  const empty = exportRoute.collectOwnerExport(owner);
  assert.deepEqual(empty.agentTaskBudget, { available: false, day: null, runs: 0, tokens: 0, jobs: {} });
  assert.equal(empty.counts.agentTaskBudgetRuns, 0);
  assert.equal(fs.existsSync(budgetFile), false, '导出不得创建 agent-task-budget.json');

  // 账本损坏：导出 fail-closed（抛错 → 路由 503），不返回别的账号或半成品
  fs.writeFileSync(budgetFile, '{not-json', 'utf8');
  assert.throws(() => exportRoute.collectOwnerExport(owner), /预算|budget|unavailable/);
  fs.rmSync(budgetFile);
});
