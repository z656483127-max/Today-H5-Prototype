// R9.9 开局钩子：引导完成后的开场回复（钩子第一句 + 真实天气/城市/时段 + 称呼/身份/先盯什么/试说内容）。
// 纯函数由 public/js/tomorrow-opening-hook.js 提供；这里覆盖文案分支、钩子结构、天气阈值/贴士、12h 新鲜度、
// 时段（Asia/Shanghai）、诚实回退、隐私（不输出坐标/不编城市）、气泡长度与静态接线。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const require = createRequire(import.meta.url);
const H = require('../../public/js/tomorrow-opening-hook.js');

const HOUR = 3600 * 1000;
const at = (s) => Date.parse(s);
const NAME_ASK = '对了，我该怎么称呼你？在这儿随口告诉我就行，不说也不耽误用。';
// 天津附近坐标（仅用于 location 有效性检查；文案/ meta 均不输出）
const LOC = Object.freeze({ lat: 39.13, lon: 117.2, at: '2026-12-15T00:00:00.000Z' });
const MORNING = at('2026-12-15T08:00:00+08:00'); // 周二 08:00 Asia/Shanghai

/* R9.9 文案口径：第一句＝时段起势 + 钩子；第二句＝真实天气/城市+贴士（无天气则回退句）+ 承诺。 */
const LEADS = { morning: '一大早', forenoon: '上午了', noon: '大中午的', afternoon: '下午了', dusk: '傍晚了', evening: '天黑了', late: '都这个点了' };
const HOOK_TAIL = '，你关掉这个页面，我才开始上班；你盯着我，我反而干不了活。';
const PROMISE = '急的才来找你，不急的攒到早上。';
function hook(lead, name = '') { return (name ? name + '，' : '') + lead + HOOK_TAIL; }
function openNoWx(lead, name = '') { return hook(lead, name) + '你不在的时候，我也在替你留意——' + PROMISE; }
function openWx(lead, name, clause) { return hook(lead, name) + clause + '——' + PROMISE; }

function wx(nowMs, temp, text, ageHours = 0.5) {
  const atMs = nowMs - ageHours * HOUR;
  return { ok: true, temp, text, at: new Date(atMs).toISOString() };
}
function wxCity(nowMs, temp, text, city, ageHours = 0.5) {
  return { ...wx(nowMs, temp, text, ageHours), city };
}
function run(nowMs, overrides = {}) {
  return H.buildOpeningHook({ nowMs, location: LOC, ...overrides });
}
const allText = (r) => r.messages.map((m) => m.text).join('\n');
const botText = (r) => r.messages.filter((m) => m.role === 'bot').map((m) => m.text).join('\n');
const OLD_GREETINGS = ['早上好', '上午好', '中午好', '下午好', '傍晚好', '晚上好', '夜深了', '你好'];

/* ---------------------------------------------------------------------------
   A. 主路径：钩子第一句 + 真实天气/城市 → 具体贴士 + 承诺 + 关注落点
   --------------------------------------------------------------------------- */

test('开局钩子主场景：天津 5.4°C 阴 + 称呼 + focus → 第一句是反差钩子，再落到真实温度/贴士/关注落点，不编城市不出坐标', () => {
  const r = run(MORNING, { name: '阿澈', focus: '工作上的事', weather: wxCity(MORNING, 5.4, '阴', '天津') });
  assert.deepEqual(r.messages.map((m) => m.role + ':' + m.part), ['bot:opening', 'user:focus-echo', 'bot:focus-ack']);
  assert.equal(r.messages[0].text,
    '阿澈，一大早，你关掉这个页面，我才开始上班；你盯着我，我反而干不了活。天津现在 5°C、阴，出门多穿一件——急的才来找你，不急的攒到早上。');
  // 第一句就是钩子：不是问候寒暄，也不是「我是 Tomorrow」自我介绍；钩子在第一个句号前说完
  const firstSentence = r.messages[0].text.split('。')[0];
  assert.ok(firstSentence.includes('你关掉这个页面，我才开始上班'), '第一句要有「关掉页面才开始上班」的反差');
  assert.ok(firstSentence.includes('你盯着我，我反而干不了活'), '第一句要有「盯着我反而干不了活」的记忆点');
  for (const g of OLD_GREETINGS) {
    assert.ok(!r.messages[0].text.includes(g), '开场不再用普通寒暄：' + g);
  }
  assert.ok(!r.messages[0].text.includes('我是 Tomorrow'), '不再先做品牌自我介绍');
  assert.equal(r.messages[1].text, '先帮我盯：工作上的事');
  assert.equal(r.messages[2].text, '你选的「工作上的事」我先盯着了；有动静我先放明天页，没说的也留痕。');
  assert.equal(r.meta.period, '早上');
  assert.equal(r.meta.timeLead, LEADS.morning);
  assert.equal(r.meta.weekday, 2);
  assert.equal(r.meta.weekdayLabel, '周二');
  assert.equal(r.meta.branch, 'focus');
  assert.equal(r.meta.weatherUsed, true);
  assert.equal(r.meta.cityUsed, '天津');
  assert.equal(r.meta.weatherTempC, 5);
  assert.equal(r.meta.weatherText, '阴');
  assert.equal(r.meta.weatherCategory, 'overcast');
  assert.equal(r.meta.tip, '出门多穿一件');
  assert.equal(r.meta.asksName, false);
  assert.equal(r.meta.botBubbleCount, 2);
  // 隐私：文案与 meta 都没有经纬度/其他城市；meta 不放 location 原对象
  const dump = JSON.stringify(r);
  for (const leak of ['39.13', '117.2', '上海', 'Shanghai', '北京', '杭州']) {
    assert.ok(!dump.includes(leak), '不应出现坐标/未被授权城市：' + leak);
  }
  assert.ok(!('location' in r.meta) && !('lat' in r.meta) && !('lon' in r.meta));
  assert.ok(!/上海|北京|广州|深圳|杭州|成都|Shanghai/.test(allText(r)));
});

