// capacityInfer.js — B2 #49 容量推断（规则版三档，OWN）
//
// 概念依据：B1「接得住签」——容量：够 / 紧 / 满了（B1:340）；capacity 是 user_state 四字段之一
// （精力+专注力分开判，B1:189），且**只影响「这一次」**（B1:189、B1:704）。
// 重要红线（B1:650-653）：capacity 判断绝不能变成能力判断——"他专注力不行/能力丧失"是自我实现的偏见；
// 只能描述"环境征用/此刻余量"，并且只影响本次呈现形态。本模块的 reason/标签遵守该口径。
//
// 本任务只做可实现的规则版：
//   inferCapacity({pendingCount, todayDoneCount, scene, hour})
//     休息(rest) → 够
//     pending≥5 或 todayDone≥8 → 满
//     pending≥3 → 紧
//     否则 → 够
//   返回 {ok, capacity:'enough'|'tight'|'full', label:'够'|'紧'|'满', reason, basis, thresholds, rule, honesty}
//   basis 只列输入事实（不推断）；非法输入 fail-closed（code='capacity.invalid_input'）。
//
//   capacityNoteOf(capacity, {form})：与 #63 selectForm 的衔接**注记**（不改 briefForm.js）：
//     满 → 建议 form='one'（一句话），并注明"整合批挂接"；紧 → 保持简报（不改 form）；够 → 不改。
//
// 诚实口径：本模块不读传感器/不推断真实精力与专注力，不冒充 user_state；端点一律标注
//   「规则版容量推断·非真实精力感知」。
// 迁移 023_capacity_log.sql 为 SQLite 日志表预留；运行时 JSON 域 createCapacityLog 与 014/016 同模式。
import fs from 'node:fs';
import path from 'node:path';
import { SCENES } from './sceneContext.js';

import { CAPACITY_LEVELS, CAPACITY_LABEL, CAPACITY_COPY, CAPACITY_NOTE_TARGET, CAPACITY_NOTE_HOOK } from './contracts/capacity.js';
export { CAPACITY_LEVELS, CAPACITY_LABEL };

export const CAPACITY_VERSION = 1;
export const CAPACITY_THRESHOLDS = Object.freeze({ pendingFull: 5, pendingTight: 3, doneFull: 8 });
export const CAPACITY_RULE = '规则版容量推断（纯规则：任务计数+场景；不读传感器、不推断精力/专注力）';
export const CAPACITY_HONESTY = '非真实精力感知：满/紧只影响本次呈现形态；不做能力判断（B1:650-653）';

export const CAPACITY_SCENES = Object.freeze([...SCENES]);

function fail(code, message, extra = {}) {
  return { ok: false, error: { code, message, ...extra } };
}
function intGE0(v) {
  return Number.isInteger(v) && v >= 0;
}

/**
 * 活动信号 → 容量三档（纯函数，无副作用）。
 * @param {{pendingCount:number, todayDoneCount:number, scene?:string, hour?:number|null}} input
 * @returns {ok:true, capacity, label, reason, basis, thresholds, rule, honesty} | {ok:false,error}
 */
export function inferCapacity(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('capacity.invalid_input', '输入必须是对象');
  const { pendingCount, todayDoneCount } = input;
  if (!intGE0(pendingCount)) return fail('capacity.invalid_input', 'pendingCount 必须是 ≥0 的整数');
  if (!intGE0(todayDoneCount)) return fail('capacity.invalid_input', 'todayDoneCount 必须是 ≥0 的整数');
  const scene = input.scene === undefined || input.scene === null ? 'work' : String(input.scene);
  if (!CAPACITY_SCENES.includes(scene)) return fail('capacity.invalid_input', 'scene 仅支持 ' + CAPACITY_SCENES.join('/'));
  const hourRaw = input.hour === undefined ? null : input.hour;
  const hour = hourRaw === null ? null : Number(hourRaw);
  if (hour !== null && (!Number.isInteger(hour) || hour < 0 || hour > 23)) return fail('capacity.invalid_input', 'hour 必须是 0–23 的整数或 null');
  const basis = { pendingCount, todayDoneCount, scene, hour };
  let capacity;
  let reason;
  if (scene === 'rest') {
    capacity = 'enough';
    reason = '场景=休息：按规则版口径给「够」（休息时不做任务压力推断，也不推断真实精力）';
  } else if (pendingCount >= CAPACITY_THRESHOLDS.pendingFull || todayDoneCount >= CAPACITY_THRESHOLDS.doneFull) {
    capacity = 'full';
    reason = '待处理 ' + pendingCount + ' 项、今日已处置 ' + todayDoneCount + ' 项，达到规则阈值（pending≥' + CAPACITY_THRESHOLDS.pendingFull + ' 或 done≥' + CAPACITY_THRESHOLDS.doneFull + '）：按「满」处理——只影响这一次呈现，不做能力判断';
  } else if (pendingCount >= CAPACITY_THRESHOLDS.pendingTight) {
    capacity = 'tight';
    reason = '待处理 ' + pendingCount + ' 项，达到规则阈值（pending≥' + CAPACITY_THRESHOLDS.pendingTight + '）：按「紧」处理——保持简报，不展开';
  } else {
    capacity = 'enough';
    reason = '待处理 ' + pendingCount + ' 项、今日已处置 ' + todayDoneCount + ' 项，未触及规则阈值：按「够」处理';
  }
  return {
    ok: true,
    version: CAPACITY_VERSION,
    capacity,
    label: CAPACITY_LABEL[capacity],
    reason,
    basis,
    thresholds: { ...CAPACITY_THRESHOLDS },
    rule: CAPACITY_RULE,
    honesty: CAPACITY_HONESTY,
  };
}

