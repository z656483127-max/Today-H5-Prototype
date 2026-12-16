// 回路看门（基座补全 #4，2026-12-11）【infrastructure，纯函数 + 只读台账文件】。
// 我方痛点：loopHeartbeat 台账只记不报——夜间重建停了一个月没人发现；进程恰好在凌晨 3 点重启/宕机，当天的夜间重建直接漏掉、也不补。
// 这里给两件事（server.js / server-3803.js 是 CJS，loopHeartbeat.js 是 ESM，两边共用本文件）：
//   ① staleLoops：每条回路按自己的节拍判「停摆」（太久没打点）与「连败」（连续失败 ≥3），给看门日志与 /api/health?detail=1；
//   ② nightlyDue：夜间重建补跑——3 点到 9 点之间，只要台账里今天还没有成功的一次就跑（重启后补上；今天已成功不重复）。
const fs = require('node:fs');
const path = require('node:path');

// staleAfterMin：超过这么久没打点算停摆（≈ 3 倍节拍，至少 20 分钟；夜间/天级按天 + 2 小时）
const LOOP_CADENCE = Object.freeze({
  push_guardian: { staleAfterMin: 20 },
  bundle_loop: { staleAfterMin: 20 }, // G1：分钟级打捆（默认 5 分钟；开关 TOMORROW_BUNDLE_LOOP）
  threshold_tune: { staleAfterMin: 26 * 60 }, // G1：天级调阈（每天一次；开关 TOMORROW_THRESHOLD_TUNE）
  nightly_rebuild: { staleAfterMin: 26 * 60 },
  brief_jobs: { staleAfterMin: 20 },
  tck_pregen: { staleAfterMin: 20 },
  routines: { staleAfterMin: 20 },
  task_reaper: { staleAfterMin: 20 },
  manage_recover: { staleAfterMin: 20 },
});
const FAIL_ALERT = 3;

// 告警出口（2026-12-11 交接 §9）：[loop-watch] 不再只有一行 console.error——
//   ① data/loop-alerts.json 滚动保留最近 N 条（默认 200；LOOP_ALERT_PATH 可改路径，LOOP_ALERT_MAX 可改条数）；
//   ② 配了 LOOP_ALERT_WEBHOOK 就 POST 一条 JSON（5s 超时、不重试；下一条靠 server 端 6 小时节流）；
//   ③ /api/health?detail=1 的 alerts 字段读同一份文件（最近 20 条，新→旧，不暴露 webhook URL）。
const ALERT_CAP = 200;
const ALERT_INLINE = 20;
const WEBHOOK_TIMEOUT_MS = 5000;
let writeSeq = 0;

function heartbeatFile(env = process.env) {
  return env.LOOP_HEARTBEAT_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'loop-heartbeats.json');
}

function readLedger(env = process.env) {
  try {
    const s = JSON.parse(fs.readFileSync(heartbeatFile(env), 'utf8'));
    return s && s.loops && typeof s.loops === 'object' ? s : { loops: {} };
  } catch { return { loops: {} }; }
}

/** 一条回路的健康：ok / stale / failing / never（从没跑过不报警：可能是开关没开） */
function loopHealth(name, row, now = Date.now()) {
  if (!row || !row.lastRunAt) return { name, status: 'never' };
  const ageMin = Math.round((now - Date.parse(row.lastRunAt)) / 60000);
  const cadence = LOOP_CADENCE[name] || { staleAfterMin: 60 };
  if (Number(row.consecutiveFailures) >= FAIL_ALERT) return { name, status: 'failing', ageMin, failures: Number(row.consecutiveFailures), note: row.note || '' };
  if (ageMin > cadence.staleAfterMin) return { name, status: 'stale', ageMin, staleAfterMin: cadence.staleAfterMin };
  return { name, status: 'ok', ageMin };
}

/** 需要人看的回路（停摆 / 连败） */
function staleLoops({ now = Date.now(), env = process.env, ledger = null } = {}) {
  const state = ledger || readLedger(env);
  return Object.keys(state.loops).map((name) => loopHealth(name, state.loops[name], now)).filter((x) => x.status === 'stale' || x.status === 'failing');
}

function dayKeyOf(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); // 进程 TZ=Asia/Shanghai（server.js 第一行）
}

