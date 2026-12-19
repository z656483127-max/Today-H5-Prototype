// 工作域到点投递记录（L3 · owner 域 JSON 存储，2026-12-14 第二轮 P0-3）：STORE_DATA_DIR/work-notifications.json。
// 口径：提醒(event.reminders) 到点 / 例程(routine) 到点执行 → 服务端记一条通知（去重、错过补发一次、Asia/Shanghai）。
// 去重键 = owner|kind|refId|fireAt；同一条提醒/同一次例程只记一次（重启/重复拉取不重复）。
// 保留：每 owner 最近 200 条、全局 14 天；文件锁 + 原子写。
// 生命周期（task-126）：被作废的记录不物理删除，写 revokedAt/revokedReason 留作历史；默认读取/未读/推送都只看有效记录。
//   同 key 的有效事件再次出现（例如延后到期后回到窗口）时重新激活原记录，不产生第二条（去重键不变）。
// 读取口径（task-117/119/122）：文件不存在/从未创建 = 合法空；文件存在且逐条通过记录级 schema + 统一时间解析 = 正常读；
//   损坏（JSON/结构/记录字段/类型/非法 fireAt 等）或读失败 = WorkNotificationsStoreError（fail-closed，禁止当空覆盖旧数据）；
//   版本不受支持 = 同样拒绝读写并保留原文件。观测口 notificationStats 不抛错，但带 ok:false/code。schema 见文件末。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';

export const WORK_NOTIFICATIONS_VERSION = 1;
export const MAX_NOTIFICATIONS_PER_OWNER = 200;
export const MAX_NOTIFICATIONS_TOTAL = 2000;
export const WORK_NOTIFICATIONS_ERROR_CODES = Object.freeze({
  CORRUPT: 'work_notifications.corrupt',
  UNSUPPORTED_SCHEMA: 'work_notifications.unsupported_schema',
  READ_FAILED: 'work_notifications.read_failed',
  WRITE_FAILED: 'work_notifications.write_failed',
});

// 读路径（listNotifications/notificationsForActor）遇到损坏/读失败/不支持版本时抛此错误；
// recordNotifications/markNotificationsSeen 不抛，改为返回 {ok:false, code, message} 并保证不写入。
export class WorkNotificationsStoreError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WorkNotificationsStoreError';
    this.code = code;
    this.status = 503;
  }
}

