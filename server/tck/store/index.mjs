// TCK 卡片包存储（任务卡⑧）【L3 存储层 · 五层归层 2026-12-06】：
//   - 内容寻址：zip 按 hash（=SHA-384(widget.mjs)，buildTckb 产出，64 位 base64url）落盘
//     <dir>/bundles/<hash>.tckb，同内容同 hash 去重（zip 字节只存一份）；
//   - 归属：index.json 记每笔生成的 hash/ownerId/cardId/title/createdAt/dayKey（本地日）；
//   - 每日次数上限 TCK_DAILY_LIMIT：同一 owner 同一本地日的新生成数达到上限 → {ok:false, status:429}；
//     同 owner 同 hash 重复保存 = 去重命中（created:false，不重复计次）；
//   - 越权读 403（hash 存在但归属他人）、不存在 404。
//   - 往期读口 batches({ownerId, limit, cursor})：按 (dayKey, slot) 分组成期、最近 N 批 + keyset 游标（cc 往期简报，2026-12-10）。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../../tomorrow/fileLock.js';
import { persistStateAtomic } from '../../../lib/atomicJson.js';

export const TCK_STORE_VERSION = 1;
export const HASH_PATTERN = /^[A-Za-z0-9_-]{64}$/;
export const MAX_ZIP_BYTES = 5 * 1024 * 1024;
export const FEEDBACK_ACTIONS = Object.freeze(['dismiss', 'done', 'useful', 'restore', 'opened']);
const HIDDEN_FEEDBACK = new Set(['dismiss', 'done']); // 不想看 / 已处理：今天页不再显示，选题回避
export const MAX_RUNS_PER_OWNER = 30;
export const MAX_PINS_PER_OWNER = 3;
export const PAUSE_AFTER_IDLE_DAYS = 3;
export const RETENTION_DAYS = 30; // 卡片记录保留期：超期记录与不再被引用的包文件在保存时顺手清理（常驻主题、运行留痕另有口径）
export const DEFAULT_BATCH_LIMIT = 7;  // 往期简报默认取最近 7 批（一周的量）
export const MAX_BATCH_LIMIT = 50;     // 一次最多 50 批（超过按 50，响应里的 limit 是实际生效值）
export const BATCH_SLOTS = Object.freeze(['morning', 'evening']);
const SLOT_RANK = Object.freeze({ evening: 2, morning: 1 });

// 往期简报游标（不透明）：只放 (dayKey, slot, at) 三个键，按批时间做 keyset 分页；
// 不用序号/偏移——新批次插进来也不会重复或漏读（用户只往下翻）。
export function encodeBatchCursor({ dayKey, slot = null, at } = {}) {
  return Buffer.from(JSON.stringify({ d: dayKey, s: slot, t: at }), 'utf8').toString('base64url');
}
export function decodeBatchCursor(cursor) {
  if (typeof cursor !== 'string' || !cursor || cursor.length > 400) return null;
  let raw;
  try { raw = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch { return null; }
  if (!raw || typeof raw.d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.d)) return null;
  if (!(raw.s === null || BATCH_SLOTS.includes(raw.s))) return null;
  const t = Date.parse(raw.t);
  if (!Number.isFinite(t)) return null;
  return { dayKey: raw.d, slot: raw.s, at: new Date(t).toISOString() };
}
const slotOfRecord = (r) => (BATCH_SLOTS.includes(r?.meta?.slot) ? r.meta.slot : null);
const slotRank = (slot) => SLOT_RANK[slot] ?? 0;

export function defaultTckDir(env = process.env) {
  return path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'tck');
}

