// TCK 卡片包存储（任务卡⑧）：
//   - 内容寻址：zip 按 hash（=SHA-384(widget.mjs)，buildTckb 产出，64 位 base64url）落盘
//     <dir>/bundles/<hash>.tckb，同内容同 hash 去重（zip 字节只存一份）；
//   - 归属：index.json 记每笔生成的 hash/ownerId/cardId/title/createdAt/dayKey（本地日）；
//   - 每日次数上限 TCK_DAILY_LIMIT：同一 owner 同一本地日的新生成数达到上限 → {ok:false, status:429}；
//     同 owner 同 hash 重复保存 = 去重命中（created:false，不重复计次）；
//   - 越权读 403（hash 存在但归属他人）、不存在 404。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../../tomorrow/fileLock.js';
import { persistStateAtomic } from '../../../lib/atomicJson.js';

export const TCK_STORE_VERSION = 1;
export const HASH_PATTERN = /^[A-Za-z0-9_-]{64}$/;
export const MAX_ZIP_BYTES = 5 * 1024 * 1024;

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
            // 同内容再次生成：归入最新一批（今天页只展示最新一批），不重复计次
            if (batchId && existing.batchId !== batchId) {
              existing.batchId = batchId; existing.createdAt = new Date(at).toISOString(); existing.dayKey = key;
              if (meta) existing.meta = meta;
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
          const persisted = persistStateAtomic(indexFile(), state);
          if (!persisted.ok) return { ok: false, status: 503, code: 'tck.store_error', message: '卡片包索引写入失败' };
          return { ok: true, created: true, record, quota: { ...quota, used: quota.used + 1 } };
        });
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
      let rows = state.records
        .filter((r) => r.ownerId === ownerId && r.dayKey === key)
        .reverse() // 同一时刻写入的按写入顺序新→旧（稳定排序保留该顺序）
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      // 有批次（AI 一次生成多张）时只展示最新一批；无批次的旧记录保持原口径（全部倒序）。
      const latestBatch = rows.find((r) => r.batchId)?.batchId;
      if (latestBatch) rows = rows.filter((r) => r.batchId === latestBatch);
      const items = rows.map(({ hash, cardId, title, createdAt, meta }) => ({ hash, cardId, title, createdAt, ...(meta ? { meta } : {}) }));
      return { ok: true, dayKey: key, items };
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