export function workNotificationsPath(env = process.env) {
  return env.TOMORROW_WORK_NOTIFICATIONS_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'work-notifications.json');
}
const empty = () => ({ version: WORK_NOTIFICATIONS_VERSION, items: [] });
const errText = (error) => String((error && error.message) || error).slice(0, 200);
const storeError = (code, message) => new WorkNotificationsStoreError(code, message.slice(0, 280));
function failureOf(error, fallbackCode = WORK_NOTIFICATIONS_ERROR_CODES.WRITE_FAILED) {
  if (error instanceof WorkNotificationsStoreError) return { code: error.code, message: error.message };
  return { code: fallbackCode, message: '通知存储访问失败：' + errText(error) };
}
function readStore(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    // 只有「文件不存在」是合法空（从未创建）；权限/IO/目录等读失败一律如实报错。
    if (error && error.code === 'ENOENT') return empty();
    throw storeError(WORK_NOTIFICATIONS_ERROR_CODES.READ_FAILED, '通知存储读取失败：' + errText(error));
  }
  let s;
  try {
    s = JSON.parse(text);
  } catch {
    throw storeError(WORK_NOTIFICATIONS_ERROR_CODES.CORRUPT, '通知存储文件损坏（JSON 无法解析），未覆盖原文件');
  }
  if (!s || typeof s !== 'object' || Array.isArray(s)) {
    throw storeError(WORK_NOTIFICATIONS_ERROR_CODES.CORRUPT, '通知存储文件损坏（顶层结构不对），未覆盖原文件');
  }
  if (s.version !== WORK_NOTIFICATIONS_VERSION) {
    throw storeError(WORK_NOTIFICATIONS_ERROR_CODES.UNSUPPORTED_SCHEMA, '通知存储版本不受支持（version=' + errText(s.version) + '），未写入并保留原文件');
  }
  if (!Array.isArray(s.items)) {
    throw storeError(WORK_NOTIFICATIONS_ERROR_CODES.CORRUPT, '通知存储文件损坏（items 不是数组），未覆盖原文件');
  }
  for (let i = 0; i < s.items.length; i += 1) {
    const problem = notificationRecordProblem(s.items[i]); if (problem) throw storeError(WORK_NOTIFICATIONS_ERROR_CODES.CORRUPT, '通知存储文件损坏（第 ' + (i + 1) + ' 条记录：' + problem + '），未覆盖原文件');
  }
  return s;
}
function persistOrThrow(file, state) {
  const saved = persistStateAtomic(file, state);
  if (!saved || saved.ok !== true) {
    throw storeError(WORK_NOTIFICATIONS_ERROR_CODES.WRITE_FAILED, '通知存储写入失败：' + errText(saved && (saved.message || saved.code)));
  }
}
const keyOf = (o) => [o.owner, o.kind, o.refId, o.fireAt].join('|');
function digest(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

// 幂等写入一批：已存在（同 key）跳过；返回 {ok, added, skipped, items:本次新增}。
// 读取/校验失败时 fail-closed：返回 {ok:false, code, message}，不写文件；即使本批为空也会校验既有文件。
export function recordNotifications(entries = [], { nowMs = Date.now(), env = process.env } = {}) {
  const rawList = Array.isArray(entries) ? entries : [];
  const file = workNotificationsPath(env);
  if (!rawList.length) {
    try {
      readStore(file);
      return { ok: true, added: 0, skipped: 0, items: [] };
    } catch (error) {
      return { ok: false, added: 0, skipped: 0, items: [], ...failureOf(error) };
    }
  }
  // 待写入条目先过校验：非法字段/类型整批拒绝（corrupt），不写盘、不静默丢弃。
  for (const e of rawList) {
    const incomingProblem = incomingNotificationProblem(e);
    if (incomingProblem) return { ok: false, added: 0, skipped: 0, items: [], code: WORK_NOTIFICATIONS_ERROR_CODES.CORRUPT, message: '待写入通知条目不合法（' + incomingProblem + '），未写入' };
  }
  try {
    let addedItems = [];
    let skipped = 0;
    let addedCount = 0;
    let persistedItems = [];
    let prunedCount = 0;
    withFileLock(file, () => {
      const s = readStore(file);
      const have = new Set(s.items.map(keyOf));
      const byKey = new Map(s.items.map((item) => [keyOf(item), item]));
      const now = Number(nowMs) || Date.now();
      for (const e of rawList) {
        const item = {
          id: 'ntf-' + digest(keyOf(e)),
          owner: String(e.owner),
          kind: e.kind,
          refId: String(e.refId),
          // P0-1 写侧来源（R7.1，additive）：只增来源字段（不参与去重键/keyOf，不改既有字段语义）；
          // 无来源上下文时不写 source/sourceObject，读口仍按 refId+meta 解析。来源对象由真实投递调用方给出。
          ...(typeof e.sourceKind === 'string' && e.sourceKind.trim() ? { sourceKind: e.sourceKind.trim().slice(0, 40) } : {}),
          ...(typeof e.sourceBasis === 'string' && e.sourceBasis.trim() ? { sourceBasis: e.sourceBasis.trim().slice(0, 60) } : {}),
          ...(e.sourceObject && typeof e.sourceObject === 'object' && e.sourceObject.id ? { sourceObject: { type: String(e.sourceObject.type || '').slice(0, 40), id: String(e.sourceObject.id).slice(0, 160) } } : {}),
          ...(typeof e.source === 'string' && e.source.trim() ? { source: e.source.trim().slice(0, 120) } : {}),
          ...(typeof e.origin === 'string' && e.origin.trim() ? { origin: e.origin.trim().slice(0, 60) } : {}),
          title: String(e.title || '').slice(0, 120),
          text: String(e.text || '').slice(0, 300),
          fireAt: e.fireAt,
          meta: e.meta && typeof e.meta === 'object' ? e.meta : {},
          createdAt: new Date(now).toISOString(),
          seenAt: null,
        };
        const recordProblem = notificationRecordProblem(item);
        if (recordProblem) throw storeError(WORK_NOTIFICATIONS_ERROR_CODES.CORRUPT, '待写入通知记录不合法（' + recordProblem + '），未写入');
        const k = keyOf(item);
        if (have.has(k)) {
          const prior = byKey.get(k);
          // 已作废的历史记录：同一事件/同一 fireAt 重新具备资格时重新激活（保留原 id，重新未读），不算重复。
          if (prior && prior.revokedAt) {
            const index = s.items.indexOf(prior);
            if (index >= 0) s.items[index] = item;
            byKey.set(k, item);
            addedItems.push(item);
            continue;
          }
          skipped += 1; continue;
        }
        have.add(k);
        byKey.set(k, item);
        addedItems.push(item);
        s.items.push(item);
      }
      if (addedItems.length) {
        // 清理：每 owner 保留最近 200 条；全局最多 2000；超过 14 天的丢弃。
        // 校验/清理/排序/读取统一走 parseNotificationTime（task-122）；无法解析一律 corrupt 拒绝写，绝不因 NaN 静默误删。
        const cutoff = now - 14 * 24 * 3600e3;
        let kept = s.items.filter((it) => notificationFireMs(it) >= cutoff);
        if (kept.length !== s.items.length) s.items = kept;
        const byOwner = new Map();
        for (const it of s.items) {
          if (!byOwner.has(it.owner)) byOwner.set(it.owner, []);
          byOwner.get(it.owner).push(it);
        }
        for (const [owner, arr] of byOwner) {
          if (arr.length > MAX_NOTIFICATIONS_PER_OWNER) {
            arr.sort((a, b) => notificationFireMs(a) - notificationFireMs(b));
            const drop = new Set(arr.slice(0, arr.length - MAX_NOTIFICATIONS_PER_OWNER).map((x) => x.id));
            s.items = s.items.filter((it) => !drop.has(it.id));
          }
        }
        if (s.items.length > MAX_NOTIFICATIONS_TOTAL) {
          s.items.sort((a, b) => notificationFireMs(a) - notificationFireMs(b));
          s.items = s.items.slice(s.items.length - MAX_NOTIFICATIONS_TOTAL);
        }
        // 写入结果与返回统计一致：只把 cleanup 后仍真实存在于最终持久化状态里的本次新增计入 added/items。
        const persistedKeys = new Set(s.items.map((it) => keyOf(it)));
        persistedItems = addedItems.filter((it) => persistedKeys.has(keyOf(it)));
        addedCount = persistedItems.length;
        prunedCount = addedItems.length - persistedItems.length;
        persistOrThrow(file, s);
      }
    });
    return {
      ok: true, added: addedCount, skipped, items: persistedItems,
      ...(prunedCount ? { pruned: prunedCount } : {}),
    };
  } catch (error) {
    return { ok: false, added: 0, skipped: 0, items: [], ...failureOf(error) };
  }
}

// 列出 owner 的通知（按 fireAt 降序=最新在前）；sinceMs 过滤；limit 默认 50（1..200）。
// 默认只返回有效记录（revokedAt 为空）；includeRevoked:true 连历史作废记录一起返回（审计/测试用）。
// 文件不存在 → 合法空列表；损坏/读失败/版本不支持 → 抛 WorkNotificationsStoreError（调用方必须报错，不得当空）。
export function listNotifications(owner, { sinceMs = null, limit = 50, env = process.env, includeRevoked = false } = {}) {
  const s = readStore(workNotificationsPath(env));
  const lim = Math.max(1, Math.min(200, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 50));
  let items = s.items.filter((it) => it.owner === String(owner));
  if (!includeRevoked) items = items.filter((it) => !it.revokedAt);
  if (Number.isFinite(Number(sinceMs))) items = items.filter((it) => notificationFireMs(it) >= Number(sinceMs));
  items = items.slice().sort((a, b) => notificationFireMs(b) - notificationFireMs(a) || String(b.id).localeCompare(String(a.id)));
  const unread = items.filter((it) => !it.seenAt && !it.revokedAt).length;
  return { items: items.slice(0, lim), total: items.length, unread };
}

// 标记已读（ids 缺省 = 该 owner 全部未读）；只改 seenAt，不动其它字段；已作废记录不计未读、不可被标记。
// 读取/校验/写入失败 → {ok:false, code, message} 且 changed=0；原文件保持不变。
export function markNotificationsSeen(owner, ids = null, { nowMs = Date.now(), env = process.env } = {}) {
  const file = workNotificationsPath(env);
  const want = Array.isArray(ids) ? new Set(ids.map(String)) : null;
  try {
    let changed = 0;
    withFileLock(file, () => {
      const s = readStore(file);
      const stamp = new Date(Number(nowMs) || Date.now()).toISOString();
      for (const it of s.items) {
        if (it.owner !== String(owner) || it.seenAt || it.revokedAt) continue;
        if (want && !want.has(String(it.id))) continue;
        it.seenAt = stamp; changed += 1;
      }
      if (changed) persistOrThrow(file, s);
    });
    return { ok: true, changed };
  } catch (error) { return { ok: false, changed: 0, ...failureOf(error) }; }
}

// 软作废一批通知（task-126 生命周期）：只对 owner 自己、当前仍有效的记录写 revokedAt/revokedReason；
// 记录保留在文件中作为历史（默认 list 不返回），重复调用幂等。决策项：{id, reason} 或 id 字符串。
// 读取/校验/写入失败 → {ok:false, revoked:0, code, message} 且原文件保持不变。
export function revokeNotifications(owner, decisions = [], { nowMs = Date.now(), env = process.env } = {}) {
  const reasonById = new Map();
  for (const decision of Array.isArray(decisions) ? decisions : []) {
    const id = typeof decision === 'string' ? decision : (decision && decision.id);
    if (!isNonEmptyString(id)) continue;
    const rawReason = typeof decision === 'object' && decision ? decision.reason : '';
    reasonById.set(String(id), typeof rawReason === 'string' && rawReason.trim() ? rawReason.trim().slice(0, 60) : 'source_invalid');
  }
  if (!reasonById.size) return { ok: true, revoked: 0 };
  const file = workNotificationsPath(env);
  try {
    let revoked = 0;
    const stamp = new Date(Number(nowMs) || Date.now()).toISOString();
    withFileLock(file, () => {
      const s = readStore(file);
      for (const it of s.items) {
        if (it.owner !== String(owner) || it.revokedAt) continue;
        const reason = reasonById.get(String(it.id));
        if (!reason) continue;
        it.revokedAt = stamp;
        it.revokedReason = reason;
        revoked += 1;
      }
      if (revoked) persistOrThrow(file, s);
    });
    return { ok: true, revoked };
  } catch (error) { return { ok: false, revoked: 0, ...failureOf(error) }; }
}

// 二总融合 M4：给一条有效通知挂主控的一句话（voice：{decision, say, why, at, ms}）。只写 voice 字段，不动去重键/已读/作废。
// 已作废、不存在或已挂过 → changed=0（一条通知只问一次主控，不重试）。读取/校验/写入失败 → {ok:false}，原文件不变。
export function annotateNotificationVoice(owner, id, voice, { env = process.env } = {}) {
  if (!isNonEmptyString(owner) || !isNonEmptyString(id) || !isPlainObject(voice)) return { ok: false, changed: 0, code: WORK_NOTIFICATIONS_ERROR_CODES.CORRUPT, message: 'voice 参数不合法' };
  const clean = {
    decision: String(voice.decision || '').slice(0, 12),
    say: typeof voice.say === 'string' ? voice.say.slice(0, 80) : '',
    why: typeof voice.why === 'string' ? voice.why.slice(0, 80) : '',
    ...(typeof voice.reason === 'string' ? { reason: voice.reason.slice(0, 40) } : {}),
    at: isNotificationDateString(voice.at) ? voice.at : new Date().toISOString(),
    ms: Number.isFinite(Number(voice.ms)) ? Math.max(0, Math.round(Number(voice.ms))) : 0,
  };
  const file = workNotificationsPath(env);
  try {
    let changed = 0;
    withFileLock(file, () => {
      const s = readStore(file);
      const it = s.items.find((x) => x.owner === String(owner) && String(x.id) === String(id));
      if (!it || it.revokedAt || it.voice) return;
      it.voice = clean; changed = 1;
      persistOrThrow(file, s);
    });
    return { ok: true, changed };
  } catch (error) { return { ok: false, changed: 0, ...failureOf(error) }; }
}

// 当前仍有有效通知的 owner 列表（unreadOnly:true 时只算未读，投递 tick 用于清理残留未读候选）；
// 损坏/读失败时抛错（由调用方如实处理）。
export function notificationOwners(env = process.env, { unreadOnly = false } = {}) {
  const s = readStore(workNotificationsPath(env));
  return [...new Set(s.items.filter((it) => !it.revokedAt && (!unreadOnly || !it.seenAt)).map((it) => it.owner))];
}

// health 观测用：全量计数（不挑 owner）。保持「不抛错」的观测口径：读不到 → total/failCount=0，
// 但用 ok:false + code 标明是存储异常而非真实空；正常（含文件不存在）→ ok:true。
// total 仍是落盘记录总数（含作废历史，保持既有观测口径）；另给 active/revoked 细分。
export function notificationStats(env = process.env) {
  try {
    const s = readStore(workNotificationsPath(env));
    const revoked = s.items.filter((it) => Boolean(it.revokedAt)).length;
    return { ok: true, total: s.items.length, failCount: s.items.filter((it) => it.failed === true).length, revoked, active: s.items.length - revoked };
  } catch (error) {
    return { ok: false, total: 0, failCount: 0, ...failureOf(error, WORK_NOTIFICATIONS_ERROR_CODES.READ_FAILED) };
  }
}

// ── 通知记录级 schema（task-119）──────────────────────────────────────────────
// 必填五字段（去重键 keyOf / 排序 / 14 天清理 / 推送与回执都依赖，store 写入器始终产出）：
//   id、owner、kind、refId：非空字符串；fireAt：可解析的时间字符串（ISO 日期时间会校验真实日历日）。
// 可选字段（旧数据/其他域手工写入可能缺省，读取保持兼容；出现时类型必须正确）：
//   title/text/sourceKind/sourceBasis/source/origin：字符串；
//   meta/sourceObject：普通对象（sourceObject.type 字符串、sourceObject.id 非空字符串）；
//   createdAt：时间字符串；seenAt：null 或时间字符串；failed：布尔。
//   revokedAt：null 或时间字符串；revokedReason：作废原因（字符串；仅历史记录出现，默认读取不返回）。
// 未知的额外字段忽略（允许后续 additive 扩展）。
export const WORK_NOTIFICATION_REQUIRED_FIELDS = Object.freeze(['id', 'owner', 'kind', 'refId', 'fireAt']);
export const WORK_NOTIFICATION_OPTIONAL_FIELDS = Object.freeze([
  'title', 'text', 'meta', 'createdAt', 'seenAt', 'sourceKind', 'sourceBasis', 'sourceObject', 'source', 'origin', 'failed',
  'revokedAt', 'revokedReason',
]);
const ISO_DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/;
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

// 唯一时间解析口径（task-122）：schema 校验、14 天清理、owner/全局保留排序、list 的 since 过滤与排序全部调用本函数。
// 策略：拒绝首尾空白（不 trim 后放行）——Node 对带空格的 ISO 串 Date.parse(raw) 为 NaN；若校验 trim 而清理不 trim 就会口径分叉。
// ISO 形态额外校验真实日历日；非 ISO 旧时间串（无首尾空白）交给 Date.parse 兼容判断。返回毫秒数，非法返回 null。
function parseNotificationTime(value) {
  if (typeof value !== 'string' || !value || value !== value.trim()) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  const m = ISO_DATE_TIME_RE.exec(value);
  if (!m) return ms;
  const year = Number(m[1]); const month = Number(m[2]); const day = Number(m[3]);
  const hour = Number(m[4]); const minute = Number(m[5]); const second = Number(m[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day >= 1 && day <= daysInMonth ? ms : null;
}
const isNotificationDateString = (value) => parseNotificationTime(value) !== null;

// 清理/排序/过滤用：所有已进入 store 流程的记录都必须能被同一解析器解析；否则抛 corrupt（不删、不写）。
function notificationFireMs(record) {
  const ms = parseNotificationTime(record && record.fireAt);
  if (ms === null) throw storeError(WORK_NOTIFICATIONS_ERROR_CODES.CORRUPT, '通知记录 fireAt 无法解析，未写入并保留原文件');
  return ms;
}

// 返回 null 表示记录合法；否则返回安全的问题描述（只写字段名与规则，不回显字段值）。
function notificationRecordProblem(record) {
  if (!isPlainObject(record)) return '记录不是对象';
  if (!isNonEmptyString(record.id)) return 'id 缺失或不是非空字符串';
  if (!isNonEmptyString(record.owner)) return 'owner 缺失或不是非空字符串';
  if (!isNonEmptyString(record.kind)) return 'kind 缺失或不是非空字符串';
  if (!isNonEmptyString(record.refId)) return 'refId 缺失或不是非空字符串';
  if (!isNotificationDateString(record.fireAt)) return 'fireAt 缺失或不是有效时间字符串';
  for (const key of ['title', 'text', 'sourceKind', 'sourceBasis', 'source', 'origin']) {
    if (Object.hasOwn(record, key) && typeof record[key] !== 'string') return key + ' 必须是字符串';
  }
  if (Object.hasOwn(record, 'meta') && !isPlainObject(record.meta)) return 'meta 必须是对象';
  if (Object.hasOwn(record, 'createdAt') && !isNotificationDateString(record.createdAt)) return 'createdAt 必须是有效时间字符串';
  if (Object.hasOwn(record, 'seenAt') && record.seenAt !== null && !isNotificationDateString(record.seenAt)) return 'seenAt 必须是 null 或有效时间字符串';
  if (Object.hasOwn(record, 'failed') && typeof record.failed !== 'boolean') return 'failed 必须是布尔值';
  if (Object.hasOwn(record, 'revokedAt') && record.revokedAt !== null && !isNotificationDateString(record.revokedAt)) return 'revokedAt 必须是 null 或有效时间字符串';
  if (Object.hasOwn(record, 'revokedReason') && typeof record.revokedReason !== 'string') return 'revokedReason 必须是字符串';
  if (Object.hasOwn(record, 'voice') && !isPlainObject(record.voice)) return 'voice 必须是对象';
  if (Object.hasOwn(record, 'sourceObject')) {
    const so = record.sourceObject;
    if (!isPlainObject(so)) return 'sourceObject 必须是对象';
    if (typeof so.type !== 'string') return 'sourceObject.type 必须是字符串';
    if (!isNonEmptyString(so.id)) return 'sourceObject.id 必须是非空字符串';
  }
  return null;
}

// 待写入条目：必填五字段按「存储后类型」严格校验；可选字段由写入器归一化/截断后，再用 notificationRecordProblem 复核。
function incomingNotificationProblem(e) {
  if (!isPlainObject(e)) return '条目不是对象';
  if (!isNonEmptyString(e.owner)) return 'owner 缺失或不是非空字符串';
  if (!isNonEmptyString(e.kind)) return 'kind 缺失或不是非空字符串';
  if (!isNonEmptyString(e.refId)) return 'refId 缺失或不是非空字符串';
  if (!isNotificationDateString(e.fireAt)) return 'fireAt 缺失或不是有效时间字符串';
  return null;
}