/**
 * 与 #63 selectForm 的衔接注记（不改 briefForm.js；整合批挂接）。
 * @param {'enough'|'tight'|'full'} capacity
 * @param {{form?:string|null, reason?:string}} [options] 当前已选形态（可为 null，仅给建议）
 * @returns {ok:true, capacity, label, form, changed, note, reasonSuffix, integration} | {ok:false,error}
 */
export function capacityNoteOf(capacity, { form = null, reason = '' } = {}) {
  if (!CAPACITY_LEVELS.includes(capacity)) return fail('capacity.invalid_input', '非法容量档：' + String(capacity));
  const current = form === undefined || form === null ? null : String(form);
  const label = CAPACITY_LABEL[capacity];
  const integration = { target: CAPACITY_NOTE_TARGET, status: 'pending', hook: CAPACITY_NOTE_HOOK, note: '本批不改 briefForm.js；整合批把 capacityNoteOf 结果并入 selectForm 选择/理由' };
  if (capacity === 'full') {
    const changed = current !== 'one';
    return {
      ok: true,
      capacity,
      label,
      form: 'one',
      changed,
      note: CAPACITY_COPY.fullPrefix + (current ? CAPACITY_COPY.originalFormPrefix + current + '；' : '') + CAPACITY_COPY.fullSuffix,
      reasonSuffix: CAPACITY_COPY.fullReason,
      integration,
    };
  }
  if (capacity === 'tight') {
    return {
      ok: true,
      capacity,
      label,
      form: current,
      changed: false,
      note: CAPACITY_COPY.tightNote,
      reasonSuffix: CAPACITY_COPY.tightReason,
      integration,
    };
  }
  return { ok: true, capacity, label, form: current, changed: false, note: null, reasonSuffix: '', integration };
}

// ---------------- 容量日志 JSON 域（迁移 023_capacity_log.sql 预留 SQLite 统一落库；与 014/016 同模式） ----------------
export const CAPACITY_LOG_VERSION = 1;

export function capacityLogPath(env = process.env) {
  return env.TOMORROW_CAPACITY_LOG_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'capacity-log.json');
}

// ---------- 并发写锁 + 原子写（与 feedback.js 同模式：O_EXCL 锁 + PID/stale 清理 + tmp/fsync/rename） ----------
function isStaleLock(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    const pid = parseInt(raw, 10);
    if (!Number.isInteger(pid) || pid <= 0) return true;
    try { process.kill(pid, 0); return false; } catch (e) { return e && e.code === 'ESRCH'; }
  } catch (_) {
    return true;
  }
}

function withWriteLock(filePath, fn) {
  const lockPath = filePath + '.lock';
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let fd = null;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      break;
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      if (isStaleLock(lockPath)) {
        try { fs.unlinkSync(lockPath); } catch (_) {}
        continue;
      }
      const until = Date.now() + 5;
      while (Date.now() < until) { /* 短暂等待锁释放 */ }
    }
  }
  if (fd === null) throw new Error('state store busy (lock held)');
  try {
    try { fs.writeFileSync(fd, String(process.pid), 'utf8'); } catch (_) {}
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
    try { fs.unlinkSync(lockPath); } catch (_) {}
  }
}

function atomicWrite(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx');
    fs.writeFileSync(fd, JSON.stringify(value), 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { if (fd !== null) fs.closeSync(fd); } catch (_) {}
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

export function createCapacityLog({ filePath = capacityLogPath(), now = Date.now, max = 200 } = {}) {
  const ts = () => (typeof now === 'function' ? now() : now);
  const read = () => {
    if (!fs.existsSync(filePath)) return { version: CAPACITY_LOG_VERSION, entries: [] };
    const s = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!s || s.version !== CAPACITY_LOG_VERSION || !Array.isArray(s.entries)) throw new Error('invalid capacity log');
    for (const e of s.entries) {
      if (!e || typeof e.actor !== 'string' || !CAPACITY_LEVELS.includes(e.capacity)) throw new Error('invalid capacity entry');
    }
    return s;
  };
  const write = (s) => { atomicWrite(filePath, s); return { ok: true }; };
  return {
    filePath,
    record({ actor, capacity, pendingCount = null, todayDoneCount = null, scene = null, hour = null, basis = null }) {
      if (typeof actor !== 'string' || !actor.trim()) return fail('capacity.invalid_input', 'actor 必填');
      if (!CAPACITY_LEVELS.includes(capacity)) return fail('capacity.invalid_input', '非法容量档');
      try {
        return withWriteLock(filePath, () => {
          const s = read();
          const entry = { actor, capacity, pendingCount, todayDoneCount, scene, hour, basis, at: new Date(ts()).toISOString() };
          s.entries.push(entry);
          const mine = s.entries.filter((e) => e.actor === actor);
          if (mine.length > max) {
            const keep = new Set(mine.slice(-max));
            s.entries = s.entries.filter((e) => e.actor !== actor || keep.has(e));
          }
          write(s);
          return { ok: true, entry };
        });
      } catch (e) {
        return fail('capacity.storage_error', '容量日志写入失败：' + String((e && e.message) || e));
      }
    },
    list(actor, limit = 20) {
      const s = read();
      const n = Number.isInteger(limit) && limit > 0 ? limit : 20;
      return { entries: s.entries.filter((e) => e.actor === actor).slice(-n) };
    },
  };
}

export const CAPACITY = Object.freeze({
  CAPACITY_LEVELS,
  CAPACITY_LABEL,
  CAPACITY_THRESHOLDS,
  inferCapacity,
  capacityNoteOf,
  createCapacityLog,
});
