// 批次B：显式反馈 + 任务呈现状态（OWN 规则版，非 Today user_state 算法——材料中无真实 user_state 算法）。
// 持久化：独立 JSON 反馈域（不依赖 server/store/*），路径由环境决定，测试可隔离。
// 依赖方向：feedback.js → preferences.js（仅取冻结常量与纯判定），preferences.js 不反向依赖。
//
// Codex 复审修正（2026-11-27，两轮）：
//  - 原子写：写临时文件 + fsync + rename，避免半截文件；
//  - 损坏必须报错：JSON 损坏/版本不符 → degraded 状态，写操作返回 storage_error，读操作不静默清空；
//  - 写锁：O_EXCL 锁文件，拿不到锁返回 storage_error('busy')，不丢更新；
//  - 明确边界：单进程演示可用；跨进程并发与 G01 单一写入权威未证（UNKNOWN）。
//  - P1（第二轮复审）：**去掉内存缓存 + 锁内 read-modify-write**。旧实现锁只包最后写入，两个实例基于各自缓存构造 next → 顺序写丢更新；缓存使 health 对已损坏文件仍报正常。现：每次读都走磁盘；commit 在锁内「读最新→变更→原子写」；health 每次读磁盘。

// ============ 冻结契约（批次B） ============
// FeedbackRecord:
//   { feedbackId: string, taskId: string|null, theme: string|null, kind, actor: string, createdAt: ISO8601 }
//   kind ∈ FEEDBACK_KINDS = ['not_interested', 'dismiss']；taskId 与 theme 至少一个非空。
//   actor 由服务端 context 提供，body 不得授予。
// TaskStateRecord:
//   { taskId: string, actor: string, state: 'pending'|'deferred'|'muted', deferredUntil: epoch-ms|null, updatedAt: ISO8601 }
//   M03 additive：deferralCount（延后记账，number，缺省 0）——state==='deferred' 时 +1 累计；
//   pending（恢复）/muted 不重置；旧记录读侧按 0 归一。
//   deferred：有期限，默认 DEFER_TTL_MS(24h) 后自动恢复 pending；
//   muted：持久直到手动恢复（restoreTaskState），期间 feed 不出现该任务。
// 错误格式：{ object:'error', code, message }；code ∈ invalid_input | conflict | not_found | forbidden | storage_error。
// 作用域命中规则（冻结）：查询按「提供的字段」合取过滤；record 中为 null 的字段只命中未提供该字段的查询。
// 撤回 = 删除该 feedbackId 一行，其他任务/主题的反馈不受影响。
// 持久化文件：process.env.TOMORROW_STATE_PATH || <STORE_DATA_DIR>/tomorrow-state.json（version:1）。
// ==========================================

import fs from 'node:fs';
import { persistStateAtomic } from '../../lib/atomicJson.js';
export { persistStateAtomic };
import { authnEnabled } from './authn/config.js';
import path from 'node:path';
import { CARD_FEEDBACK_CODES } from './contracts/cardFeedback.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { decodeMessageReaction, normalizeStoredReaction } from './messageReactions.js';
import { DEFER_TTL_MS, TASK_STATES, effectiveTaskState } from './preferences.js';
import { normalizeQualityTags } from './qualityTags.js';
import { FEEDBACK_AXES, pickFeedbackAxes } from './contracts/feedbackAxes.js';
import { validNewFeedbackId } from './feedbackId.js';

export { FEEDBACK_AXES, pickFeedbackAxes } from './contracts/feedbackAxes.js';

export const FEEDBACK_KINDS = ['not_interested', 'dismiss', 'rating', 'reaction'];
export const DEFAULT_STATE_FILENAME = 'tomorrow-state.json';
export const STATE_VERSION = 1;

// ============ M07 三维正交反馈（helpfulness/accuracy/timing 独立计数） ============
// 与 kind 反馈正交：qualityLogs 按 actor 累计三维计数，每次 recordQuality 各维对应桶 +1（锁内写）。
// 维度与取值白名单（冻结）：
//   helpfulness ∈ ['yes','half','no']；accuracy ∈ ['ok','wrong']；timing ∈ ['good','bad']
export const QUALITY_DIMENSIONS = {
  helpfulness: ['yes', 'half', 'no'],
  accuracy: ['ok', 'wrong'],
  timing: ['good', 'bad'],
};