test('天气贴士 · 雨/雪/雷：雨带伞慢行、雪防滑保暖、雷雨带好伞，雨+冷同时给保暖；第二句仍接在钩子之后', () => {
  const rain = run(MORNING, { name: '小林', weather: wx(MORNING, 12.4, '小雨') });
  assert.equal(rain.messages[0].text, openWx(LEADS.morning, '小林', '你那边现在 12°C、小雨，出门带把伞，路上慢一点'));
  const rainCold = run(MORNING, { name: '阿澈', weather: wx(MORNING, 5, '中雨') });
  assert.equal(rainCold.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 5°C、中雨，带把伞，多穿一件，路上慢一点'));
  const snow = run(MORNING, { name: '阿澈', weather: wx(MORNING, -2.4, '小雪') });
  assert.equal(snow.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 -2°C、小雪，多穿一件，路上当心滑'));
  const storm = run(MORNING, { name: '阿澈', weather: wx(MORNING, 24, '雷阵雨') });
  assert.equal(storm.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 24°C、雷阵雨，带好伞，路上慢一点'));
  const hail = run(MORNING, { name: '阿澈', weather: wx(MORNING, 24, '雷阵雨伴冰雹') });
  assert.equal(hail.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 24°C、雷阵雨伴冰雹，带好伞，路上慢一点'));
  const fog = run(MORNING, { name: '阿澈', weather: wx(MORNING, 10, '雾') });
  assert.equal(fog.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 10°C、雾，路上慢一点，注意视线'));
  // 雨+热：带伞 + 补水，不硬加冬装
  const rainHot = run(MORNING, { name: '阿澈', weather: wx(MORNING, 33, '阵雨') });
  assert.match(rainHot.messages[0].text, /你那边现在 33°C、阵雨，带把伞，注意补水，路上慢一点——急的才来找你，不急的攒到早上。$/);
  assert.ok(!rainHot.messages[0].text.includes('多穿一件'));
});

test('天气阈值与取整：≤8°C 保暖、≥30°C 防晒补水，按 Math.round 后的显示温度判定', () => {
  const coldEdge = run(MORNING, { name: '阿澈', weather: wx(MORNING, 8.4, '阴') });
  assert.equal(coldEdge.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 8°C、阴，出门多穿一件'));
  assert.equal(coldEdge.meta.weatherTempC, 8);
  // 8.6 → 显示 9°C → 不算冷：不出现「多穿一件」
  const notCold = run(MORNING, { name: '阿澈', weather: wx(MORNING, 8.6, '阴') });
  assert.equal(notCold.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 9°C、阴，出门带把伞以防万一'));
  assert.ok(!notCold.messages[0].text.includes('多穿一件'));
  // 29.6 → 显示 30°C → 热
  const hotEdge = run(MORNING, { name: '阿澈', weather: wx(MORNING, 29.6, '晴') });
  assert.equal(hotEdge.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 30°C、晴，太阳大，注意防晒补水'));
  // 29.4 → 显示 29°C → 不算热
  const notHot = run(MORNING, { name: '阿澈', weather: wx(MORNING, 29.4, '晴') });
  assert.equal(notHot.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 29°C、晴，天不错，出门走走'));
  const hotCloudy = run(MORNING, { name: '阿澈', weather: wx(MORNING, 30.4, '多云') });
  assert.equal(hotCloudy.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 30°C、多云，天热，注意补水'));
  // 冷 + 晴：太阳不错 + 多穿一件；负温度显示与 -0 归零
  const coldClear = run(MORNING, { name: '阿澈', weather: wx(MORNING, 5, '晴') });
  assert.equal(coldClear.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 5°C、晴，太阳不错，出门多穿一件'));
  const belowZero = run(MORNING, { name: '阿澈', weather: wx(MORNING, -2.6, '晴') });
  assert.match(belowZero.messages[0].text, /你那边现在 -3°C、晴，太阳不错，出门多穿一件——急的才来找你，不急的攒到早上。$/);
  const negZero = run(MORNING, { name: '阿澈', weather: wx(MORNING, -0.4, '晴') });
  assert.match(negZero.messages[0].text, /你那边现在 0°C、晴，太阳不错，出门多穿一件——急的才来找你，不急的攒到早上。$/);
});

test('轻天气/昼晚/周末：晴/多云/阴 给短体感或出门提醒，不重复天气词；时段起势词随上海时段变', () => {
  const clearDay = run(MORNING, { name: '阿澈', weather: wx(MORNING, 20, '晴') });
  assert.equal(clearDay.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 20°C、晴，天不错，出门走走'));
  const noon = at('2026-12-15T12:30:00+08:00');
  const dusk = at('2026-12-15T18:00:00+08:00');
  const cloudyDusk = run(dusk, { name: '阿澈', weather: wx(dusk, 20, '多云') });
  assert.equal(cloudyDusk.messages[0].text, openWx(LEADS.dusk, '阿澈', '你那边现在 20°C、多云，出门正合适'));
  assert.ok(!cloudyDusk.messages[0].text.includes('多云，多云'));
  const overcast = run(noon, { name: '阿澈', weather: wx(noon, 20, '阴') });
  assert.equal(overcast.messages[0].text, openWx(LEADS.noon, '阿澈', '你那边现在 20°C、阴，出门带把伞以防万一'));
  // 晚上 21:00：给回家提醒，不套用白天「出门走走」
  const evening = at('2026-12-15T21:00:00+08:00');
  const clearNight = run(evening, { name: '阿澈', weather: wx(evening, 20, '晴') });
  assert.equal(clearNight.messages[0].text, openWx(LEADS.evening, '阿澈', '你那边现在 20°C、晴，夜里回家路上慢一点'));
  const cloudyNight = run(evening, { name: '阿澈', weather: wx(evening, 20, '多云') });
  assert.equal(cloudyNight.messages[0].text, openWx(LEADS.evening, '阿澈', '你那边现在 20°C、多云，夜里回家路上慢一点'));
  // 深夜 23:30：忙完早点休息
  const late = at('2026-12-15T23:30:00+08:00');
  const clearLate = run(late, { name: '阿澈', weather: wx(late, 20, '晴') });
  assert.equal(clearLate.messages[0].text, openWx(LEADS.late, '阿澈', '你那边现在 20°C、晴，忙完早点休息'));
  // 周末：周六晴 20°C / 周日多云 20°C（均为上海上午）
  const sat = at('2026-12-19T10:00:00+08:00');
  const satClear = run(sat, { name: '阿澈', weather: wx(sat, 20, '晴') });
  assert.equal(satClear.messages[0].text, openWx(LEADS.forenoon, '阿澈', '你那边现在 20°C、晴，周末天气不错，出门走走'));
  assert.equal(satClear.meta.weekdayLabel, '周六');
  assert.equal(satClear.meta.isWeekend, true);
  const sun = at('2026-12-20T10:00:00+08:00');
  const sunCloudy = run(sun, { name: '阿澈', weather: wx(sun, 20, '多云') });
  assert.equal(sunCloudy.messages[0].text, openWx(LEADS.forenoon, '阿澈', '你那边现在 20°C、多云，周末出门正合适'));
  assert.equal(sunCloudy.meta.weekdayLabel, '周日');
  assert.equal(sunCloudy.meta.isWeekend, true);
});

/* ---------------------------------------------------------------------------
   B. 未知天气文本 / 缺失 / 失败 / 过期 → 不编、诚实回退（也要有钩子）
   --------------------------------------------------------------------------- */

test('未知或不可信天气文本：温度真实时只报温度，不显示天气名、不编贴士，钩子照常', () => {
  const base = { name: '阿澈', focus: '工作上的事' };
  const unknown = run(MORNING, { ...base, weather: wx(MORNING, 5.4, '未知天气') });
  assert.equal(unknown.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 5°C'));
  assert.equal(unknown.meta.weatherUsed, true);
  assert.equal(unknown.meta.weatherTempC, 5);
  assert.equal(unknown.meta.weatherText, '');
  assert.equal(unknown.meta.weatherCategory, 'unknown');
  assert.equal(unknown.meta.tip, '');
  for (const word of ['未知天气', '多穿', '带伞', '防晒', '补水', '晴', '阴', '多云', '小雨', '你那边现在 5°C、']) {
    assert.ok(!unknown.messages[0].text.includes(word), '未知文本不应出现：' + word);
  }
  // 缺失 text / 可疑文本（HTML、带数字、英文）一律降级为无文本
  for (const badText of [undefined, '', '   ', '<b>晴</b>', '晴 5°C', 'Sunny', '很长的天气描述超过十个字啦']) {
    const r = run(MORNING, { ...base, weather: wx(MORNING, 5.4, badText) });
    assert.equal(r.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 5°C'), String(badText));
    assert.equal(r.meta.weatherText, '', String(badText));
    assert.equal(r.meta.tip, '', String(badText));
    assert.ok(!r.messages[0].text.includes('<b>') && !r.messages[0].text.includes('Sunny'));
  }
  // 有合法城市但文本未知：只报「城市现在 5°C」，不报天气名、不给贴士
  const tjUnknown = run(MORNING, { ...base, weather: wxCity(MORNING, 5.4, '未知天气', '天津') });
  assert.equal(tjUnknown.messages[0].text, openWx(LEADS.morning, '阿澈', '天津现在 5°C'));
  assert.equal(tjUnknown.meta.cityUsed, '天津');
  assert.equal(tjUnknown.meta.tip, '');
});

test('诚实回退矩阵：无位置/无天气/失败/关闭/过期/温度非法/天气时间缺失 → 钩子 + 原承诺 + 关注钩子，不出现°C/天气断言/城市', () => {
  const nowIso = new Date(MORNING).toISOString();
  const cases = [
    ['无位置无天气', { name: '阿澈', focus: '工作上的事' }],
    ['有位置无天气', { name: '阿澈', focus: '工作上的事', location: LOC }],
    ['weather.ok=false', { name: '阿澈', focus: '工作上的事', weather: { ok: false, at: nowIso } }],
    ['天气能力关闭', { name: '阿澈', focus: '工作上的事', weather: { ok: false, disabled: true, at: nowIso } }],
    ['天气失败带错误码', { name: '阿澈', focus: '工作上的事', weather: { ok: false, code: 'weather.upstream_failed', at: nowIso } }],
    ['过期 12h+1ms', { name: '阿澈', focus: '工作上的事', weather: wx(MORNING, 5.4, '阴', 12 + 1 / HOUR) }],
    ['过期 13h', { name: '阿澈', focus: '工作上的事', weather: wx(MORNING, 5.4, '阴', 13) }],
    ['温度字符串', { name: '阿澈', focus: '工作上的事', weather: { ok: true, temp: '5', text: '阴', at: nowIso } }],
    ['温度 null', { name: '阿澈', focus: '工作上的事', weather: { ok: true, temp: null, text: '阴', at: nowIso } }],
    ['温度 NaN', { name: '阿澈', focus: '工作上的事', weather: { ok: true, temp: NaN, text: '阴', at: nowIso } }],
    ['温度 Infinity', { name: '阿澈', focus: '工作上的事', weather: { ok: true, temp: Infinity, text: '阴', at: nowIso } }],
    ['温度 undefined', { name: '阿澈', focus: '工作上的事', weather: { ok: true, text: '阴', at: nowIso } }],
    ['有天气但无位置', { name: '阿澈', focus: '工作上的事', location: undefined, weather: wxCity(MORNING, 5.4, '阴', '天津') }],
    ['位置非法', { name: '阿澈', focus: '工作上的事', location: { lat: 999, lon: 117.2 }, weather: wxCity(MORNING, 5.4, '阴', '天津') }],
    ['位置缺经度', { name: '阿澈', focus: '工作上的事', location: { lat: 39.13 }, weather: wxCity(MORNING, 5.4, '阴', '天津') }],
    ['天气缺 at', { name: '阿澈', focus: '工作上的事', weather: { ok: true, temp: 5.4, text: '阴', city: '天津' } }],
    ['weatherAt 覆盖为过期', { name: '阿澈', focus: '工作上的事', weather: wxCity(MORNING, 5.4, '阴', '天津'), weatherAt: MORNING - 13 * HOUR }]
  ];
  for (const [label, input] of cases) {
    const r = run(MORNING, input);
    assert.equal(r.messages[0].text, openNoWx(LEADS.morning, '阿澈'), label);
    assert.ok(r.messages[0].text.includes('你关掉这个页面，我才开始上班'), label + ' 回退也要有钩子');
    assert.ok(r.messages[0].text.includes('你不在的时候，我也在替你留意'), label + ' 回退保留原承诺');
    assert.deepEqual(r.messages.map((m) => m.part), ['opening', 'focus-echo', 'focus-ack'], label);
    assert.equal(r.messages[2].text, '你选的「工作上的事」我先盯着了；有动静我先放明天页，没说的也留痕。', label);
    assert.equal(r.meta.weatherUsed, false, label);
    assert.equal(r.meta.cityUsed, '', label);
    assert.equal(r.meta.weatherTempC, null, label);
    assert.equal(r.meta.weatherText, '', label);
    assert.equal(r.meta.tip, '', label);
    const text = allText(r);
    for (const bad of ['°C', '你那边', '天津', '晴', '阴', '小雨', '多云', '雷', '上海', '北京']) {
      assert.ok(!text.includes(bad), label + ' 不应出现：' + bad);
    }
  }
  // 边界：恰好 12h 仍可用（与 Today 的 >12h 一致）；weatherAt 可作 at 覆盖
  const boundary = run(MORNING, { name: '阿澈', weather: wx(MORNING, 5.4, '阴', 12) });
  assert.equal(boundary.meta.weatherUsed, true);
  assert.equal(boundary.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 5°C、阴，出门多穿一件'));
  const viaOverride = H.buildOpeningHook({
    nowMs: MORNING, name: '阿澈', location: LOC,
    weather: { ok: true, temp: 5.4, text: '阴' }, weatherAt: MORNING - HOUR
  });
  assert.equal(viaOverride.meta.weatherUsed, true);
  assert.equal(viaOverride.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 5°C、阴，出门多穿一件'));
  // 无天气时 identity 口径仍保留
  const withIdentity = run(MORNING, { name: '阿澈', focus: '工作上的事', identity: '上班族' });
  assert.equal(withIdentity.messages[0].text, openNoWx(LEADS.morning, '阿澈'));
  assert.equal(withIdentity.messages[2].text, '你选的「工作上的事」我先盯着了，按你上班族的日子分轻重；有动静我先放明天页，没说的也留痕。');
});

/* ---------------------------------------------------------------------------
   C. 时段与日期：固定 Asia/Shanghai（UTC+8，不跟设备时区）
   --------------------------------------------------------------------------- */

test('时段起势：Asia/Shanghai 七段（一大早/上午了/大中午的/下午了/傍晚了/天黑了/都这个点了）及边界，不出现普通寒暄', () => {
  const cases = [
    ['00:00', '深夜', LEADS.late], ['04:59', '深夜', LEADS.late],
    ['05:00', '早上', LEADS.morning], ['08:59', '早上', LEADS.morning],
    ['09:00', '上午', LEADS.forenoon], ['11:59', '上午', LEADS.forenoon],
    ['12:00', '中午', LEADS.noon], ['13:59', '中午', LEADS.noon],
    ['14:00', '下午', LEADS.afternoon], ['16:59', '下午', LEADS.afternoon],
    ['17:00', '傍晚', LEADS.dusk], ['18:59', '傍晚', LEADS.dusk],
    ['19:00', '晚上', LEADS.evening], ['22:59', '晚上', LEADS.evening],
    ['23:00', '深夜', LEADS.late], ['23:59', '深夜', LEADS.late]
  ];
  for (const [hm, period, lead] of cases) {
    const [h, m] = hm.split(':').map(Number);
    // 2026-12-15 h:m CST == Date.UTC(2026, 11, 15, h-8, m)（h-8 可为负 → 上海日期仍是 12-15）
    const nowMs = Date.UTC(2026, 11, 15, h - 8, m);
    const r = H.buildOpeningHook({ name: '阿澈', nowMs });
    assert.equal(r.meta.period, period, hm);
    assert.equal(r.meta.timeLead, lead, hm);
    assert.equal(r.messages[0].text, openNoWx(lead, '阿澈'), hm);
    assert.ok(r.messages[0].text.startsWith('阿澈，' + lead + '，你关掉这个页面'), hm);
    for (const g of OLD_GREETINGS) {
      assert.ok(!r.messages[0].text.includes(g), hm + ' 不应再用普通寒暄：' + g);
    }
  }
  const evening = H.buildOpeningHook({ name: '阿澈', nowMs: at('2026-12-15T21:00:00+08:00') });
  assert.ok(evening.messages[0].text.startsWith('阿澈，天黑了，你关掉这个页面'));
  assert.ok(!evening.messages[0].text.includes('早上好'));
  const morning = H.buildOpeningHook({ name: '阿澈', nowMs: at('2026-12-15T08:00:00+08:00') });
  assert.ok(morning.messages[0].text.startsWith('阿澈，一大早，你关掉这个页面'));
  assert.ok(!morning.messages[0].text.includes('晚上好') && !morning.messages[0].text.includes('天黑了'));
  // 上海 00:30 周二 = UTC 前一天 16:30 = PST 前一天 08:30：时段/日期/星期按上海，不能叫早上好
  const pstTrap = H.buildOpeningHook({ name: '阿澈', nowMs: Date.UTC(2026, 11, 14, 16, 30) });
  assert.equal(pstTrap.meta.period, '深夜');
  assert.equal(pstTrap.meta.timeLead, LEADS.late);
  assert.equal(pstTrap.messages[0].text, openNoWx(LEADS.late, '阿澈'));
  assert.equal(pstTrap.meta.dateKey, '2026-12-15');
  assert.equal(pstTrap.meta.weekday, 2);
  assert.equal(pstTrap.meta.weekdayLabel, '周二');
  for (const g of OLD_GREETINGS) {
    assert.ok(!pstTrap.messages[0].text.includes(g));
  }
});

/* ---------------------------------------------------------------------------
   D. 既有分支：tryText / focus / name+identity / 全空
   --------------------------------------------------------------------------- */

test('tryText 分支：原句回显 → 接上了/分流，保留 focus/identity 口径与缺称呼时的原有询问', () => {
  const r = run(MORNING, {
    tryText: '下周三要交方案，帮我记一下', tryPile: '延后', focus: '工作上的事', identity: '上班族',
    weather: wx(MORNING, 5.4, '阴')
  });
  assert.deepEqual(r.messages.map((m) => m.role + ':' + m.part), ['bot:opening', 'user:try-echo', 'bot:try-ack']);
  assert.equal(r.messages[0].text, openWx(LEADS.morning, '', '你那边现在 5°C、阴，出门多穿一件'));
  assert.equal(r.messages[1].text, '下周三要交方案，帮我记一下');
  assert.equal(r.messages[2].text,
    '接上了——刚才这句我先分到「延后」，就按这个先办，你接着在下面说就行。先盯的「工作上的事」我也记下了，按你上班族的日子分轻重；有动静先放明天页，没说的也留痕。对了，我该怎么称呼你？在这儿随口告诉我就行，不说也不耽误用。');
  assert.equal(r.meta.branch, 'try');
  assert.equal(r.meta.hasTryText, true);
  assert.equal(r.meta.asksName, true);
  assert.equal(r.meta.botBubbleCount, 2);
  assert.equal((r.messages[2].text.match(/？/g) || []).length, 1, '只保留原有称呼询问，不追加提问');
  // 有称呼 + 有 identity + 无 focus：不再询问称呼，identity 口径仍保留
  const r2 = run(MORNING, { name: '阿澈', tryText: '下周三要交方案', tryPile: '延后', identity: '学生' });
  assert.equal(r2.messages[0].text, openNoWx(LEADS.morning, '阿澈'));
  assert.equal(r2.messages[1].text, '下周三要交方案');
  assert.equal(r2.messages[2].text,
    '接上了——刚才这句我先分到「延后」，就按这个先办，你接着在下面说就行。以后按你学生的日子分轻重；有动静先放明天页，没说的也留痕。');
  assert.equal(r2.meta.asksName, false);
  assert.ok(!allText(r2).includes('？'));
  // 仅 tryText（缺 tryPile 时按既有默认「现在给」），无 focus/identity
  const r3 = run(MORNING, { tryText: '帮我把这段总结一下' });
  assert.equal(r3.messages[0].text, openNoWx(LEADS.morning, ''));
  assert.equal(r3.messages[2].text,
    '接上了——刚才这句我先分到「现在给」，就按这个先办，你接着在下面说就行。对了，我该怎么称呼你？在这儿随口告诉我就行，不说也不耽误用。');
  assert.ok(!r3.messages[2].text.includes('按你'));
  // tryText 为空串/空白时不走 try 分支
  const blank = run(MORNING, { name: '阿澈', tryText: '   ', tryPile: '改形态' });
  assert.equal(blank.meta.branch, 'profile');
  assert.equal(blank.messages[0].text, openNoWx(LEADS.morning, '阿澈'));
  assert.ok(!allText(blank).includes('接上了'));
});

test('focus 分支：先盯什么有具体落点，identity / 称呼按既有口径保留', () => {
  const r = run(MORNING, { name: '阿澈', focus: '工作上的事、每天的安排', identity: '上班族', weather: wx(MORNING, 5.4, '阴') });
  assert.deepEqual(r.messages.map((m) => m.part), ['opening', 'focus-echo', 'focus-ack']);
  assert.equal(r.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 5°C、阴，出门多穿一件'));
  assert.equal(r.messages[1].text, '先帮我盯：工作上的事、每天的安排');
  assert.equal(r.messages[2].text, '你选的「工作上的事、每天的安排」我先盯着了，按你上班族的日子分轻重；有动静我先放明天页，没说的也留痕。');
  assert.equal(r.meta.branch, 'focus');
  assert.equal(r.meta.asksName, false);
  assert.ok(!allText(r).includes('？'));
  // 无称呼、无 identity：保留原有称呼询问
  const r2 = run(MORNING, { focus: '重要的人' });
  assert.equal(r2.messages[0].text, openNoWx(LEADS.morning, ''));
  assert.equal(r2.messages[1].text, '先帮我盯：重要的人');
  assert.equal(r2.messages[2].text,
    '你选的「重要的人」我先盯着了；有动静我先放明天页，没说的也留痕。' + NAME_ASK);
  assert.equal(r2.meta.asksName, true);
  assert.equal((r2.messages[2].text.match(/？/g) || []).length, 1);
});

test('profile / 全空分支：称呼与 identity 记下、不丢「按你…的日子分轻重」，全空只保留原有称呼询问', () => {
  const both = run(MORNING, { name: '阿澈', identity: '上班族', weather: wx(MORNING, 5.4, '阴') });
  assert.deepEqual(both.messages.map((m) => m.part), ['opening', 'profile-ack']);
  assert.equal(both.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 5°C、阴，出门多穿一件'));
  assert.equal(both.messages[1].text, '称呼和样子都记下了。以后按你上班族的日子分轻重；有动静我先放明天页，没说的也留痕。');
  assert.equal(both.meta.branch, 'profile');
  assert.equal(both.meta.asksName, false);
  assert.ok(!allText(both).includes('？'));
  const identityOnly = run(MORNING, { identity: '学生' });
  assert.equal(identityOnly.messages[0].text, openNoWx(LEADS.morning, ''));
  assert.equal(identityOnly.messages[1].text, '按你学生的日子分轻重，我记下了；有动静我先放明天页，没说的也留痕。');
  assert.equal(identityOnly.meta.branch, 'profile');
  assert.ok(!allText(identityOnly).includes('？'));
  assert.ok(!allText(identityOnly).includes('°C'));
  const nameOnly = run(MORNING, { name: '阿澈' });
  assert.equal(nameOnly.messages[0].text, openNoWx(LEADS.morning, '阿澈'));
  assert.equal(nameOnly.messages[1].text, '称呼记下了。有动静我先放明天页，没说的也留痕。');
  assert.equal(nameOnly.meta.branch, 'profile');
  assert.ok(!allText(nameOnly).includes('？'));
  // 全空（无天气）：钩子 + 原承诺 + 原有称呼询问；不假装记下、不编天气
  const empty = run(MORNING, {});
  assert.deepEqual(empty.messages.map((m) => m.part), ['opening', 'name-ask']);
  assert.equal(empty.messages[0].text, openNoWx(LEADS.morning, ''));
  assert.equal(empty.messages[1].text, NAME_ASK);
  assert.equal(empty.meta.branch, 'name-ask');
  assert.equal(empty.meta.asksName, true);
  assert.equal(empty.meta.weatherUsed, false);
  assert.ok(!empty.messages[0].text.includes('？'));
  assert.equal((allText(empty).match(/？/g) || []).length, 1);
  // 全空但有天气：先钩子+真实天气，再问称呼
  const emptyWx = run(MORNING, { weather: wx(MORNING, 5.4, '阴') });
  assert.equal(emptyWx.messages[0].text, openWx(LEADS.morning, '', '你那边现在 5°C、阴，出门多穿一件'));
  assert.equal(emptyWx.messages[1].text, NAME_ASK);
  assert.equal(emptyWx.meta.weatherUsed, true);
});

test('口吻护栏：第一句必是钩子、不软邀约、不复读偏好/承诺、不假装查过日程；只有缺称呼的原分支出现一次询问', () => {
  const scenarios = [
    run(MORNING, { name: '小泽', focus: '工作上的事', identity: '上班族', weather: wxCity(MORNING, 5.4, '阴', '天津') }),
    run(MORNING, { focus: '工作上的事', weather: wx(MORNING, 5.4, '阴') }),
    run(MORNING, { tryText: '下周三要交方案', tryPile: '延后', focus: '工作上的事', identity: '上班族', weather: wxCity(MORNING, 5.4, '阴', '天津') }),
    run(MORNING, { name: '阿澈', identity: '学生' }),
    run(MORNING, {}),
    run(MORNING, { weather: wx(MORNING, 5, '中雨') })
  ];
  for (const r of scenarios) {
    const opening = r.messages[0].text;
    const text = botText(r);
    // 第一句＝钩子：在第一个句号前出现反差/记忆点，且不出现旧式寒暄/自我介绍
    const firstSentence = opening.split('。')[0];
    assert.ok(firstSentence.includes('你关掉这个页面，我才开始上班'), '第一句缺「关掉页面才开始上班」钩子：' + opening);
    assert.ok(firstSentence.includes('你盯着我，我反而干不了活'), '第一句缺「盯着我反而干不了活」钩子：' + opening);
    assert.equal(opening.split('。').length - 1, 2, '开场应为 2 句（钩子 + 落点/承诺）：' + opening);
    for (const g of [...OLD_GREETINGS, '我是 Tomorrow', '你不用一直打开我']) {
      assert.ok(!text.includes(g), '不应出现普通寒暄/旧口号：' + g);
    }
    for (const banned of ['随时找我', '如果需要', '想试试的话', '快捷提问', '先聊聊别的', '帮你查了', '已查过', '看过了你的日程', '日历', '明早一定']) {
      assert.ok(!text.includes(banned), '不应出现软邀约/不实承诺：' + banned);
    }
    assert.equal(text.split('急的才来找你').length - 1, 1, '核心承诺只在开场出现一次，不复读');
    assert.equal(text.split('不急的攒到早上').length - 1, 1);
    assert.equal(opening.split('你关掉这个页面').length - 1, 1);
    assert.ok(text.split('你不在的时候，我也在替你留意').length - 1 <= 1, '「你不在的时候」只在无天气回退句出现一次');
    const q = (text.match(/？/g) || []).length;
    if (r.meta.asksName) {
      assert.equal(q, 1, '缺称呼时只保留原有的一句称呼询问');
      assert.ok(text.includes(NAME_ASK));
    } else {
      assert.equal(q, 0, '称呼已有（或原分支本就不问）时不新增提问');
    }
    // 用户回显只允许两种既有结构：试说原句 / 先帮我盯：…
    for (const m of r.messages) {
      if (m.role === 'user') {
        assert.ok(m.part === 'try-echo' || m.part === 'focus-echo');
      }
    }
  }
});

/* ---------------------------------------------------------------------------
   E. 气泡数量与长度
   --------------------------------------------------------------------------- */

test('气泡数与长度：≤2 条 bot 气泡（上限 3）、每分支都走 builder 且克制；典型开场 60–100 字、最长称呼仍可控', () => {
  const scenarios = [
    ['天津有天气+focus', { name: '小泽', focus: '工作上的事', weather: wxCity(MORNING, 5.4, '阴', '天津') }],
    ['有天气+focus', { name: '阿澈', focus: '工作上的事', weather: wx(MORNING, 5.4, '阴') }],
    ['雨+冷+focus', { name: '阿澈', focus: '每天的安排', weather: wx(MORNING, 5, '中雨') }],
    ['冷+晴+focus', { name: '阿澈', focus: '重要的人', weather: wx(MORNING, 5, '晴') }],
    ['热+晴+focus', { name: '阿澈', focus: '工作上的事', weather: wx(MORNING, 33.2, '晴') }],
    ['无天气+focus', { name: '阿澈', focus: '工作上的事' }],
    ['无天气全空', {}],
    ['有天气全空', { weather: wx(MORNING, 5.4, '阴') }],
    ['try+focus+identity+无称呼', { tryText: '下周三要交方案，帮我记一下', tryPile: '延后', focus: '工作上的事', identity: '上班族', weather: wxCity(MORNING, 5.4, '阴', '天津') }],
    ['try+focus+identity+有称呼', { name: '阿澈', tryText: '下周三要交方案', tryPile: '延后', focus: '工作上的事', identity: '上班族', weather: wx(MORNING, 5.4, '阴') }],
    ['name+identity', { name: '阿澈', identity: '上班族', weather: wx(MORNING, 5.4, '阴') }],
    ['无天气全空 深夜', { nowMs: at('2026-12-15T23:30:00+08:00') }]
  ];
  const seen = new Set();
  for (const [label, input] of scenarios) {
    const r = run(input.nowMs || MORNING, input);
    seen.add(r.meta.branch);
    assert.equal(r.meta.botBubbleCount, r.messages.filter((m) => m.role === 'bot').length, label);
    assert.ok(r.meta.botBubbleCount <= 3, label + ' bot 气泡超过 3');
    assert.ok(r.meta.botBubbleCount <= 2, label + ' 应保持既有结构：最多 2 条 bot 气泡');
    const bots = r.messages.filter((m) => m.role === 'bot');
    const openingLen = [...bots[0].text].length;
    assert.ok(openingLen >= 60 && openingLen <= 100, `${label}: 开场 ${openingLen} 字（目标 60–100）`);
    for (const b of bots) {
      const len = [...b.text].length;
      assert.ok(len <= 120, `${label}: 气泡 ${len} 字过长`);
    }
  }
  assert.deepEqual([...seen].sort(), ['focus', 'name-ask', 'profile', 'try'], '四个分支都应被覆盖');
  // 最长称呼（输入框 maxlength=12）+ 最极端天气文本 + 城市：仍 2 条 bot 气泡，开场 ≤110 字
  const longName = run(MORNING, { name: '一二三四五六七八九十十一', weather: wxCity(MORNING, 5, '强雷阵雨伴冰雹', '天津') });
  assert.equal(longName.meta.botBubbleCount, 2);
  const longLen = [...longName.messages[0].text].length;
  assert.ok(longLen > 90 && longLen <= 110, '12 字称呼 + 极端天气 + 城市：' + longLen);
  // 超长 focus 会被温和截断（80 字 + 省略号），不会无限撑大气泡
  const hugeFocus = '工作上的事'.repeat(30);
  const huge = run(MORNING, { name: '阿澈', focus: hugeFocus, weather: wx(MORNING, 5.4, '阴') });
  assert.ok(huge.messages[2].text.includes('…'));
  assert.ok([...huge.messages[2].text].length <= 160);
});

/* ---------------------------------------------------------------------------
   F. 纯函数 API、UMD、隐私与静态接线
   --------------------------------------------------------------------------- */

test('freshLocalWeather 纯函数：ok:true + 有限温度 + at ≤12h（边界含），未知文本降级为无文本', () => {
  const iso = (ms) => new Date(ms).toISOString();
  const fresh = H.freshLocalWeather({ ok: true, temp: 5.4, text: '阴', at: iso(MORNING - 11.99 * HOUR) }, MORNING);
  assert.equal(fresh.temp, 5);
  assert.equal(fresh.rawTemp, 5.4);
  assert.equal(fresh.text, '阴');
  assert.equal(fresh.category, 'overcast');
  assert.equal(fresh.hasText, true);
  assert.ok(H.freshLocalWeather({ ok: true, temp: 5.4, text: '阴', at: iso(MORNING - 12 * HOUR) }, MORNING), '恰好 12h 仍可用（与 Today 的 > 一致）');
  assert.equal(H.freshLocalWeather({ ok: true, temp: 5.4, text: '阴', at: iso(MORNING - 12 * HOUR - 1) }, MORNING), null);
  const badList = [
    { ok: false, temp: 5, text: '阴', at: iso(MORNING) },
    { ok: true, temp: '5', text: '阴', at: iso(MORNING) },
    { ok: true, temp: null, text: '阴', at: iso(MORNING) },
    { ok: true, temp: NaN, text: '阴', at: iso(MORNING) },
    { ok: true, temp: Infinity, text: '阴', at: iso(MORNING) },
    { ok: true, temp: 5, text: '阴' },
    null, undefined
  ];
  for (const bad of badList) {
    assert.equal(H.freshLocalWeather(bad, MORNING), null, JSON.stringify(bad));
  }
  const unknown = H.freshLocalWeather({ ok: true, temp: 5.4, text: '未知天气', at: iso(MORNING) }, MORNING);
  assert.equal(unknown.text, '');
  assert.equal(unknown.hasText, false);
  assert.equal(unknown.category, 'unknown');
  assert.equal(unknown.temp, 5);
  // weatherAt 覆盖 weather.at（含 ms 时间戳/ISO）
  assert.equal(H.freshLocalWeather({ ok: true, temp: 5.4, text: '阴', at: iso(MORNING - 20 * HOUR) }, MORNING, iso(MORNING - HOUR)).text, '阴');
  assert.equal(H.freshLocalWeather({ ok: true, temp: 5.4, text: '阴', at: iso(MORNING - 20 * HOUR) }, MORNING, MORNING - HOUR).text, '阴');
  assert.equal(H.freshLocalWeather({ ok: true, temp: 5.4, text: '阴', at: iso(MORNING - 20 * HOUR) }, MORNING, MORNING - 13 * HOUR), null);
  assert.equal(H.LOCAL_WEATHER_MAX_AGE_MS, 12 * HOUR);
});

test('天气文本识别：晴/多云/阴/雾/雨/雪/雷/雹 分类；未知、英文、HTML、过长文本一律 unknown', () => {
  const expected = {
    '晴': 'clear', '多云': 'cloudy', '阴': 'overcast', '雾': 'fog',
    '小雨': 'rain', '中雨': 'rain', '大雨': 'rain', '阵雨': 'rain', '冻雨': 'rain',
    '雷阵雨': 'storm', '雷阵雨伴冰雹': 'storm', '强雷阵雨伴冰雹': 'storm',
    '小雪': 'snow', '中雪': 'snow', '大雪': 'snow', '米雪': 'snow', '雨夹雪': 'snow', '阵雪': 'snow',
    '晴间多云': 'clear', '多云转晴': 'clear', '  小雨  ': 'rain',
    '未知天气': 'unknown', '': 'unknown', '   ': 'unknown', '<b>晴</b>': 'unknown', '晴 5°C': 'unknown', 'Sunny': 'unknown', '很长的天气描述超过十个字啦': 'unknown'
  };
  for (const [text, cat] of Object.entries(expected)) {
    assert.equal(H.classifyWeatherText(text), cat, text);
  }
});

test('UMD 浏览器全局：window.TomorrowOpeningHook 可直接调用；不改入参；空/异常输入不抛错', () => {
  const src = read('public/js/tomorrow-opening-hook.js');
  const sandbox = { window: {} };
  vm.runInNewContext(src, sandbox);
  const api = sandbox.window.TomorrowOpeningHook;
  assert.equal(typeof api.buildOpeningHook, 'function');
  assert.equal(typeof api.freshLocalWeather, 'function');
  const r = api.buildOpeningHook({ name: '阿澈', nowMs: MORNING });
  assert.equal(r.messages[0].text, openNoWx(LEADS.morning, '阿澈'));
  // 冻结入参不报错 → 证明不修改调用方对象
  const weather = Object.freeze(wx(MORNING, 5.4, '阴'));
  const location = Object.freeze({ lat: 39.13, lon: 117.2, at: new Date(MORNING).toISOString() });
  const input = Object.freeze({ name: '阿澈', focus: '工作上的事', weather, location, nowMs: MORNING });
  let out;
  assert.doesNotThrow(() => { out = H.buildOpeningHook(input); });
  assert.equal(out.meta.weatherUsed, true);
  assert.equal(weather.temp, 5.4);
  // 空 / null 入参：安全回退，也有钩子与承诺
  for (const empty of [H.buildOpeningHook(), H.buildOpeningHook(null), H.buildOpeningHook({})]) {
    assert.equal(empty.messages[0].part, 'opening');
    assert.ok(empty.messages[0].text.includes('你关掉这个页面，我才开始上班'));
    assert.ok(empty.messages[0].text.includes('不急的攒到早上'));
    assert.equal(empty.meta.weatherUsed, false);
    assert.ok(!empty.messages[0].text.includes('°C'));
  }
  // 模块无 DOM/网络/存储/定位依赖（纯函数、不新增请求、不落盘）
  assert.doesNotMatch(src, /\b(fetch|XMLHttpRequest|localStorage|sessionStorage|indexedDB|navigator|geolocation|document)\b/);
});

test('静态接线：tomorrow.html 在 chat 之前引入模块；obComplete 经 builder 渲染、旧硬编码直发已移除；回执/授权摘要同口径', () => {
  const html = read('public/tomorrow.html');
  const chat = read('public/js/tomorrow-chat.js');
  // 1) 引入顺序：模块恰一处，且位于 tomorrow-chat.js 之前
  const moduleTag = '<script src="/js/tomorrow-opening-hook.js"></script>';
  if (html.includes(moduleTag)) {
    assert.equal(html.split(moduleTag).length - 1, 1, '模块脚本标签应恰一处');
    const modAt = html.indexOf(moduleTag);
    const chatAt = html.indexOf('<script src="/js/tomorrow-chat.js"></script>');
    assert.ok(modAt > 0 && chatAt > modAt, 'tomorrow-opening-hook.js 必须在 tomorrow-chat.js 之前加载');
  } else {
    // B2：main 首屏组保留 opening-hook；chat 拆到独立 defer 分块，首屏解析不再被聊天大脚本阻塞。
    // main 首屏组负责 opening-hook；chat 独立分块紧随 main 同步执行（不阻塞首屏解析，又避免延迟渲染导致 CLS 变大）。
    const mainRef = /data-tm-bundle="main" src="(\/build\/classic\/classic-main-[^"]+\.js)"/.exec(html);
    assert.ok(mainRef, 'tomorrow-opening-hook.js 未接线（缺少 main bundle）');
    const bundle = read('public' + mainRef[1]);
    assert.ok(bundle.includes('TomorrowOpeningHook'), 'main bundle 必须包含 tomorrow-opening-hook');
    const chatRef = /data-tm-bundle="chat" src="(\/build\/classic\/classic-chat-[^"]+\.js)"/.exec(html);
    assert.ok(chatRef, 'chat 独立 defer 分块未接线');
    const chatBundle = read('public' + chatRef[1]);
    assert.ok(chatBundle.includes('__tmReceipts'), 'chat bundle 必须包含聊天主链');
    const build = read('scripts/build-classic.mjs');
    const mainGroup = /main:\s*\[([\s\S]*?)\]/.exec(build);
    const chatGroup = /chat:\s*\[([\s\S]*?)\]/.exec(build);
    assert.ok(mainGroup && chatGroup, 'build-classic.mjs 必须有 main / chat 组');
    assert.ok(mainGroup[1].includes('js/tomorrow-opening-hook.js'), 'opening-hook 必须在 main 组');
    assert.ok(!mainGroup[1].includes('js/tomorrow-chat.js'), 'chat 必须拆出 main，避免首屏阻塞');
    assert.ok(chatGroup[1].includes('js/tomorrow-chat.js'), 'chat 必须在独立 chat 组');
    const mainAt = html.indexOf('<!-- TM_BUNDLE:main:BEGIN -->');
    const chatAt = html.indexOf('<!-- TM_BUNDLE:chat:BEGIN -->');
    assert.ok(mainAt > 0 && chatAt > 0 && chatAt > mainAt, 'chat 为独立同步分块，必须在 main 之后执行（首屏不加载 TCK）');
  }
  // 2) obComplete 主体：用 obPermCtx() 的 weather/location + 当前时间 + 全部 onboarding 字段调用 builder
  const start = chat.indexOf('function obComplete(){');
  const end = chat.indexOf('$("#obSkipAll").addEventListener', start);
  assert.ok(start > 0 && end > start, '找不到 obComplete 主体');
  const body = chat.slice(start, end);
  assert.match(body, /window\.TomorrowOpeningHook/);
  assert.match(body, /buildOpeningHook\(\{/);
  assert.match(body, /name:\s*obName/);
  assert.match(body, /identity:\s*obIdentity/);
  assert.match(body, /focus:\s*obFocus/);
  assert.match(body, /tryText:\s*obTryText/);
  assert.match(body, /tryPile:\s*obTryPile/);
  assert.match(body, /weather:\s*ctx\.weather/);
  assert.match(body, /location:\s*ctx\.location/);
  assert.match(body, /nowMs:\s*Date\.now\(\)/);
  assert.match(body, /var ctx = obPermCtx\(\);/);
  assert.match(body, /hook\.messages\.length/);
  assert.match(body, /userMsg\(hm\.text\)/);
  assert.match(body, /botMsg\(hm\.text\)/);
  // 3) 旧硬编码直发已移除：obComplete 不再有 botMsg("…") / userMsg("…") 字面量（只保留 1 条应急 fallback）
  assert.doesNotMatch(body, /botMsg\("/);
  assert.doesNotMatch(body, /userMsg\("/);
  for (const oldCopy of ['接上了——刚才这句我先分到', '好，先帮你盯「', '想让我先盯什么，或者想试试我干活', '你的" + (obName && obIdentity', '我是 Tomorrow。你不用一直打开我', '你好" + (obName']) {
    assert.ok(!body.includes(oldCopy), 'obComplete 仍含旧硬编码：' + oldCopy);
  }
  const fallbackCount = (body.match(/role: "bot", part: "opening"/g) || []).length;
  assert.equal(fallbackCount, 1, '模块缺席时只保留一条应急开场 fallback');
  assert.ok(body.includes('你关掉这个页面，我才开始上班'), '应急 fallback 也应是新钩子口吻');
  // 4) 授权回执/权限行与开场同口径：过期天气不再报成「位置已备好（x°C …）」
  assert.match(chat, /function obFreshWeather\(w\)/);
  assert.match(chat, /TomorrowOpeningHook\.freshLocalWeather\(w, Date\.now\(\)\)/);
  const grantedStart = chat.indexOf('function obGrantedBits(){');
  const grantedEnd = chat.indexOf('function obAskGeo(){', grantedStart);
  const granted = chat.slice(grantedStart, grantedEnd);
  assert.ok(grantedStart > 0 && grantedEnd > grantedStart);
  assert.match(granted, /obFreshWeather\(w\)/);
  assert.match(granted, /位置已备好（/);
  assert.match(granted, /天气是早先的，这次不报/);
  const permStart = chat.indexOf('function obRenderPermRow(kind){');
  const permEnd = chat.indexOf('function obGrantedBits(){', permStart);
  const perm = chat.slice(permStart, permEnd);
  assert.ok(permStart > 0 && permEnd > permStart);
  assert.match(perm, /obFreshWeather\(w\)/);
  assert.match(perm, /天气是早先的，点一下重取/);
});

test('R9.8/R9.9 天津城市名：天气带 city=天津 → 说「天津现在 -3°C、阴」；非法/缺失 city → 回退「你那边」，不注入标签/长文本', () => {
  // 用户反馈里的真实场景（傍晚 18:30、天津 -3°C 阴、小泽、focus 每天的安排）→ 新钩子 + 真实天气
  const evening = at('2026-12-15T18:30:00+08:00');
  const withTj = { ...wx(evening, -3, '阴'), city: '天津' };
  const r = run(evening, { name: '小泽', focus: '每天的安排', weather: withTj });
  assert.equal(r.messages[0].text, openWx(LEADS.dusk, '小泽', '天津现在 -3°C、阴，出门多穿一件'));
  assert.equal(r.messages[1].text, '先帮我盯：每天的安排');
  assert.equal(r.messages[2].text, '你选的「每天的安排」我先盯着了；有动静我先放明天页，没说的也留痕。');
  assert.equal(r.meta.cityUsed, '天津');
  assert.equal(r.meta.weatherUsed, true);
  assert.equal(r.meta.weatherTempC, -3);
  assert.equal(r.meta.weatherText, '阴');
  assert.equal(r.meta.timeLead, LEADS.dusk);
  // 早上 -3°C 多云 也保留（原 R9.8 断言）
  const withTjMorning = { ...wx(MORNING, -3, '多云'), city: '天津' };
  const morning = run(MORNING, { name: '阿澈', focus: '每天的安排', weather: withTjMorning });
  assert.equal(morning.messages[0].text, openWx(LEADS.morning, '阿澈', '天津现在 -3°C、多云，出门多穿一件'));
  assert.equal(morning.meta.cityUsed, '天津');
  // 非法/缺失 city → 一律「你那边现在」，不出现天津
  for (const bad of ['', '上海<b>', 'Tianjin', '天津1', '天津市和平区', undefined, null, 123]) {
    const w = { ...wx(MORNING, -3, '多云') }; if (bad !== undefined) w.city = bad;
    const b = run(MORNING, { name: '阿澈', weather: w });
    assert.equal(b.messages[0].text, openWx(LEADS.morning, '阿澈', '你那边现在 -3°C、多云，出门多穿一件'));
    assert.equal(b.meta.cityUsed, '');
    assert.equal(/天津/.test(allText(b)), false, '非法 city 不出现在文案');
  }
  const f = H.freshLocalWeather(withTj, MORNING);
  assert.equal(f.city, '天津');
  const f2 = H.freshLocalWeather({ ...wx(MORNING, -3, '多云'), city: '<img>' }, MORNING);
  assert.equal(f2.city, '');
  // 无天气/无位置：即使传入 city 也不提城市/温度，回退到无天气钩子
  const noWx = run(MORNING, { name: '阿澈', weather: null, location: null });
  assert.equal(noWx.messages[0].text, openNoWx(LEADS.morning, '阿澈'));
  assert.equal(noWx.meta.cityUsed, '');
  assert.equal(/天津|°C|你那边/.test(allText(noWx)), false, '无天气不报城市/温度');
});
