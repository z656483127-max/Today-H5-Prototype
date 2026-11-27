import fs from 'node:fs';
// smoke test: A-level contracts + pages + store parity
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3000';
let pass = 0, fail = 0;
const results = [];
const FX_BRIEFS = JSON.parse(fs.readFileSync('server/fixtures/briefs.json','utf8'));
const FX_PREFS = JSON.parse(fs.readFileSync('server/fixtures/preferences.json','utf8')).data;
function ok(name, cond, extra) { if (cond) { pass++; results.push('PASS ' + name + (extra ? '  ' + extra : '')); } else { fail++; results.push('FAIL ' + name + (extra ? '  ' + extra : '')); } }
let readToken = process.env.P5_TEST_SESSION || null;
const protectedRead = p => p === '/api/files' || p === '/api/memories/overview' || p.split('?')[0] === '/api/tasks' || /^\/api\/tasks\/[^/]+$/.test(p.split('?')[0]);
async function readHeaders(p) {
  if (!protectedRead(p)) return {};
  if (!readToken) {
    const r=await fetch(BASE+'/api/tomorrow/session',{method:'POST'});
    if(!r.ok) throw new Error('Protected smoke reads require P5_TEST_SESSION or an explicitly enabled local demo session');
    readToken=(await r.json()).token;
    if(!readToken)throw new Error('Demo session returned no token');
  }
  return {'x-p5-session':readToken};
}
async function get(p) { const r = await fetch(BASE + p,{headers:await readHeaders(p)}); return { status: r.status, body: await r.text() }; }
async function send(method, p, b) { const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: await r.text() }; }
async function post(p, b) { const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }); return { status: r.status, body: await r.text() }; }

const batches = await get('/api/today-pages/v2/batches?limit=5');
ok('GET batches 200', batches.status === 200, 'status=' + batches.status);
let bj = {}; try { bj = JSON.parse(batches.body); } catch (e) {}
ok('batches shape', Array.isArray(bj.batches) && 'nextCursor' in bj && 'hasMore' in bj && 'serverTime' in bj && 'showGetLatestBriefCard' in bj);
const w0 = bj.batches && bj.batches[0] && bj.batches[0].widgets && bj.batches[0].widgets[0];
ok('widget shape', !!(w0 && w0.id && typeof w0.order === 'number' && w0.manifest && w0.bundle));
ok('manifest key fields', !!(w0 && w0.manifest.schemaVersion === 1 && w0.manifest.manifestVersion === 3 && w0.manifest.engines && w0.manifest.engines.abi === 'v1' && w0.manifest.slots && w0.manifest.slots.actions));

const briefs = await get('/api/today-pages/v2/briefs');
ok('GET briefs 200', briefs.status === 200);
let brj = {}; try { brj = JSON.parse(briefs.body); } catch (e) {}
const morning = brj.data && brj.data.items && brj.data.items.find((b) => b.id === 'morning');
ok('brief fields', !!(morning && morning.templateId === 'morning-brief' && typeof morning.version === 'number' && 'enabled' in morning && morning.schedule && morning.schedule.time && morning.capabilities));

const prefs = await get('/api/today-pages/v2/briefs/preferences');
ok('GET preferences 200', prefs.status === 200);
let pj0 = {}; try { pj0 = JSON.parse(prefs.body); } catch (e) {}
ok('preference fields', !!(pj0.data && pj0.data.morning && 'text' in pj0.data.morning && 'version' in pj0.data.morning));

const flags = await get('/api/feature-flags');
ok('GET feature-flags 200', flags.status === 200);
const fb = await get('/api/today-pages/v2/card-feedback/options');
ok('GET feedback options 200', fb.status === 200);
const ticket = await post('/api/ws/ws-ticket', {});
ok('POST ws-ticket 200', ticket.status === 200);

const gen = await post('/api/today-pages/v2/briefs/generate', { kind: 'morning_brief' });
ok('POST generate morning 200', gen.status === 200, 'status=' + gen.status);
let gj = {}; try { gj = JSON.parse(gen.body); } catch (e) {}
ok('generated cards 3-7', gj.data && gj.data.widgetCount >= 3 && gj.data.widgetCount <= 7, 'widgetCount=' + (gj.data && gj.data.widgetCount));
const gen2 = await post('/api/today-pages/v2/briefs/generate', { kind: 'evening_brief' });
ok('evening guarded 409', gen2.status === 409, 'status=' + gen2.status);

const wid = bj.batches && bj.batches[0] && bj.batches[0].widgets && bj.batches[0].widgets[0] && bj.batches[0].widgets[0].id;
if (wid) { const fbr = await post('/api/today-pages/v2/widgets/' + wid + '/feedback', { kind: 'useful' }); ok('POST feedback 200', fbr.status === 200); }