export function dayKeyOf(nowMs) {
  const date = new Date(nowMs);
  const pad = (n) => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

function validateHash(hash) {
  if (typeof hash !== 'string' || !HASH_PATTERN.test(hash)) throw new TypeError('invalid tck hash');
}
function validateOwner(ownerId) {
  if (typeof ownerId !== 'string' || !ownerId.trim() || ownerId.length > 200) throw new TypeError('invalid owner');
}

export function createTckBundleStore({ dir = defaultTckDir(), now = Date.now, dailyLimit = null, dayKey = dayKeyOf } = {}) {
  const cap = Number.isSafeInteger(dailyLimit) && dailyLimit >= 1 ? dailyLimit : null;
  const nowMs = () => (typeof now === 'function' ? now() : now);
  const indexFile = () => path.join(dir, 'index.json');
  const bundleFile = (hash) => path.join(dir, 'bundles', hash + '.tckb');

  function readIndex() {
    let state;
    try {
      state = JSON.parse(fs.readFileSync(indexFile(), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return { version: TCK_STORE_VERSION, records: [] };
      throw error;
    }
    if (!state || state.version !== TCK_STORE_VERSION || !Array.isArray(state.records)) {
      throw new Error('invalid tck store');
    }
    return state;
  }

  function quotaOf(state, ownerId, key) {
    return { used: state.records.filter((r) => r.ownerId === ownerId && r.dayKey === key).length, limit: cap, dayKey: key };
  }

  return {
    // 保存卡片包：返回 {ok:true, created, record, quota} 或 {ok:false, status, code, quota?}。参数非法直接抛 TypeError。
    save({ hash, zip, ownerId, cardId = null, title = null, batchId = null, meta = null } = {}) {
      validateHash(hash);
      validateOwner(ownerId);
      if (!Buffer.isBuffer(zip) || zip.length === 0 || zip.length > MAX_ZIP_BYTES) throw new TypeError('invalid tck zip');
      if (cardId !== null && (typeof cardId !== 'string' || !cardId.trim() || cardId.length > 200)) throw new TypeError('invalid cardId');
      if (title !== null && (typeof title !== 'string' || title.length > 200)) throw new TypeError('invalid title');
      if (batchId !== null && (typeof batchId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(batchId))) throw new TypeError('invalid batchId');
      try {
        return withFileLock(indexFile(), () => {
          const state = readIndex();
          const at = nowMs();
          const key = dayKey(at);
          const quota = quotaOf(state, ownerId, key);
          const existing = state.records.find((r) => r.hash === hash && r.ownerId === ownerId);
          if (existing) {
            // 同内容再次生成：归入最新一批（今天页只展示最新一批），不重复计次。
            // PF-07（呈现→反馈审计 2026-12-08）：新一批是这次新呈现，旧批的 dismiss/done/opened/seenAt
            // 不能继承——否则今天页 list() 按旧 feedback 过滤 → 更新了却没卡；同一批内重试不改反馈。
            if (batchId && existing.batchId !== batchId) {
              existing.batchId = batchId; existing.createdAt = new Date(at).toISOString(); existing.dayKey = key;
              if (meta) existing.meta = meta;
              delete existing.feedback; delete existing.opened; delete existing.seenAt;
              const p = persistStateAtomic(indexFile(), state);
              if (!p.ok) return { ok: false, status: 503, code: 'tck.store_error', message: '卡片包索引写入失败' };
            }
            return { ok: true, created: false, record: existing, quota };
          }
          if (cap !== null && quota.used >= cap) {
            return { ok: false, status: 429, code: 'tck.daily_limit', message: '今日卡片生成次数已达上限', quota };
          }
          const record = {
            hash, ownerId, cardId, title,
            createdAt: new Date(at).toISOString(),
            dayKey: key,
            ...(batchId ? { batchId } : {}),
            ...(meta ? { meta } : {}),
          };
          try {
            const file = bundleFile(hash);
            if (!fs.existsSync(file)) {
              fs.mkdirSync(path.dirname(file), { recursive: true });
              fs.writeFileSync(file, zip);
            }
          } catch {
            return { ok: false, status: 503, code: 'tck.store_error', message: '卡片包写入失败' };
          }
          state.records.push(record);
          // 保留期清理（全体，cc 2026-12-06：此前只清本人，不再回来的人卡片永不过期）：
          // 超过 RETENTION_DAYS 的记录出索引；其包文件若已无人引用则删除
          const cutoff = at - RETENTION_DAYS * 86400e3;
          const expired = state.records.filter((r) => Date.parse(r.createdAt) < cutoff);
          if (expired.length) state.records = state.records.filter((r) => !expired.includes(r));
          const persisted = persistStateAtomic(indexFile(), state);
          if (!persisted.ok) return { ok: false, status: 503, code: 'tck.store_error', message: '卡片包索引写入失败' };
          if (expired.length) {
            const live = new Set(state.records.map((r) => r.hash));
            for (const h of new Set(expired.map((r) => r.hash))) if (!live.has(h)) { try { fs.rmSync(bundleFile(h), { force: true }); } catch {} }
          }
          return { ok: true, created: true, record, quota: { ...quota, used: quota.used + 1 } };
        }, { waitMs: 2000 }); // 已付费生成的入库不因短暂锁竞争失败
      } catch (error) {
        return { ok: false, status: 503, code: error.code === 'EEXIST' ? 'tck.busy' : 'tck.store_error', message: '卡片包存储暂不可用' };
      }
    },

    // 读取卡片包：本人 → {ok:true, record, zip:Buffer}；他人（hash 存在）→ 403；不存在 → 404。
    get({ hash, ownerId } = {}) {
      validateHash(hash);
      validateOwner(ownerId);
      let state;
      try {
        state = readIndex();
      } catch {
        return { ok: false, status: 503, code: 'tck.store_error', message: '卡片包索引不可读' };
      }
      const own = state.records.find((r) => r.hash === hash && r.ownerId === ownerId);
      if (!own) {
        const foreign = state.records.some((r) => r.hash === hash);
        return foreign
          ? { ok: false, status: 403, code: 'tck.forbidden', message: '无权读取该卡片包' }
          : { ok: false, status: 404, code: 'tck.not_found', message: '卡片包不存在' };
      }
      try {
        return { ok: true, record: own, zip: fs.readFileSync(bundleFile(hash)) };
      } catch {
        return { ok: false, status: 404, code: 'tck.bundle_missing', message: '卡片包文件缺失' };
      }
    },

    // 某 owner 某本地日的生成清单（今天页 TCK 区），倒序。
    list({ ownerId, day } = {}) {
      validateOwner(ownerId);
      let state;
      try {
        state = readIndex();
      } catch {
        return { ok: false, status: 503, code: 'tck.store_error', message: '卡片包索引不可读' };
      }
      const key = typeof day === 'string' && day ? day : dayKey(nowMs());
      const today = state.records
        .filter((r) => r.ownerId === ownerId && r.dayKey === key)
        .reverse() // 同一时刻写入的按写入顺序新→旧（稳定排序保留该顺序）
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      let rows = today.filter((r) => !HIDDEN_FEEDBACK.has(r.feedback?.action));
      // 有批次（AI 一次生成多张）时只展示最新一批；无批次的旧记录保持原口径（全部倒序）。
      const latest = today.find((r) => r.batchId);
      if (latest) rows = rows.filter((r) => r.batchId === latest.batchId);
      const items = rows.map(({ hash, cardId, title, createdAt, meta }) => ({ hash, cardId, title, createdAt, ...(meta ? { meta } : {}) }));
      // 今天已隐藏的卡（不想看/已处理）：可在今天页"已隐藏 N 张"里找回（feedback action:'restore'）
      const hidden = today.filter((r) => HIDDEN_FEEDBACK.has(r.feedback?.action))
        .map((r) => ({ hash: r.hash, title: r.title, action: r.feedback.action, at: r.feedback.at }));
      return { ok: true, dayKey: key, items, hidden, updatedAt: latest?.createdAt ?? rows[0]?.createdAt ?? null, slot: latest?.meta?.slot ?? null };
    },

    // 往期简报批次（cc 2026-12-10 C2「往期简报」读口）：最近 N 批，按 (dayKey, slot) 分组成期。
    // 口径：
    //   - 一期 = 同一 (dayKey, slot) 的某一批；同组里有多批（手动刷新/预生成后又页面生成）只取该组**最新一批**，
    //     与今天页 list() 只展示最新一批同口径；无 batchId 的旧记录（批次字段之前）按同组归为一期（batchId:null）。
    //   - 排序：批时间（该期最新一张的 createdAt）倒序；相同时刻按 dayKey 倒序，再 slot 晚→早（evening > morning > null）。
    //   - cards 按生成顺序（createdAt 升序，同毫秒按写入顺序）；hidden=true 表示该卡当时被标「不想看/已处理」
    //     （往期仍保留这条历史，页面可灰显或过滤）。
    //   - current=true 表示这一期就是今天页现在展示的那批（dayKey = 今天且是今天最新一批）：页面往下翻时跳过它即不重复。
    //   - 分页：limit 1..MAX_BATCH_LIMIT（>上限按上限），cursor 用上一页 nextCursor（keyset，新批次插入不重不漏）。
    //   - 返回 {ok:true, items, total, limit, hasMore, nextCursor}；无数据 = items:[]（不是错误）。
    batches({ ownerId, limit = DEFAULT_BATCH_LIMIT, cursor = null } = {}) {
      validateOwner(ownerId);
      const n = Number(limit);
      if (!Number.isSafeInteger(n) || n < 1) return { ok: false, status: 400, code: 'tck.invalid_limit', message: 'limit 需为 1..' + MAX_BATCH_LIMIT + ' 的整数' };
      const take = Math.min(n, MAX_BATCH_LIMIT);
      let after = null;
      if (cursor !== null && cursor !== undefined && cursor !== '') {
        after = decodeBatchCursor(cursor);
        if (!after) return { ok: false, status: 400, code: 'tck.invalid_cursor', message: 'cursor 不合法' };
      }
      let state;
      try { state = readIndex(); } catch { return { ok: false, status: 503, code: 'tck.store_error', message: '卡片包索引不可读' }; }
      const mine = [];
      state.records.forEach((r, i) => { if (r && r.ownerId === ownerId && typeof r.dayKey === 'string' && r.dayKey) mine.push({ r, i }); });
      const atOf = ({ r }) => { const t = Date.parse(r.createdAt); return Number.isFinite(t) ? t : 0; };
      // 今天页现在展示的那批：今天最新一条的 batchId（与 list() 取 today.find(r => r.batchId) 同口径）
      const todayKey = dayKey(nowMs());
      let latestToday = null;
      for (const e of mine) if (e.r.dayKey === todayKey && (!latestToday || atOf(e) > atOf(latestToday) || (atOf(e) === atOf(latestToday) && e.i > latestToday.i))) latestToday = e;
      const currentBatchId = typeof latestToday?.r.batchId === 'string' ? latestToday.r.batchId : null;
      // 1) 归组：(dayKey, slot)
      const groups = new Map();
      for (const e of mine) {
        const key = e.r.dayKey + '\u0000' + (slotOfRecord(e.r) || '');
        const g = groups.get(key);
        if (g) g.push(e); else groups.set(key, [e]);
      }
      // 2) 每组建一期：取该组最新一条所属批次的全部卡
      const rows = [];
      for (const entries of groups.values()) {
        let latest = entries[0];
        for (const e of entries) if (atOf(e) > atOf(latest) || (atOf(e) === atOf(latest) && e.i > latest.i)) latest = e;
        const batchId = typeof latest.r.batchId === 'string' ? latest.r.batchId : null;
        const cards = entries
          .filter((e) => (typeof e.r.batchId === 'string' ? e.r.batchId : null) === batchId)
          .sort((a, b) => (atOf(a) - atOf(b)) || (a.i - b.i))
          .map(({ r }) => ({ hash: r.hash, cardId: r.cardId ?? null, title: r.title ?? null, why: r.meta?.why ?? null,
            kind: r.meta?.kind ?? null, createdAt: r.createdAt, hidden: HIDDEN_FEEDBACK.has(r.feedback?.action) }));
        const slot = slotOfRecord(latest.r);
        rows.push({ dayKey: latest.r.dayKey, slot, batchId, at: latest.r.createdAt, atMs: atOf(latest),
          current: latest.r.dayKey === todayKey && (currentBatchId === null || batchId === currentBatchId),
          count: cards.length, cards });
      }
      // 3) 倒序 + keyset 游标取下一页
      rows.sort((a, b) => (b.atMs - a.atMs) || (a.dayKey < b.dayKey ? 1 : a.dayKey > b.dayKey ? -1 : 0) || (slotRank(b.slot) - slotRank(a.slot)));
      const total = rows.length;
      const afterMs = after ? Date.parse(after.at) : 0;
      const afterRank = after ? slotRank(after.slot) : 0;
      const rest = after
        ? rows.filter((b) => b.atMs < afterMs || (b.atMs === afterMs && (b.dayKey < after.dayKey || (b.dayKey === after.dayKey && slotRank(b.slot) < afterRank))))
        : rows;
      const page = rest.slice(0, take);
      const hasMore = rest.length > page.length;
      const last = page[page.length - 1];
      return {
        ok: true,
        items: page.map(({ atMs, ...row }) => row),
        total, limit: take, hasMore,
        nextCursor: hasMore && last ? encodeBatchCursor({ dayKey: last.dayKey, slot: last.slot, at: last.at }) : null,
      };
    },

    // 卡片连续（12-10，对齐 Today「大雪半月 第 3 天 → 第 4 天」）：近 N 天里每个主题出现在哪些天、最近一张的标题。
    // 只算真的出过卡、没被点「不想看/已处理」的；主题由选题层给（同一件事沿用同一个主题名）。
    themeTrail({ ownerId, days = 14 } = {}) {
      validateOwner(ownerId);
      let state;
      try { state = readIndex(); } catch { return { ok: false, status: 503, code: 'tck.store_error' }; }
      const from = dayKey(nowMs() - (days - 1) * 86400e3);
      const out = new Map();
      for (const r of state.records) {
        if (r.ownerId !== ownerId || !r.meta?.theme || r.dayKey < from || HIDDEN_FEEDBACK.has(r.feedback?.action)) continue;
        const k = String(r.meta.theme);
        const t = out.get(k) || { theme: k, days: new Set(), facts: new Set(), lastDay: '', lastTitle: '', lastAt: 0 };
        t.days.add(r.dayKey);
        for (const id of (Array.isArray(r.meta?.factIds) ? r.meta.factIds : [])) if (!/^(?:season|series)/.test(String(id))) t.facts.add(String(id));
        const at = Date.parse(r.createdAt);
        if (at > t.lastAt) { t.lastAt = at; t.lastDay = r.dayKey; t.lastTitle = r.title || ''; }
        out.set(k, t);
      }
      return { ok: true, items: [...out.values()].map((t) => ({ theme: t.theme, days: [...t.days].sort(), factIds: [...t.facts].slice(0, 30), lastDay: t.lastDay, lastTitle: t.lastTitle })) };
    },

    // 卡片反馈（管理刀 → 回喂判断刀）：本人才可反馈；dismiss/done 后今天页隐藏、后续选题回避该事。
    feedback({ hash, ownerId, action } = {}) {
      validateHash(hash);
      validateOwner(ownerId);
      if (!FEEDBACK_ACTIONS.includes(action)) return { ok: false, status: 400, code: 'tck.invalid_feedback', message: '反馈类型不合法' };
      try {
        return withFileLock(indexFile(), () => {
          const state = readIndex();
          const own = state.records.filter((r) => r.hash === hash && r.ownerId === ownerId);
          if (!own.length) {
            return state.records.some((r) => r.hash === hash)
              ? { ok: false, status: 403, code: 'tck.forbidden', message: '无权反馈该卡片' }
              : { ok: false, status: 404, code: 'tck.not_found', message: '卡片不存在' };
          }
          const at = new Date(nowMs()).toISOString();
          // 回给路由：这张卡是关于哪件任务的（卡片「已处理」要同步把任务标完成，找回时撤销）——cc 2026-12-06
          const taskIds = [...new Set(own.map((r) => r.meta?.taskId).filter((x) => typeof x === 'string' && x))];
          const before = own.find((r) => r.feedback?.action)?.feedback?.action || null;
          for (const r of own) {
            if (action === 'restore') {
              // 找回：只撤销不想看/已处理（不动"有用"）；若当天已有更新的一批，并入最新一批（今天页只展示最新一批，无批次旧记录同样并入）
              if (!HIDDEN_FEEDBACK.has(r.feedback?.action)) continue;
              delete r.feedback;
              const latest = state.records.filter((x) => x.ownerId === ownerId && x.dayKey === r.dayKey && x.batchId)
                .reduce((m, x) => (!m || Date.parse(x.createdAt) > Date.parse(m.createdAt) ? x : m), null);
              if (latest && latest.batchId !== r.batchId) r.batchId = latest.batchId;
            }
            else if (action === 'opened') r.opened = { at }; // 点了卡片按钮去聊天：隐式正反馈，不覆盖显式反馈
            else r.feedback = { action, at };
          }
          const persisted = persistStateAtomic(indexFile(), state);
          if (!persisted.ok) return { ok: false, status: 503, code: 'tck.store_error', message: '反馈写入失败' };
          return { ok: true, action, at, taskIds, before };
        }, { waitMs: 2000 });
      } catch {
        return { ok: false, status: 503, code: 'tck.store_error', message: '卡片存储暂不可用' };
      }
    },

    // 曝光上报（呈现刀 → 管理刀）：卡片进入视野时记首次 seenAt；只记本人记录，未知 hash 忽略。
    markSeen({ ownerId, hashes } = {}) {
      validateOwner(ownerId);
      const list = [...new Set((Array.isArray(hashes) ? hashes : []).filter((h) => typeof h === 'string' && HASH_PATTERN.test(h)))].slice(0, 20);
      if (!list.length) return { ok: true, marked: 0 };
      try {
        return withFileLock(indexFile(), () => {
          const state = readIndex();
          const at = new Date(nowMs()).toISOString();
          let marked = 0;
          for (const r of state.records) if (r.ownerId === ownerId && list.includes(r.hash) && !r.seenAt) { r.seenAt = at; marked++; }
          if (!marked) return { ok: true, marked };
          const persisted = persistStateAtomic(indexFile(), state);
          return persisted.ok ? { ok: true, marked } : { ok: false, status: 503, code: 'tck.store_error' };
        }, { waitMs: 2000 });
      } catch {
        return { ok: false, status: 503, code: 'tck.store_error' };
      }
    },

    // 简报暂停判断（对齐 Today pausedBrief）：最近 PAUSE_AFTER_IDLE_DAYS 个"今天以前有卡的日子"全部无曝光/无点击/无反馈 → paused。
    // 只对已有曝光记录的人生效（前端还没上报曝光时，任何人都不会被误判暂停）。
    engagement({ ownerId } = {}) {
      validateOwner(ownerId);
      let state;
      try { state = readIndex(); } catch { return { ok: false, status: 503, code: 'tck.store_error' }; }
      const mine = state.records.filter((r) => r.ownerId === ownerId);
      const tracked = mine.some((r) => r.seenAt);
      const key = dayKey(nowMs());
      const days = [...new Set(mine.filter((r) => r.dayKey < key).map((r) => r.dayKey))].sort().reverse().slice(0, PAUSE_AFTER_IDLE_DAYS);
      const touched = (d) => mine.some((r) => r.dayKey === d && (r.seenAt || r.opened || r.feedback));
      const idleDays = days.filter((d) => !touched(d)).length;
      return { ok: true, tracked, idleDays, paused: tracked && days.length >= PAUSE_AFTER_IDLE_DAYS && idleDays >= PAUSE_AFTER_IDLE_DAYS };
    },

    // 常驻主题（对齐 Today pinned-feed）：用户把某张卡设为"每天给我看这个"，之后每天选题优先保留该主题。
    pin({ ownerId, hash } = {}) {
      validateHash(hash);
      validateOwner(ownerId);
      try {
        return withFileLock(indexFile(), () => {
          const state = readIndex();
          const rec = [...state.records].reverse().find((r) => r.hash === hash && r.ownerId === ownerId);
          if (!rec) return state.records.some((r) => r.hash === hash)
            ? { ok: false, status: 403, code: 'tck.forbidden', message: '无权操作该卡片' }
            : { ok: false, status: 404, code: 'tck.not_found', message: '卡片不存在' };
          const pins = Array.isArray(state.pins) ? state.pins : [];
          const mine = pins.filter((p) => p.ownerId === ownerId);
          const title = String(rec.meta?.theme || rec.title || '').slice(0, 40); // 优先存选题给的主题名（不带时间/状态词）
          if (mine.some((p) => p.title === title)) return { ok: true, pins: mine };
          if (mine.length >= MAX_PINS_PER_OWNER) return { ok: false, status: 409, code: 'tck.pin_limit', message: '最多常驻 ' + MAX_PINS_PER_OWNER + ' 个主题' };
          const pin = { id: hash.slice(0, 12), ownerId, title, why: String(rec.meta?.why || '').slice(0, 120),
            factIds: Array.isArray(rec.meta?.factIds) ? rec.meta.factIds.slice(0, 10) : [], at: new Date(nowMs()).toISOString() };
          state.pins = [...pins, pin];
          const persisted = persistStateAtomic(indexFile(), state);
          return persisted.ok ? { ok: true, pins: [...mine, pin] } : { ok: false, status: 503, code: 'tck.store_error' };
        }, { waitMs: 2000 });
      } catch {
        return { ok: false, status: 503, code: 'tck.store_error' };
      }
    },

    unpin({ ownerId, id } = {}) {
      validateOwner(ownerId);
      try {
        return withFileLock(indexFile(), () => {
          const state = readIndex();
          const before = (state.pins || []).length;
          state.pins = (state.pins || []).filter((p) => !(p.ownerId === ownerId && p.id === id));
          if (state.pins.length === before) return { ok: false, status: 404, code: 'tck.not_found', message: '常驻主题不存在' };
          const persisted = persistStateAtomic(indexFile(), state);
          return persisted.ok ? { ok: true, pins: state.pins.filter((p) => p.ownerId === ownerId) } : { ok: false, status: 503, code: 'tck.store_error' };
        }, { waitMs: 2000 });
      } catch {
        return { ok: false, status: 503, code: 'tck.store_error' };
      }
    },

    pins({ ownerId } = {}) {
      validateOwner(ownerId);
      let state;
      try { state = readIndex(); } catch { return { ok: false, status: 503, code: 'tck.store_error' }; }
      return { ok: true, items: (state.pins || []).filter((p) => p.ownerId === ownerId) };
    },

    // 近 N 个本地日展示过的卡（给判断层"已提醒过"与提醒疲劳用）：不含已隐藏（另走反馈回避）。
    // 已上报过曝光的人只算真正被看到的卡；还没有曝光上报时，只算页面触发生成的卡（定时预生成的卡没人打开过不算"提醒过"）。
    recentShown({ ownerId, days = 3 } = {}) {
      validateOwner(ownerId);
      let state;
      try { state = readIndex(); } catch { return { ok: false, status: 503, code: 'tck.store_error' }; }
      const from = dayKey(nowMs() - (days - 1) * 86400e3);
      const mine = state.records.filter((r) => r.ownerId === ownerId);
      const tracked = mine.some((r) => r.seenAt);
      const items = mine
        .filter((r) => r.dayKey >= from && !HIDDEN_FEEDBACK.has(r.feedback?.action) && (tracked ? r.seenAt : r.meta?.trigger !== 'pregen'))
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .map((r) => ({ title: r.title, dayKey: r.dayKey, slot: r.meta?.slot ?? null, factIds: Array.isArray(r.meta?.factIds) ? r.meta.factIds : [],
          positive: !!(r.opened || r.feedback?.action === 'useful'), ...(r.meta?.pinned ? { pinned: true } : {}), ...(r.meta?.theme ? { theme: r.meta.theme } : {}) }));
      return { ok: true, items };
    },

    // 近 N 天的反馈（给判断层回避用）：[{title, action, factIds, at}]
    recentFeedback({ ownerId, days = 14 } = {}) {
      validateOwner(ownerId);
      let state;
      try { state = readIndex(); } catch { return { ok: false, status: 503, code: 'tck.store_error' }; }
      const cutoff = nowMs() - days * 86400e3;
      const items = state.records
        .filter((r) => r.ownerId === ownerId && r.feedback && Date.parse(r.feedback.at) >= cutoff)
        .map((r) => ({ title: r.title, action: r.feedback.action, factIds: Array.isArray(r.meta?.factIds) ? r.meta.factIds : [], at: r.feedback.at }));
      return { ok: true, items };
    },

    // 统一打扰预算用（12-10）：近 N 天他看到过几张卡、划掉几张（看到 = seenAt 或有任何反馈）
    seenStats({ ownerId, days = 14 } = {}) {
      validateOwner(ownerId);
      let state;
      try { state = readIndex(); } catch { return { ok: false, status: 503, code: 'tck.store_error' }; }
      const cutoff = nowMs() - days * 86400e3;
      let shown = 0, dismissed = 0;
      for (const r of state.records) {
        if (r.ownerId !== ownerId || Date.parse(r.createdAt) < cutoff || !r.batchId) continue;
        if (!r.seenAt && !r.feedback) continue;
        shown += 1; if (r.feedback?.action === 'dismiss') dismissed += 1;
      }
      return { ok: true, shown, dismissed };
    },

    // 口味画像（12-10 反馈学习层第一步）：近 N 天他对哪类卡（kind：没办完/答应过/重复/有变化/在琢磨）、哪种版式（shape）
    // 反应好 / 不看。正向 = 点开、有用、办完；负向 = 不想看；看到了却什么都没做 = 弱负向。每组至少 3 张才算数（样本少不下结论）。
    tasteProfile({ ownerId, days = 30, minShown = 3 } = {}) {
      validateOwner(ownerId);
      let state;
      try { state = readIndex(); } catch { return { ok: false, status: 503, code: 'tck.store_error' }; }
      const cutoff = nowMs() - days * 86400e3;
      const groups = { kind: new Map(), shape: new Map() };
      for (const r of state.records) {
        if (r.ownerId !== ownerId || Date.parse(r.createdAt) < cutoff || !r.batchId) continue;
        const a = r.feedback?.action;
        const pos = a === 'useful' || a === 'opened' || a === 'done' ? 1 : 0;
        const neg = a === 'dismiss' ? 1 : 0;
        const seen = !!r.seenAt || !!a;
        if (!seen) continue;
        for (const dim of ['kind', 'shape']) {
          const v = r.meta?.[dim]; if (!v) continue;
          const g = groups[dim].get(v) || { value: v, shown: 0, pos: 0, neg: 0, idle: 0 };
          g.shown += 1; g.pos += pos; g.neg += neg; if (!pos && !neg) g.idle += 1;
          groups[dim].set(v, g);
        }
      }
      const score = (g) => Math.round(((g.pos - 1.5 * g.neg - 0.3 * g.idle) / (g.shown + 2)) * 100) / 100;
      const out = (dim) => [...groups[dim].values()].filter((g) => g.shown >= minShown).map((g) => ({ ...g, score: score(g) })).sort((x, y) => y.score - x.score);
      return { ok: true, kinds: out('kind'), shapes: out('shape') };
    },

    // 生成运行留痕（运维刀）：每 owner 保留最近 MAX_RUNS_PER_OWNER 条摘要（不含素材原文）。
    logRun({ ownerId, run } = {}) {
      validateOwner(ownerId);
      try {
        return withFileLock(indexFile(), () => {
          const state = readIndex();
          const runs = Array.isArray(state.runs) ? state.runs : [];
          runs.push({ ownerId, at: new Date(nowMs()).toISOString(), ...run });
          const mine = runs.filter((r) => r.ownerId === ownerId);
          const drop = new Set(mine.slice(0, Math.max(0, mine.length - MAX_RUNS_PER_OWNER)));
          state.runs = runs.filter((r) => !drop.has(r));
          const persisted = persistStateAtomic(indexFile(), state);
          return persisted.ok ? { ok: true } : { ok: false, status: 503, code: 'tck.store_error' };
        }, { waitMs: 2000 });
      } catch {
        return { ok: false, status: 503, code: 'tck.store_error' };
      }
    },

    // 近 N 天真正用过今天页的 owner（定时预生成只照顾他们；新用户走页面现生成）。
    // 只认用户侧信号：打开今天页（visits）、页面/手动触发的生成；定时预生成自己的留痕不算，否则预生成会让人"永远活跃"。
    activeOwners({ days = 3 } = {}) {
      let state;
      try { state = readIndex(); } catch { return { ok: false, status: 503, code: 'tck.store_error' }; }
      const cutoff = nowMs() - days * 86400e3;
      // 每人最近一次活跃时刻；被标"停用"（账号软删除）且之后没再活跃的不算（不给已删账号预生成）
      const last = new Map();
      const bump = (o, at) => { const t = Date.parse(at); if (t >= cutoff && !(last.get(o) >= t)) last.set(o, t); };
      for (const r of state.runs || []) if (r.trigger !== 'pregen' && !r.pregen) bump(r.ownerId, r.at);
      for (const [o, at] of Object.entries(state.visits || {})) bump(o, at);
      const dormant = state.dormant || {};
      return { ok: true, items: [...last].filter(([o, t]) => !(Date.parse(dormant[o]) >= t)).map(([o]) => o) };
    },

    // 打开今天页留痕（每 owner 每本地日最多写一次盘）：活跃判断用。
    touchVisit({ ownerId } = {}) {
      validateOwner(ownerId);
      try {
        const peek = readIndex();
        const prev = peek.visits?.[ownerId];
        if (prev && dayKey(Date.parse(prev)) === dayKey(nowMs())) return { ok: true, written: false };
        return withFileLock(indexFile(), () => {
          const state = readIndex();
          state.visits = { ...(state.visits || {}), [ownerId]: new Date(nowMs()).toISOString() };
          const persisted = persistStateAtomic(indexFile(), state);
          return persisted.ok ? { ok: true, written: true } : { ok: false, status: 503, code: 'tck.store_error' };
        }, { waitMs: 500 });
      } catch {
        return { ok: false, status: 503, code: 'tck.store_error' };
      }
    },

    // 保留期全局清扫（预生成 tick 顺带调用；无过期则不写盘）。返回 {ok, removed}。
    sweepExpired() {
      if (!fs.existsSync(indexFile())) return { ok: true, removed: 0 };
      const cutoff = nowMs() - RETENTION_DAYS * 86400e3;
      try {
        if (!readIndex().records.some((r) => Date.parse(r.createdAt) < cutoff)) return { ok: true, removed: 0 };
        return withFileLock(indexFile(), () => {
          const state = readIndex();
          const expired = state.records.filter((r) => Date.parse(r.createdAt) < cutoff);
          if (!expired.length) return { ok: true, removed: 0 };
          state.records = state.records.filter((r) => !expired.includes(r));
          const persisted = persistStateAtomic(indexFile(), state);
          if (!persisted.ok) return { ok: false, status: 503, code: 'tck.store_error' };
          const live = new Set(state.records.map((r) => r.hash));
          for (const h of new Set(expired.map((r) => r.hash))) if (!live.has(h)) { try { fs.rmSync(bundleFile(h), { force: true }); } catch {} }
          return { ok: true, removed: expired.length };
        }, { waitMs: 500 });
      } catch {
        return { ok: false, status: 503, code: 'tck.store_error' };
      }
    },

    // 账号软删除时调用（cc 2026-12-06）：标停用 + 清访问留痕 → 不再进预生成名单；卡/留痕不动（真删走 purgeOwner）。
    markDormant({ ownerId } = {}) {
      validateOwner(ownerId);
      if (!fs.existsSync(indexFile())) return { ok: true, written: false };
      try {
        return withFileLock(indexFile(), () => {
          const state = readIndex();
          if (state.visits) { const { [ownerId]: _gone, ...rest } = state.visits; state.visits = rest; }
          state.dormant = { ...(state.dormant || {}), [ownerId]: new Date(nowMs()).toISOString() };
          const persisted = persistStateAtomic(indexFile(), state);
          return persisted.ok ? { ok: true, written: true } : { ok: false, status: 503, code: 'tck.store_error' };
        }, { waitMs: 2000 });
      } catch {
        return { ok: false, status: 503, code: 'tck.store_error' };
      }
    },

    // 是否有过任何卡（冷启动卡只给从没有过卡的人）。读失败按"有"处理（宁可不出冷启动卡，也不顶掉已有卡）。
    hasRecords({ ownerId } = {}) {
      validateOwner(ownerId);
      try { return readIndex().records.some((r) => r.ownerId === ownerId); } catch { return true; }
    },

    runs({ ownerId } = {}) {
      validateOwner(ownerId);
      let state;
      try { state = readIndex(); } catch { return { ok: false, status: 503, code: 'tck.store_error' }; }
      return { ok: true, items: (state.runs || []).filter((r) => r.ownerId === ownerId).reverse() };
    },

    // 删除本人全部卡片数据（"删除我的数据"）：记录、反馈、运行留痕；不再被任何人引用的包文件一并删除。
    purgeOwner({ ownerId } = {}) {
      validateOwner(ownerId);
      if (!fs.existsSync(indexFile())) return { ok: true, removed: 0 };
      return withFileLock(indexFile(), () => {
        const state = readIndex();
        const mine = state.records.filter((r) => r.ownerId === ownerId);
        state.records = state.records.filter((r) => r.ownerId !== ownerId);
        state.runs = (state.runs || []).filter((r) => r.ownerId !== ownerId);
        if (state.pins) state.pins = state.pins.filter((p) => p.ownerId !== ownerId);
        if (state.visits) { const { [ownerId]: _gone, ...rest } = state.visits; state.visits = rest; }
        if (state.dormant) { const { [ownerId]: _d, ...rest } = state.dormant; state.dormant = rest; }
        const live = new Set(state.records.map((r) => r.hash));
        const persisted = persistStateAtomic(indexFile(), state);
        if (!persisted.ok) throw new Error('tck index write failed');
        for (const h of new Set(mine.map((r) => r.hash))) if (!live.has(h)) fs.rmSync(bundleFile(h), { force: true });
        return { ok: true, removed: mine.length };
      }, { waitMs: 2000 });
    },

    // 当日已用次数（生成前预检）。
    usage({ ownerId, day } = {}) {
      validateOwner(ownerId);
      let state;
      try {
        state = readIndex();
      } catch {
        return { ok: false, status: 503, code: 'tck.store_error', message: '卡片包索引不可读' };
      }
      const key = typeof day === 'string' && day ? day : dayKey(nowMs());
      return { ok: true, ...quotaOf(state, ownerId, key) };
    },
  };
}