export function resolveStatePath(env = process.env) {
  const dataDir = env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
  const demoPath = env.TOMORROW_STATE_PATH || path.join(dataDir, DEFAULT_STATE_FILENAME);
  if (!authnEnabled(env)) return demoPath;
  // Keep the legacy feedback ID namespace and its persisted task states intact on rollback.
  return /\.json$/i.test(demoPath) ? demoPath.replace(/\.json$/i, '.authn.json') : demoPath + '.authn.json';
}

const err = (code, message) => ({ object: 'error', code, message });
const storageErr = (message) => ({ ok: false, object: 'error', code: 'storage_error', message });

function emptyState() {
  return { version: STATE_VERSION, feedbacks: [], pendingFeedbacks: [], taskStates: [], qualityLogs: {} };
}

// K5 纯过滤/归一（主 store 与请求级快照共用，语义完全一致；无 IO）：
// 冻结契约「查询按提供的字段合取过滤；record 中为 null 的字段只命中未提供该字段的查询」。
export function filterFeedbacks(feedbacks, { actor, taskId, theme } = {}) {
  return (Array.isArray(feedbacks) ? feedbacks : []).filter((f) => {
    if (actor !== undefined && actor !== null && f.actor !== actor) return false;
    if (taskId !== undefined && taskId !== null) {
      if (f.taskId === null || f.taskId !== taskId) return false;
    }
    if (theme !== undefined && theme !== null) {
      if (f.theme === null || f.theme !== theme) return false;
    }
    return true;
  });
}

// M07 纯函数（无 IO）：
// validQuality：字段白名单校验（三维齐全、每维取值白名单、无未知字段），非法返回 null，合法返回归一化三字段对象。
export function validQuality(q) {
  if (!q || typeof q !== 'object' || Array.isArray(q)) return null;
  const keys = Object.keys(q);
  if (keys.length !== 3 || keys.some((k) => !Object.prototype.hasOwnProperty.call(QUALITY_DIMENSIONS, k))) return null;
  const out = {};
  for (const dim of Object.keys(QUALITY_DIMENSIONS)) {
    const v = q[dim];
    if (typeof v !== 'string' || !QUALITY_DIMENSIONS[dim].includes(v)) return null;
    out[dim] = v;
  }
  return out;
}

function emptyQualityCounts() {
  return {
    helpfulness: { yes: 0, half: 0, no: 0 },
    accuracy: { ok: 0, wrong: 0 },
    timing: { good: 0, bad: 0 },
  };
}

// 读侧归一：缺日志/缺维/缺键/非整数 → 0（旧文件或部分写入安全读，不抛错、不造数据）。
function normalizeQualityCounts(logs) {
  const out = emptyQualityCounts();
  if (!logs || typeof logs !== 'object' || Array.isArray(logs)) return out;
  for (const dim of Object.keys(out)) {
    const src = logs[dim];
    if (!src || typeof src !== 'object' || Array.isArray(src)) continue;
    for (const key of Object.keys(out[dim])) {
      const n = src[key];
      if (Number.isInteger(n) && n >= 0) out[dim][key] = n;
    }
  }
  return out;
}

// deferred 到期归一（纯内存版，不落盘）：与 getTaskState/listTaskStates 的返回形状一致。
// M03 additive：deferralCount 读侧缺省 0（旧记录归一），计数由 setTaskState 写侧维护。
export function normalizeTaskStateRecord(rec, nowMs) {
  const eff = effectiveTaskState(rec, nowMs);
  const deferralCount = Number.isInteger(rec.deferralCount) && rec.deferralCount >= 0 ? rec.deferralCount : 0;
  if (eff === rec.state) {
    return rec.deferralCount === deferralCount ? rec : { ...rec, deferralCount };
  }
  return { ...rec, deferralCount, state: eff, deferredUntil: null, updatedAt: new Date(nowMs).toISOString() };
}

