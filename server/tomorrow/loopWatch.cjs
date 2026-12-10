// 回路看门（基座补全 #4，2026-12-11）【infrastructure，纯函数 + 只读台账文件】。
// 我方痛点：loopHeartbeat 台账只记不报——夜间重建停了一个月没人发现；进程恰好在凌晨 3 点重启/宕机，当天的夜间重建直接漏掉、也不补。
// 这里给两件事（server.js / server-3803.js 是 CJS，loopHeartbeat.js 是 ESM，两边共用本文件）：
//   ① staleLoops：每条回路按自己的节拍判「停摆」（太久没打点）与「连败」（连续失败 ≥3），给看门日志与 /api/health?detail=1；
//   ② nightlyDue：夜间重建补跑——3 点到 9 点之间，只要台账里今天还没有成功的一次就跑（重启后补上；今天已成功不重复）。
const fs = require('node:fs');
const path = require('node:path');

// staleAfterMin：超过这么久没打点算停摆（≈ 3 倍节拍，至少 20 分钟；夜间按天 + 2 小时）
const LOOP_CADENCE = Object.freeze({
  push_guardian: { staleAfterMin: 20 },
  nightly_rebuild: { staleAfterMin: 26 * 60 },
  brief_jobs: { staleAfterMin: 20 },
  tck_pregen: { staleAfterMin: 20 },
  routines: { staleAfterMin: 20 },
  task_reaper: { staleAfterMin: 20 },
  manage_recover: { staleAfterMin: 20 },
});
const FAIL_ALERT = 3;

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

module.exports = { LOOP_CADENCE, FAIL_ALERT, loopHealth, staleLoops, nightlyDue, dayKeyOf, readLedger };