for (const p of ['/settings/model', '/settings/skills', '/today', '/tasks', '/memory', '/profile', '/settings/subscription', '/settings/connectors', '/settings/devices', '/settings/channels', '/browser', '/calendar', '/files']) { const r = await get(p); ok('PAGE ' + p + ' 200', r.status === 200, 'status=' + r.status); }

const tasks = await get('/api/tasks?limit=50');
ok('GET /api/tasks 200', tasks.status === 200);
let tj = {}; try { tj = JSON.parse(tasks.body); } catch (e) {}
ok('tasks shape (object/data/nextCursor/hasMore)', tj.object === 'list' && Array.isArray(tj.data) && 'nextCursor' in tj && 'hasMore' in tj);
ok('tasks has A-level items', Array.isArray(tj.data) && tj.data.length >= 1 && tj.data[0].id && tj.data[0].name && tj.data[0].taskType);

const diaries = await get('/api/diaries?limit=50');
ok('GET /api/diaries 200', diaries.status === 200);
let dj = {}; try { dj = JSON.parse(diaries.body); } catch (e) {}
ok('diaries shape (date/title/diary/generatedAt)', Array.isArray(dj.data) && dj.data[0] && dj.data[0].date && dj.data[0].title && 'diary' in dj.data[0]);

const mem = await get('/api/memories/overview');
ok('GET /api/memories/overview 200', mem.status === 200);
let mj = {}; try { mj = JSON.parse(mem.body); } catch (e) {}
ok('memories shape (items[type/state/fullContent])', mj.success === true && Array.isArray(mj.data && mj.data.items) && mj.data.items[0] && mj.data.items[0].type && 'fullContent' in mj.data.items[0]);
const health = await get('/api/health/overview');
ok('GET /api/health/overview 200', health.status === 200);
let hj = {}; try { hj = JSON.parse(health.body); } catch (e) {}
ok('health shape (sections.keySignals)', hj.success === true && hj.data && hj.data.sections && Array.isArray(hj.data.sections.keySignals.items));
for (const [ep, need] of [['/api/connectors','connector'], ['/api/devices','device'], ['/api/channels','channel'], ['/api/agent','agent'], ['/api/pricing/status','pricing'], ['/api/config','config']]) {
  const r = await get(ep);
  ok('GET ' + ep + ' 200', r.status === 200, 'status=' + r.status);
}
for (const ep of ['/api/browser/sessions', '/api/files', '/api/agent-indicator']) {
  const r = await get(ep);
  ok('GET ' + ep + ' 200', r.status === 200, 'status=' + r.status);
}
for (const ep of ['/api/skills', '/api/users/me']) {
  const r = await get(ep);
  ok('GET ' + ep + ' 200', r.status === 200, 'status=' + r.status);
}
for (const ep of ['/api/conversations/messages?limit=5', '/api/messages/batch', '/api/bff/profile']) {
  const r = await get(ep);
  ok('GET ' + ep + ' 200', r.status === 200, 'status=' + r.status);
}
const healthOk = await get('/api/health');
ok('GET /api/health 200', healthOk.status === 200);
let hj2 = {}; try { hj2 = JSON.parse(healthOk.body); } catch (e) {}
ok('health probe (status/db/backend)', hj2.status === 'ok' && hj2.db === 'ok' && !!hj2.backend);
for (const ep of ['/api/pricing/resets', '/api/pricing/plans']) {
  const r = await get(ep);
  ok('GET ' + ep + ' 200', r.status === 200, 'status=' + r.status);
}
const NEW_CONTRACTS = [
  '/api/automations',
  '/api/automations/templates',
  '/api/health/metrics',
  '/api/health/metric-groups',
  '/api/health/metric-providers',
  '/api/health/connectors',
  '/api/health/html-reports',
  '/api/health/notes',
  '/api/recording-notes',
  '/api/ongoing-recommendations',
  '/api/tasks/templates/types',
  '/api/tasks/templates/work',
  '/api/today-pages/latest',
  '/api/user-indicators',
  '/api/search',
  '/api/channels/default',
  '/api/channels/wechat/status',
  '/api/channels/telegram/status',
  '/api/object-feedbacks/config',
  '/api/onboarding/celebration',
  '/api/onboarding/v2/steps/init',
  '/api/pricing/billing',
  '/api/pricing/contact-us',
  '/api/pricing/live-celebrations',
  '/api/growth/invitations/me/link',
  '/api/scheduled-actions',
  '/api/phone/calls',
  '/api/mcp-servers',
  '/api/messages',
];
for (const ep of NEW_CONTRACTS) {
  const r = await get(ep);
  ok('GET ' + ep + ' 200', r.status === 200, 'status=' + r.status);
}
const tasksResp = await get('/api/tasks?limit=1');
let _firstId = '';
try { _firstId = JSON.parse(tasksResp.body).data[0].id; } catch (e) {}
if (_firstId) {
  const td = await get('/api/tasks/' + encodeURIComponent(_firstId));
  ok('GET /api/tasks/{id} 200', td.status === 200, 'status=' + td.status);
}
const tnf = await get('/api/tasks/__nope__');
ok('GET /api/tasks/{id} 404', tnf.status === 404, 'status=' + tnf.status);
const og = await get('/api/ongoings?group=active');
ok('GET /api/ongoings?group=active 200 SYNTHETIC', og.status === 200 && /synthetic/.test(og.body), 'status=' + og.status);
const ogBad = await get('/api/ongoings?group=bogus');
ok('GET /api/ongoings?group=bogus 400', ogBad.status === 400, 'status=' + ogBad.status);
const ogId = await get('/api/ongoings/__nope__');
ok('GET /api/ongoings/{id} 404 SYNTHETIC', ogId.status === 404, 'status=' + ogId.status);
// P1-2 简报配置写（OWN 契约；写后恢复原值，保持 parity 与状态干净）
const brList = await get('/api/today-pages/v2/briefs');
let _bid = '', _orig = null;
try {
  const items = JSON.parse(brList.body).data.items;
  _bid = items[0].id;
  _orig = { enabled: items[0].enabled, schedule: items[0].schedule };
} catch (e) {}
const prefs0 = await get('/api/today-pages/v2/briefs/preferences');
let _pref0 = null;
try { _pref0 = JSON.parse(prefs0.body).data[_bid]; } catch (e) {}
if (_bid && _orig) {
  const e1 = await send('PUT', '/api/today-pages/v2/briefs/' + _bid + '/enabled', { enabled: !_orig.enabled });
  ok('PUT briefs/{param}/enabled 200', e1.status === 200, 'status=' + e1.status);
  const e2 = await send('PUT', '/api/today-pages/v2/briefs/' + _bid + '/enabled', { enabled: !!_orig.enabled });
  ok('PUT enabled restore', e2.status === 200, 'status=' + e2.status);
  const e3 = await send('PUT', '/api/today-pages/v2/briefs/' + _bid + '/preference', { text: 'OWN preference smoke' });
  ok('PUT briefs/{param}/preference 200', e3.status === 200, 'status=' + e3.status);
  // 精确恢复为 fixture 值（保证 parity 与状态干净）
  const fxItems = (FX_BRIEFS.data && (FX_BRIEFS.data.items || FX_BRIEFS.data.briefs)) || [];
  for (const fb of fxItems) {
    await send('PUT', '/api/today-pages/v2/briefs/' + fb.id + '/enabled', { enabled: !!fb.enabled });
    if (fb.schedule) await send('PUT', '/api/today-pages/v2/briefs/' + fb.id + '/schedule', { schedule: fb.schedule });
    const fp = FX_PREFS[fb.id];
    if (fp) await send('PUT', '/api/today-pages/v2/briefs/' + fb.id + '/preference', { text: fp.text || '', version: fp.version });
  }
  const e5 = await send('PUT', '/api/today-pages/v2/briefs/__nope__/enabled', { enabled: true });
  ok('PUT briefs 404', e5.status === 404, 'status=' + e5.status);
}
const e6 = await send('PUT', '/api/today-pages/v2/briefs/morning/enabled', { enabled: 'yes' });
ok('PUT enabled invalid 400', e6.status === 400, 'status=' + e6.status);