// 读取：缺文件=正常空态；损坏/版本不符/IO 错=明确失败（不静默返回空）
export function loadState(filePath) {  if (!fs.existsSync(filePath)) return { ok: true, state: emptyState(), missing: true };
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    return { ok: false, code: 'io', message: 'read failed: ' + String((e && e.message) || e) };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { ok: false, code: 'corrupt', message: 'invalid JSON' };
  }
  if (!parsed || parsed.version !== STATE_VERSION) {
    return { ok: false, code: 'version', message: 'version mismatch' };
  }
  if (parsed.pendingFeedbacks !== undefined && (!Array.isArray(parsed.pendingFeedbacks)
    || parsed.pendingFeedbacks.some((p) => !p?.feedback?.feedbackId || !p.feedback.actor))) {
    return { ok: false, code: 'corrupt', message: 'invalid pending feedbacks' };
  }
  if(parsed.management!==undefined&&(!parsed.management||typeof parsed.management!=='object'||Array.isArray(parsed.management)||Object.values(parsed.management).some(m=>!m||!Number.isSafeInteger(m.version)||m.version<0||!m.capabilities||typeof m.capabilities!=='object'||Array.isArray(m.capabilities)||!m.operations||typeof m.operations!=='object'||Array.isArray(m.operations))))return {ok:false,code:'corrupt',message:'invalid management state'};
  return {
    ok: true,
    state: {
      version: STATE_VERSION,
      feedbacks: Array.isArray(parsed.feedbacks) ? parsed.feedbacks : [],
      pendingFeedbacks: parsed.pendingFeedbacks ?? [],
      management: parsed.management ?? {},
      taskStates: Array.isArray(parsed.taskStates) ? parsed.taskStates : [],
      // M07：qualityLogs 读侧缺省 {}（旧文件无此域安全读）
      qualityLogs: parsed.qualityLogs && typeof parsed.qualityLogs === 'object' && !Array.isArray(parsed.qualityLogs) ? parsed.qualityLogs : {},
    },
  };
}

// 判断锁是否 stale（持有进程已不存在）：锁文件记录 PID；无 PID/非法 PID/读失败=旧格式锁，视为 stale 清理。
function isStaleLock(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    // An empty, newly created lock can belong to a writer about to publish its PID.
    if (!raw) return Date.now() - fs.statSync(lockPath).mtimeMs > 30000;
    const pid = parseInt(raw, 10);
    if (!Number.isInteger(pid) || pid <= 0) return true; // 旧格式锁（无 PID）→ stale
    try {
      process.kill(pid, 0); // 探测进程是否存在（不发送信号）
      return false; // 进程存在 → 非 stale
    } catch (e) {
      return e && e.code === 'ESRCH'; // ESRCH = 进程不存在 → stale
    }
  } catch (e) {
    return true; // 读锁文件失败 → 视为 stale
  }
}

// 写锁：锁文件 O_EXCL + 记录 PID；崩溃残留的 stale 锁自动清理后重试一次。
// 拿不到（非 stale）= storage_error('busy')，不丢更新、不静默覆盖。
function withWriteLock(filePath, fn) {
  try { fs.mkdirSync(path.dirname(filePath), { recursive: true }); }
  catch (e) { return storageErr('state directory unavailable: ' + e.message); }
  const lockPath = filePath + '.lock';
  let fd = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      break;
    } catch (e) {
      if (e && e.code === 'EEXIST') {
        if (isStaleLock(lockPath)) {
          try { fs.unlinkSync(lockPath); } catch (_) {}
          continue; // 清理 stale 锁后重试
        }
        return storageErr('state store busy (lock held)');
      }
      return storageErr('lock failed: ' + String((e && e.message) || e));
    }
  }
  if (fd === null) return storageErr('state store busy (lock held)');
  try {
    try { fs.writeFileSync(fd, String(process.pid), 'utf8'); } catch (_) {} // 记录持有者 PID（尽力而为）
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
    try { fs.unlinkSync(lockPath); } catch (_) {}
  }
}

// 健康检查：直接读磁盘（不读缓存），degraded 时暴露错误
export function inspectStateFile(filePath) {
  const r = loadState(filePath);
  return r.ok
    ? { ok: true, degraded: false, feedbacks: r.state.feedbacks.length, taskStates: r.state.taskStates.length }
    : { ok: false, degraded: true, code: r.code, message: r.message };
}

