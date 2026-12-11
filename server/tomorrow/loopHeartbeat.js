// L1 回路心跳台账（cc 2026-12-06）【infrastructure：只写一份 JSON，不含业务判断】。
// Today 依据：四时间尺度回路并存（秒级判断 / 分钟级打捆 / 天级调阈 / 夜间重建，orig-13 §71）+ 连接 30s 心跳。
// 我方原状：server.js / server-3803.js 起了 7+ 个定时回路，失败多半静默（`.catch(() => {})`），
//   哪条活着、上次几点跑、连败几次，全都看不见——夜间重建停了一个月也没人知道。
// 做法：在每个回路「被调用的那一端」（应用服务 / 路由）打点 beatLoop(name, {ok})，
//   跨进程（custom server 与 Next 路由分属不同模块实例）所以落盘，不靠进程内变量。
// 落盘：LOOP_HEARTBEAT_PATH || STORE_DATA_DIR/loop-heartbeats.json || cwd/data/loop-heartbeats.json；
//   LOOP_HEARTBEAT=0 关闭。打点永不抛错：台账坏了不能拖垮回路本身。
import fs from 'node:fs';
import path from 'node:path';
import loopWatch from './loopWatch.cjs';

export const KNOWN_LOOPS = Object.freeze({
  push_guardian: { label: '推送守护', gate: 'always' },
  bundle_loop: { label: '分钟级打捆（只写建议）', gate: 'TOMORROW_BUNDLE_LOOP' }, // G1 2026-12-11：默认关
  threshold_tune: { label: '天级调阈（影子/生效）', gate: 'TOMORROW_THRESHOLD_TUNE / TOMORROW_THRESHOLD_APPLY' }, // G1：默认影子
  nightly_rebuild: { label: '夜间记忆重建', gate: 'always' },
  brief_jobs: { label: '早晚简报', gate: 'MANAGE_BYPASS / BRIEF_JOBS' },
  tck_pregen: { label: '今日卡预生成', gate: 'TCK_CARD + TCK_PREGEN' },
  routines: { label: '例程驱动', gate: 'MANAGE_BYPASS / ROUTINES_TICK' },
  task_reaper: { label: '任务租约回收', gate: 'MANAGE_BYPASS / TASK_REAPER_TICK' },
  manage_recover: { label: '管理队列恢复', gate: 'MANAGE_BYPASS + GUARDIAN_TOKEN' },
});

export function heartbeatPath(env = process.env) {
  return env.LOOP_HEARTBEAT_PATH ||
    path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'loop-heartbeats.json');
}

function readRaw(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && parsed.loops && typeof parsed.loops === 'object' ? parsed : { loops: {} };
  } catch { return { loops: {} }; }
}

/** 打一次点。ok=false 计连败；返回写入后的这条（测试/日志用），失败返回 null。 */
export function beatLoop(name, { ok = true, note = '', now = Date.now(), env = process.env } = {}) {
  if (env.LOOP_HEARTBEAT === '0' || typeof name !== 'string' || !/^[a-z_]{2,40}$/.test(name)) return null;
  try {
    const file = heartbeatPath(env);
    const state = readRaw(file);
    const prev = state.loops[name] || {};
    const at = new Date(now).toISOString();
    const row = {
      lastRunAt: at,
      lastOk: !!ok,
      lastOkAt: ok ? at : (prev.lastOkAt || null),
      consecutiveFailures: ok ? 0 : (Number(prev.consecutiveFailures) || 0) + 1,
      runs: (Number(prev.runs) || 0) + 1,
      note: String(note || '').slice(0, 160),
    };
    state.loops[name] = row;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
    return row;
  } catch { return null; }
}

/** 台账快照：已知回路全列出；从没跑过的标 never（可能是没开，也可能是坏了——gate 写明开关）。 */
export function loopSnapshot({ now = Date.now(), env = process.env } = {}) {
  const state = readRaw(heartbeatPath(env));
  const names = [...new Set([...Object.keys(KNOWN_LOOPS), ...Object.keys(state.loops)])];
  return names.map((name) => {
    const row = state.loops[name] || null;
    const meta = KNOWN_LOOPS[name] || { label: name, gate: 'unknown' };
    const ageMs = row ? now - Date.parse(row.lastRunAt) : null;
    // 基座补全 #4：太久没打点 = stale（节拍见 loopWatch.cjs LOOP_CADENCE），比「最后一次成功」更早暴露停摆
    const health = row ? loopWatch.loopHealth(name, row, now) : null;
    const status = !row ? 'never' : row.consecutiveFailures > 0 ? 'failing' : health && health.status === 'stale' ? 'stale' : 'ok';
    return { name, label: meta.label, gate: meta.gate, status, ageMinutes: ageMs == null ? null : Math.round(ageMs / 60000), ...(row || {}) };
  });
}

/** 告警出口（2026-12-11 交接 §9）：/api/health?detail=1 的 alerts 字段走这里，与看门共用 loopWatch 的实现 */
export function loopAlertSnapshot(options) {
  return loopWatch.loopAlertSnapshot(options);
}
