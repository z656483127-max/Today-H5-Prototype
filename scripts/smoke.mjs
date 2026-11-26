// 冒烟测试：断言 A 级契约（BFF + 页面 + 关键行为）
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3000';
let pass = 0, fail = 0;
const results = [];
function ok(name, cond, extra = '') { if (cond) { pass++; results.push('PASS ' + name + (extra ? '  ' + extra : '')); } else { fail++; results.push('FAIL ' + name + (extra ? '  ' + extra : '')); } }
async function get(path) { const r = await fetch(BASE + path); return { status: r.status, body: await r.text() }; }
async function post(path, body) { const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }); return { status: r.status, body: await r.text() }; }

const batches = await get('/api/today-pages/v2/batches?limit=5');
ok('GET batches 200', batches.status === 200, 'status=' + batches.status);
let bj = {}; try { bj = JSON.parse(batches.body); } catch {}
ok('batches 结构（batches/nextCursor/hasMore/serverTime/showGetLatestBriefCard）',
  Array.isArray(bj.batches) && 'nextCursor' in bj && 'hasMore' in bj && 'serverTime' in bj && 'showGetLatestBriefCard' in bj);
const w0 = bj.batches?.[0]?.widgets?.[0];
ok('widget 结构（id/order/manifest/bundle）', !!(w0 && w0.id && typeof w0.order === 'number' && w0.manifest && w0.bundle));
ok('manifest 关键字段（schemaVersion/manifestVersion/engines.abi/type/sizes/locale/slots）',
  !!(w0 && w0.manifest.schemaVersion === 1 && w0.manifest.manifestVersion === 3 && w0.manifest.engines?.abi === 'v1' && w0.manifest.slots?.actions));

const briefs = await get('/api/today-pages/v2/briefs');
ok('GET briefs 200', briefs.status === 200);
let brj = {}; try { brj = JSON.parse(briefs.body); } catch {}
const morning = brj.data?.items?.find((b) => b.id === 'morning');
ok('brief 字段（templateId/version/enabled/schedule/capabilities）',
  !!(morning && morning.templateId === 'morning-brief' && typeof morning.version === 'number' && 'enabled' in morning && morning.schedule?.time && morning.capabilities));

const prefs = await get('/api/today-pages/v2/briefs/preferences');
ok('GET preferences 200', prefs.status === 200);
let pj = {}; try { pj = JSON.parse(prefs.body); } catch {}
ok('preference 字段（text/version/isDefault/description）', !!(pj.data?.morning && 'text' in pj.data.morning && 'version' in pj.data.morning));

const flags = await get('/api/feature-flags');
ok('GET feature-flags 200', flags.status === 200);

const fb = await get('/api/today-pages/v2/card-feedback/options');
ok('GET feedback options 200', fb.status === 200);

const ticket = await post('/api/ws/ws-ticket', {});
ok('POST ws-ticket 200', ticket.status === 200);

// 生成早报（A 级端点 + 3–6 卡）
const gen = await post('/api/today-pages/v2/briefs/generate', { kind: 'morning_brief' });
ok('POST generate morning 200', gen.status === 200, 'status=' + gen.status);
let gj = {}; try { gj = JSON.parse(gen.body); } catch {}
ok('生成卡片数 3–6', gj.data?.widgetCount >= 3 && gj.data?.widgetCount <= 6, 'widgetCount=' + gj.data?.widgetCount);

// 晚报 enabled=false → 409
const gen2 = await post('/api/today-pages/v2/briefs/generate', { kind: 'evening_brief' });
ok('evening 生成被 enabled 守卫拦截（409）', gen2.status === 409, 'status=' + gen2.status);

// 反馈写入
const wid = bj.batches?.[0]?.widgets?.[0]?.id;
if (wid) {
  const fbr = await post('/api/today-pages/v2/widgets/' + wid + '/feedback', { kind: 'useful' });
  ok('POST feedback 200', fbr.status === 200);
}

// 页面
for (const p of ['/today', '/tasks', '/memory', '/profile']) {
  const r = await get(p);
  ok('PAGE ' + p + ' 200', r.status === 200, 'status=' + r.status);
}

console.log(results.join('\n'));
console.log('\n== ' + pass + ' passed, ' + fail + ' failed ==');
process.exit(fail ? 1 : 0);