/** 夜间重建该不该现在跑：3 ≤ 小时 < 9，且本进程今天没发起过、台账里今天也没有成功的一次 */
function nightlyDue({ now = Date.now(), lastAttemptDay = '', env = process.env, ledger = null } = {}) {
  const hour = new Date(now).getHours();
  if (hour < 3 || hour >= 9) return false;
  const today = dayKeyOf(now);
  if (lastAttemptDay === today) return false;
  const row = (ledger || readLedger(env)).loops.nightly_rebuild;
  if (row && row.lastOkAt && dayKeyOf(Date.parse(row.lastOkAt)) === today) return false;
  return true;
}

// ---------- 告警出口（落盘 / webhook / health） ----------

function alertFile(env = process.env) {
  return env.LOOP_ALERT_PATH ||
    path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'loop-alerts.json');
}

function alertCap(env = process.env) {
  const n = Number(env.LOOP_ALERT_MAX);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), 1000) : ALERT_CAP;
}

/** 读告警文件；没文件/坏了都从空开始（看门不能因为告警文件坏掉而失败） */
function readAlertState(env = process.env) {
  try {
    const parsed = JSON.parse(fs.readFileSync(alertFile(env), 'utf8'));
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.alerts)) {
      return { version: 1, updatedAt: parsed.updatedAt || null, alerts: parsed.alerts };
    }
  } catch { /* 没文件/坏了都从空开始 */ }
  return { version: 1, updatedAt: null, alerts: [] };
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + (++writeSeq) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}

/** 一条告警的日志文本：console.error 与落盘/推送共用，保证两边一字不差 */
function alertLine(bad) {
  const detail = bad.status === 'failing'
    ? '连续失败 ' + bad.failures + ' 次' + (bad.note ? '：' + bad.note : '')
    : bad.ageMin + ' 分钟没跑（上限 ' + bad.staleAfterMin + '）';
  return bad.name + ' ' + detail;
}

function alertEntry(bad, now) {
  const at = new Date(now).toISOString();
  return {
    id: bad.name + '@' + at,
    at,
    name: bad.name,
    status: bad.status,
    message: alertLine(bad),
    ...(bad.status === 'failing'
      ? { failures: bad.failures, note: bad.note || '' }
      : { ageMin: bad.ageMin, staleAfterMin: bad.staleAfterMin }),
  };
}

/** 同步追加一条并滚动裁剪；返回是否真的落盘（失败不抛） */
function editAlerts(env, edit) {
  const {withFileLock} = require('./fileLock.js');
  return withFileLock(alertFile(env),()=>{
    const state=readAlertState(env);
    if(!edit(state)) return false;
    writeJsonAtomic(alertFile(env),state);
    return true;
  },{waitMs:250});
}

function ackAlert(id,ownerId,env=process.env,now=Date.now()) {
  try {
    const found=editAlerts(env,state=>{
      const row=state.alerts.find(item=>item.id===id);
      if (!row) return false;
      if (!row.ack) {
        state.updatedAt=new Date(now).toISOString();
        row.ack={at:state.updatedAt,ownerId};
      }
      return true;
    });
    return {ok:found,status:found?200:404};
  } catch { return {ok:false,status:503}; }
}

function appendAlert(entry, { env = process.env, now = Date.now() } = {}) {
  try {
    return editAlerts(env,state=>{
    state.alerts.push(entry);
    const cap = alertCap(env);
    if (state.alerts.length > cap) state.alerts = state.alerts.slice(-cap);
    state.updatedAt = new Date(now).toISOString();
    return true;
    });
  } catch { return false; }
}

/** webhook 投递结果补进同一条（投递在落盘之后，失败也不影响告警本身） */
function updateAlertWebhook(entry, env = process.env) {
  try {
    return editAlerts(env,state=>{
    const row = state.alerts.find((a) => a && a.id === entry.id);
    if (!row) return false;
    row.webhook = entry.webhook;
    return true;
    });
  } catch { return false; }
}