// P1-4 对象反馈本体（OWN 契约）
const of1 = await send('POST', '/api/object-feedbacks', { objectType: 'card', objectId: 'w-smoke-1', rating: 5, labels: ['useful'], note: 'smoke' });
ok('POST object-feedbacks 201', of1.status === 201, 'status=' + of1.status);
let _ofId = '';
try { _ofId = JSON.parse(of1.body).data.id; } catch (e) {}
if (_ofId) {
  const og1 = await get('/api/object-feedbacks/' + _ofId);
  ok('GET object-feedbacks/{id} 200', og1.status === 200, 'status=' + og1.status);
  const op1 = await send('PATCH', '/api/object-feedbacks/' + _ofId, { rating: 4 });
  ok('PATCH object-feedbacks/{id} 200', op1.status === 200, 'status=' + op1.status);
}
const of2 = await send('POST', '/api/object-feedbacks', { objectType: 'card' });
ok('POST object-feedbacks invalid 400', of2.status === 400, 'status=' + of2.status);
const of3 = await get('/api/object-feedbacks/__nope__');
ok('GET object-feedbacks 404', of3.status === 404, 'status=' + of3.status);
const parity = await get('/api/diag/store-parity');
ok('GET store-parity 200', parity.status === 200);
let pp = {}; try { pp = JSON.parse(parity.body); } catch (e) {}
ok('sqlite equals json semantics', pp.allEqual === true);
ok('default backend sqlite', pp.backend === 'sqlite');

console.log(results.join(String.fromCharCode(10)));
console.log('== ' + pass + ' passed, ' + fail + ' failed ==');
process.exit(fail ? 1 : 0);