// Callbacks run synchronously under the feedback lock. SQLite supplies its own transaction.
function updateProjection(write, input) {
  try {
    const result = write(input);
    if (result?.ok) return result;
    if (result?.code === 'conflict') return { ok: false, ...err('conflict', 'feedbackId was retired') };
  } catch { /* The caller can retry with the same feedbackId. */ }
  return storageErr('feedback projection unavailable');
}

function countQuality(state, actor, vote) {
  const counts = normalizeQualityCounts(state.qualityLogs[actor]);
  for (const dim of Object.keys(QUALITY_DIMENSIONS)) counts[dim][vote[dim]] += 1;
  state.qualityLogs[actor] = counts;
  return counts;
}

export function createFeedbackStore({ filePath = resolveStatePath(), now = Date.now } = {}) {
  const ts = (x) => (typeof x === 'function' ? x() : x);

  // 读权威：每次直接读磁盘（无内存缓存），外部变化/损坏即时反映
  const read = () => {
    const r = loadState(filePath);
    if (r.ok) return { ok: true, state: r.state };
    return { ok: false, ...err('storage_error', 'state ' + r.code + ': ' + r.message) };
  };

  // 写：锁内「读最新 → transform → 原子写」，避免双实例丢更新。
  // transform(next) 可返回 { error } 中止（返回该错误、不写），或 { result } 附加返回值。
  const commit = (transform) => {
    return withWriteLock(filePath, () => {
      const r = loadState(filePath);
      if (!r.ok) return storageErr('state ' + r.code + ': ' + r.message);
      const next = {
        version: STATE_VERSION,
        feedbacks: r.state.feedbacks.slice(),
        pendingFeedbacks: r.state.pendingFeedbacks.slice(),
        management: structuredClone(r.state.management ?? {}),
        taskStates: r.state.taskStates.slice(),
        qualityLogs: { ...r.state.qualityLogs }, // M07：与反馈域同锁同原子写
      };
      const outcome = transform ? transform(next) : {};
      if (outcome && outcome.error) return outcome.error;
      if (outcome?.unchanged) return { ok: true, result: outcome.result };
      const w = persistStateAtomic(filePath, next);
      if (!w.ok) return storageErr(w.message);
      return { ok: true, state: next, result: outcome && outcome.result ? outcome.result : null };
    });
  };

  const listFeedback = ({ actor, taskId, theme } = {}) => {
    const cur = read();
    if (!cur.ok) return [];
    return filterFeedbacks(cur.state.feedbacks, { actor, taskId, theme });
  };

  const setTaskState = ({ taskId, actor, state, ttlMs }) => {
    if (!taskId || !actor) return { ok: false, ...err('invalid_input', 'taskId/actor required') };
    if (!TASK_STATES.includes(state)) return { ok: false, ...err('invalid_input', 'state invalid') };
    if (state === 'deferred' && ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs < 0)) {
      return { ok: false, ...err('invalid_input', 'ttlMs invalid') };
    }
    const nowMs = ts(now);
    const rec = {
      taskId: String(taskId),
      actor,
      state,
      deferredUntil: state === 'deferred' ? nowMs + (ttlMs ?? DEFER_TTL_MS) : null,
      updatedAt: new Date(nowMs).toISOString(),
    };
    const w = commit((s) => {
      const i = s.taskStates.findIndex((x) => x.taskId === rec.taskId && x.actor === rec.actor);
      // M03 会记账的延迟：deferred 累计 +1；pending 恢复/muted 不重置；旧记录缺省 0。
      const prev = i >= 0 ? s.taskStates[i] : null;
      const prevCount = prev && Number.isInteger(prev.deferralCount) && prev.deferralCount >= 0 ? prev.deferralCount : 0;
      rec.deferralCount = state === 'deferred' ? prevCount + 1 : prevCount;
      if (i >= 0) s.taskStates[i] = rec;
      else s.taskStates.push(rec);
    });
    if (!w.ok) return w;
    return { ok: true, state: rec };
  };

  const restoreTaskState = ({ taskId, actor }) => setTaskState({ taskId, actor, state: 'pending' });

  return {
    manageQueued({limit=100}={}){const r=read();if(!r.ok)return r;const items=[];for(const [actor,state] of Object.entries(r.state.management||{}))for(const op of Object.values(state.operations||{}))if(op.status==='queued')items.push({actor,operationId:op.operationId});return {ok:true,items:items.sort((a,b)=>(a.actor+a.operationId).localeCompare(b.actor+b.operationId)).slice(0,limit)};},
    manageRead(actor) {const r=read();return r.ok?{ok:true,state:structuredClone(r.state.management?.[actor]??{version:0,capabilities:{},operations:{}})}:r;},
    manageCommit(actor, transform) {return commit(next=>{next.management??={};const current=next.management[actor]??{version:0,capabilities:{},operations:{}};const outcome=transform(current);if(outcome?.error)return {error:outcome.error};next.management[actor]=current;return {result:outcome?.result};});},
    filePath,

    // 每次读磁盘，反映真实健康状态（不含缓存）
    health() {
      const h = inspectStateFile(filePath);
      return h.ok ? { ok: true, degraded: false } : { ok: false, degraded: true, code: h.code, message: h.message };
    },

    recordFeedback({ reportTargetVersion, reportSource = null, feedbackId, taskId = null, theme = null, kind, actor, msgId = null, target = null, rating = null, reasons = null, emoji = null, by = null, comment = null, snapshot = null, reasonCode, qualityTags, qualityTopic = null,
      reactionCode, conversationId = 'main', ...axisInput }, { project, quality: vote } = {}) {
      if (!actor) return { ok: false, ...err('invalid_input', 'actor required') };
      if (!kind || !FEEDBACK_KINDS.includes(kind)) return { ok: false, ...err('invalid_input', 'kind invalid') };
      if (feedbackId !== undefined && !validNewFeedbackId(feedbackId)) {
        return { ok: false, ...err('invalid_input', '反馈 ID 无效或超过 128 个字符') };
      }
      const axes = pickFeedbackAxes(axisInput);
      for (const [axis, value] of Object.entries(axes)) {
        if (typeof value !== 'string' || !FEEDBACK_AXES[axis].includes(value)) {
          return { ok: false, ...err('invalid_input', axis + ' invalid') };
        }
      }
      const tid = taskId ? String(taskId) : null;
      const th = theme ? String(theme) : null;
      const mid = msgId ? String(msgId) : null;
      // 锚点：卡片反馈锚 taskId/theme；消息反馈（rating/reaction）锚 msgId
      if (!tid && !th && !mid) return { ok: false, ...err('invalid_input', 'taskId、theme 或 msgId 至少一个') };
      // kind 特化校验（2026-11-30 统一反馈模型）
      if (kind === 'rating' && rating !== 'up' && rating !== 'down') return { ok: false, ...err('invalid_input', 'rating 须为 up/down') };
      const reaction = kind === 'reaction' ? decodeMessageReaction({ reactionCode, emoji }) : null;
      if (kind === 'reaction' && (!mid || !reaction || typeof conversationId !== 'string'
          || !/^[A-Za-z0-9._-]{1,100}$/.test(conversationId))) {
        return { ok: false, ...err('invalid_input', '消息回应、消息编号或会话编号无效') };
      }
      if (reasonCode !== undefined && (
        !['dismiss', 'not_interested'].includes(kind) || !(tid || th)
        || typeof reasonCode !== 'string' || !CARD_FEEDBACK_CODES.includes(reasonCode)
      )) return { ok: false, ...err('invalid_input', '卡片反馈原因无效') };
      const quality = normalizeQualityTags({ kind, rating, reasons, qualityTags });
      if (!quality.ok) return quality;
      const id = feedbackId || 'fb-' + randomUUID().slice(0, 12);
      const rec = { feedbackId: id, taskId: tid, theme: th, kind, actor, createdAt: new Date(ts(now)).toISOString(), ...axes };
      if(reportTargetVersion!==undefined){if(kind!=='rating'||rating!=='down'||!tid||!['string','number'].includes(typeof reportTargetVersion))return {ok:false,code:'invalid_input'};rec.reportTargetVersion=reportTargetVersion;rec.reportScope='task_version';if(reportSource!==null){if(reportSource!=='card-feedback')return {ok:false,code:'invalid_input'};rec.reportSource='card-feedback';}}
      if (reasonCode !== undefined) rec.reasonCode = reasonCode;
      if (mid) rec.msgId = mid;
      if (target) rec.target = String(target);
      if (quality.tags.length) rec.qualityTags = quality.tags;
      if (typeof qualityTopic === 'string' && qualityTopic) rec.qualityTopic = qualityTopic;
      if (kind === 'rating') {
        rec.rating = rating;
        rec.reasons = Array.isArray(reasons) ? reasons.map((x) => String(x)).slice(0, 8) : [];
        if (comment) rec.comment = String(comment).slice(0, 500);
      }
      if (kind === 'reaction') {
        if (reaction.code) rec.reactionCode = reaction.code;
        rec.emoji = reaction.emoji;
        rec.conversationId = conversationId;
        rec.by = by === 'ai' ? 'ai' : 'user';
      }
      const qualityVote = validQuality(vote);
      const conflict = { ok: false, ...err('conflict', 'feedbackId exists') };
      const accountMode = authnEnabled();
      const sameId = (f) => f.feedbackId === id && (!accountMode || f.actor === actor);
      const w = commit((s) => {
        const existing = s.feedbacks.find(sameId);
        if (existing) {
          if (kind === 'reaction' && !qualityVote && isDeepStrictEqual(
            normalizeStoredReaction({ ...existing, createdAt: rec.createdAt }), normalizeStoredReaction(rec))) {
            return { unchanged: true, result: { feedback: existing, created: false } };
          }
          return { error: conflict };
        }
        if (kind === 'reaction' && s.feedbacks.some((f) => f.kind === kind && f.actor === actor && f.msgId === mid
            && (f.conversationId || 'main') === conversationId && f.by === rec.by)) {
          return { error: { ok: false, ...err('conflict', '这条消息已有回应，请先撤回') } };
        }
        const pending = s.pendingFeedbacks.find((p) => sameId(p.feedback));
        if (pending) {
          // Retries must describe the original request, including its owner and optional vote.
          rec.createdAt = pending.feedback.createdAt;
          if (!project || !isDeepStrictEqual(normalizeStoredReaction(pending.feedback), normalizeStoredReaction(rec))
              || !isDeepStrictEqual(pending.vote, qualityVote)) return { error: conflict };
        }
        if (project) {
          // Persist an invisible intent before crossing into SQLite. A crash between either
          // write leaves the original id and payload available for a deterministic retry.
          if (!pending) {
            s.pendingFeedbacks.push({ feedback: rec, vote: qualityVote });
            const staged = persistStateAtomic(filePath, s);
            if (!staged.ok) return { error: storageErr(staged.message) };
          }
          const projection = updateProjection(project, { actor, fb: rec, allowReplay: Boolean(pending) });
          if (!projection.ok && projection.code !== 'conflict') return { error: projection };
          s.pendingFeedbacks = s.pendingFeedbacks.filter((p) => !sameId(p.feedback));
          if (!projection.ok) return { result: { rejected: projection } };
        }
        s.feedbacks.push(rec);
        if (qualityVote) countQuality(s, actor, qualityVote);
        return { result: { feedback: rec, created: true } };
      });
      if (!w.ok) return w.code === 'storage_error' ? { ...w, feedbackId: id } : w;
      return w.result.rejected || { ok: true, ...w.result };
    },

    revokeFeedback({ feedbackId, actor }, { retire, wantReceipt = false } = {}) {
      if (!feedbackId || !actor) return { ok: false, ...err('invalid_input', 'feedbackId/actor required') };
      const accountMode = authnEnabled();
      const sameId = (f) => f.feedbackId === feedbackId && (!accountMode || f.actor === actor);
      const w = commit((s) => {
        const record = s.feedbacks.find(sameId)
          || s.pendingFeedbacks.find((p) => sameId(p.feedback))?.feedback;
        if (record && record.actor !== actor) return { error: { ok: false, ...err('forbidden', 'not feedback owner') } };
        if (retire) {
          // Keep the owner and feedback until SQLite commits. A failed JSON rename can
          // then be retried under the same lock, even after a process restart.
          const projection = updateProjection(retire, { actor, feedbackId, ownerRecord: Boolean(record), wantReceipt });
          if (!projection.ok) return { error: projection };
          if (!record && wantReceipt && projection.replayed) {
            return { unchanged: true, result: { removed: true, feedbackId, feedback: null, replayed: true } };
          }
          if (!record && projection.retired > 0) {
            // Older versions removed only the JSON row. The scoped SQLite link proves ownership.
            return { unchanged: true, result: { removed: true, feedbackId, feedback: null, reconciled: true } };
          }
        }
        if (!record) return { error: { ok: false, ...err('not_found', 'feedback not found') } };
        s.feedbacks = s.feedbacks.filter((f) => !sameId(f));
        s.pendingFeedbacks = s.pendingFeedbacks.filter((p) => !sameId(p.feedback));
        return { result: { removed: true, feedback: record } };
      });
      return w.ok ? { ok: true, ...w.result } : w;
    },

    listFeedback,

    feedbackKindsFor(query = {}) {
      return listFeedback(query).map((f) => f.kind);
    },

    // ===== M07 三维正交反馈 =====
    // recordQuality：三维各自 +1 独立累计（锁内 read-modify-write，与 feedbacks 同锁同原子写）；
    // 非法 quality → invalid_input 且不落库。
    recordQuality({ actor, quality }) {
      if (!actor) return { ok: false, ...err('invalid_input', 'actor required') };
      const vq = validQuality(quality);
      if (!vq) return { ok: false, ...err('invalid_input', 'quality invalid') };
      const w = commit((s) => {
        const next = countQuality(s, actor, vq);
        return { result: { quality: vq, counts: next } };
      });
      if (!w.ok) return w;
      return { ok: true, ...w.result };
    },

    // qualityCounts：读侧返回按 actor 的归一计数（未知 actor/旧文件 → 全 0）。
    qualityCounts({ actor }) {
      if (!actor) return { ok: false, ...err('invalid_input', 'actor required') };
      const cur = read();
      if (!cur.ok) return cur;
      return { ok: true, actor, counts: normalizeQualityCounts(cur.state.qualityLogs[actor]) };
    },

    setTaskState,
    restoreTaskState,

    getTaskState({ taskId, actor }) {
      const cur = read();
      if (!cur.ok) return null;
      const rec = cur.state.taskStates.find((x) => x.taskId === taskId && x.actor === actor);
      if (!rec) return null;
      const norm = normalizeTaskStateRecord(rec, ts(now));
      if (norm !== rec) {
        commit((s) => {
          const i = s.taskStates.findIndex((x) => x.taskId === taskId && x.actor === actor);
          if (i >= 0) s.taskStates[i] = norm;
        });
      }
      return norm;
    },

    listTaskStates({ actor } = {}) {
      const cur = read();
      if (!cur.ok) return [];
      const nowMs = ts(now);
      return cur.state.taskStates
        .filter((r) => actor === undefined || actor === null || r.actor === actor)
        .map((rec) => normalizeTaskStateRecord(rec, nowMs));
    },

    // K5 请求级读快照：loadState 一次（不再逐查询读盘），返回与主 store 同签名的只读查询对象。
    // 快照不写盘（GET 零写入承诺不破：deferred 到期只做内存归一，不 commit）；
    // 损坏/IO 错：查询返回与主 store 读语义一致的空结果，但快照对象带 error 字段显式暴露（不静默）。
    fresh() {
      const cur = read();
      const state = cur.ok ? cur.state : { version: STATE_VERSION, feedbacks: [], taskStates: [] };
      const nowMs = ts(now);
      const listFeedbackS = (query = {}) => filterFeedbacks(state.feedbacks, query);
      return {
        fresh: true,
        error: cur.ok ? null : { object: 'error', code: 'storage_error', message: 'state ' + cur.code + ': ' + cur.message },
        listFeedback: listFeedbackS,
        feedbackKindsFor(query = {}) {
          return listFeedbackS(query).map((f) => f.kind);
        },
        getTaskState({ taskId, actor }) {
          const rec = state.taskStates.find((x) => x.taskId === taskId && x.actor === actor);
          return rec ? normalizeTaskStateRecord(rec, nowMs) : null;
        },
        listTaskStates({ actor } = {}) {
          return state.taskStates
            .filter((r) => actor === undefined || actor === null || r.actor === actor)
            .map((rec) => normalizeTaskStateRecord(rec, nowMs));
        },
      };
    },
  };
}

let defaultStore = null;
export function defaultFeedbackStore() {
  const filePath = resolveStatePath();
  if (defaultStore?.filePath !== filePath) defaultStore = createFeedbackStore({ filePath });
  return defaultStore;
}