async function deliverWebhook(entry, { env = process.env, fetchImpl = globalThis.fetch, timeoutMs = WEBHOOK_TIMEOUT_MS } = {}) {
  const url = String(env.LOOP_ALERT_WEBHOOK || '').trim();
  if (!url) return { configured: false };
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { configured: true, ok: false, error: 'invalid-url' };
  } catch { return { configured: true, ok: false, error: 'invalid-url' }; }
  if (typeof fetchImpl !== 'function') return { configured: true, ok: false, error: 'fetch-unavailable' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, Number(timeoutMs) || WEBHOOK_TIMEOUT_MS));
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const res = await fetchImpl(url, {
      method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ source: 'today-loop-watch', text: '[loop-watch] ' + entry.message, alert: entry }),
      signal: controller.signal,
    });
    return { configured: true, ok: !!res.ok, status: Number(res.status) || 0 };
  } catch (e) {
    const error = controller.signal.aborted ? 'timeout' : (/ECONNREFUSED/.test(String(e?.message)) ? 'ECONNREFUSED' : 'delivery-failed');
    return { configured: true, ok: false, error };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 记一条回路告警：先同步落盘，再 POST webhook（429/5xx 最多重试一次），最后把投递结果补进同一条。
 * 永不抛错（看门本身不能拖垮服务）；server.js / server-3803.js 的 10 分钟看门共用。
 */
async function reportLoopAlert(bad, { env = process.env, now = Date.now(), fetchImpl, timeoutMs } = {}) {
  if (!bad || typeof bad.name !== 'string') return { entry: null, persisted: false, delivery: { configured: false } };
  const entry = alertEntry(bad, now);
  const persisted = appendAlert(entry, { env, now });
  let delivery = { configured: false };
  try {
    delivery = await deliverWebhook(entry, { env, fetchImpl, timeoutMs });
    if (delivery.configured && !delivery.ok && (delivery.status >= 500 || delivery.status === 429)) {
      await new Promise(resolve=>setTimeout(resolve,500));
      delivery = {...await deliverWebhook(entry,{env,fetchImpl,timeoutMs}), attempts:2};
    }
  } catch { delivery = { configured: true, ok: false, error: 'delivery-failed' }; }
  if (delivery.configured) {
    entry.webhook = delivery;
    if (persisted) updateAlertWebhook(entry, env);
  }
  return { entry, persisted, delivery };
}

/** /api/health?detail=1 的 alerts 字段：最近 20 条（新→旧），只报 webhook 是否配置、不暴露 URL */
function loopAlertSnapshot({ env = process.env } = {}) {
  const state = readAlertState(env);
  return {
    updatedAt: state.updatedAt || null,
    cap: alertCap(env),
    count: state.alerts.length,
    webhookConfigured: Boolean(String(env.LOOP_ALERT_WEBHOOK || '').trim()),
    items: state.alerts.slice(-ALERT_INLINE).reverse().map(row => row.ack ? {...row,ack:{at:row.ack.at}} : row),
  };
}

/**
 * 停用回路时删掉台账里那一条（交接 §9）：删完 loopSnapshot 里是 never，不再报 stale。
 * 幂等：已经不在台账里返回 retired:false；未知名字默认拒绝（防手滑），force 可强删自定义回路。
 */
function retireLoop(name, { env = process.env, force = false, dryRun = false } = {}) {
  if (typeof name !== 'string' || !/^[a-z_]{2,40}$/.test(name)) return { ok: false, error: 'invalid-name' };
  const state = readLedger(env);
  const present = Object.prototype.hasOwnProperty.call(state.loops, name);
  if (!present) {
    if (!force && !LOOP_CADENCE[name]) return { ok: false, error: 'unknown-loop' };
    return { ok: true, retired: false, reason: 'not-found', name };
  }
  const removed = state.loops[name];
  if (dryRun) {
    return { ok: true, retired: true, dryRun: true, name, removed, remaining: Object.keys(state.loops).filter((n) => n !== name) };
  }
  delete state.loops[name];
  try {
    writeJsonAtomic(heartbeatFile(env), state);
  } catch { return { ok: false, error: 'write-failed', name }; }
  return { ok: true, retired: true, name, removed, remaining: Object.keys(state.loops) };
}

module.exports = {
  LOOP_CADENCE, FAIL_ALERT, loopHealth, staleLoops, nightlyDue, dayKeyOf, readLedger,
  ackAlert, heartbeatFile, alertFile, alertCap, alertLine, readAlertState, reportLoopAlert, loopAlertSnapshot, retireLoop,
};
