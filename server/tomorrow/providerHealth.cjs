// Passive observations only. Never send a probe or retain a provider response.
const fs = require('node:fs');
const path = require('node:path');
const { channel } = require('node:diagnostics_channel');
const { reportLoopAlert } = require('./loopWatch.cjs');
const events = channel('today.provider.result');
const reasons = new Set(['ok','auth','balance','forbidden','timeout','rate','unavailable']);
const file = env => path.join(env.STORE_DATA_DIR || path.join(process.cwd(),'data'),'provider-health.json');

function snapshot(env = process.env) {
  try {
    const {reason, failures, at} = JSON.parse(fs.readFileSync(file(env),'utf8'));
    if (!reasons.has(reason) || !Number.isSafeInteger(failures) || failures < 0 || !Number.isFinite(at)) throw Error();
    return {status: reason === 'ok' ? 'ok' : 'degraded',reason,failures,at};
  } catch (e) {
    return {status:e.code === 'ENOENT' ? 'unknown' : 'degraded', reason:'unobserved', failures:0, at:null};
  }
}

function observe(reason, env = process.env, now = Date.now()) {
  if (!reasons.has(reason)) return;
  const prev = snapshot(env);
  const failures = reason === 'ok' ? 0 : prev.failures+1;
  const target = file(env);
  try {
    fs.mkdirSync(path.dirname(target),{recursive:true});
    const tmp = target+'.'+process.pid+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify({reason,failures,at:now}),{mode:0o600});
    fs.renameSync(tmp,target);
    const day = new Date(now).toISOString().slice(0,10);
    fs.appendFileSync(path.join(path.dirname(target),'provider-'+day+'.jsonl'),
      JSON.stringify({at:now,reason})+'\n',{mode:0o600});
  } catch { console.error('[provider] health persistence failed'); }
  if (failures && (prev.reason !== reason || failures === 3)) {
    void reportLoopAlert({name:'provider',status:'failing',failures,note:reason},{env,now})
      .then(r=>{ if (!r.persisted) console.error('[provider] alert persistence failed'); })
      .catch(()=>console.error('[provider] alert failed'));
  }
}

function install() {
  const key = Symbol.for('today.provider.listener');
  if (globalThis[key]) return;
  const listener = reason => { try { observe(reason); } catch { console.error('[provider] observation failed'); } };
  events.subscribe(listener);
  globalThis[key] = listener;
}
module.exports = {install,snapshot,observe};
