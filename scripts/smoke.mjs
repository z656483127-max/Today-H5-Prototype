// smoke test: A-level contracts + pages + store parity
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3000';
let pass = 0, fail = 0;
const results = [];
function ok(name, cond, extra) { if (cond) { pass++; results.push('PASS ' + name + (extra ? '  ' + extra : '')); } else { fail++; results.push('FAIL ' + name + (extra ? '  ' + extra : '')); } }
async function get(p) { const r = await fetch(BASE + p); return { status: r.status, body: await r.text() }; }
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
ok('generated cards 3-6', gj.data && gj.data.widgetCount >= 3 && gj.data.widgetCount <= 6, 'widgetCount=' + (gj.data && gj.data.widgetCount));
const gen2 = await post('/api/today-pages/v2/briefs/generate', { kind: 'evening_brief' });
ok('evening guarded 409', gen2.status === 409, 'status=' + gen2.status);

const wid = bj.batches && bj.batches[0] && bj.batches[0].widgets && bj.batches[0].widgets[0] && bj.batches[0].widgets[0].id;
if (wid) { const fbr = await post('/api/today-pages/v2/widgets/' + wid + '/feedback', { kind: 'useful' }); ok('POST feedback 200', fbr.status === 200); }

for (const p of ['/today', '/tasks', '/memory', '/profile']) { const r = await get(p); ok('PAGE ' + p + ' 200', r.status === 200, 'status=' + r.status); }

const parity = await get('/api/diag/store-parity');
ok('GET store-parity 200', parity.status === 200);
let pp = {}; try { pp = JSON.parse(parity.body); } catch (e) {}
ok('sqlite equals json semantics', pp.allEqual === true);
ok('default backend sqlite', pp.backend === 'sqlite');

console.log(results.join(String.fromCharCode(10)));
console.log('== ' + pass + ' passed, ' + fail + ' failed ==');
process.exit(fail ? 1 : 0);