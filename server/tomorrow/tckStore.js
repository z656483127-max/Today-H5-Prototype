// TCK 卡片包存储（存储刀，任务 ⑧）：按指纹（SHA-384 寻址）存 .tckb，记归属人；按人按天记今日卡与生成次数。
// 布局：TOMORROW_TCK_DIR || STORE_DATA_DIR/tck/ → bundles/<hash>.tckb + index.json（版本 1）。
// 原子写（persistStateAtomic）+ 文件锁；损坏 fail-closed（storage_error，不静默清空）。
// 归属：同内容同指纹，多人生成同一包时 owners 追加；读包必须是归属人（否则 not_found，不泄露存在性）。
// 清理：只保留最近 KEEP_DAYS 天的日记录；不再被任何日记录引用的包文件随之删除。
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from '../../lib/atomicJson.js';
import { withFileLock } from './fileLock.js';

export const TCK_STORE_VERSION = 1;
export const KEEP_DAYS = 7;
export const MAX_CARDS_PER_DAY = 3;
const HASH_RE = /^[A-Za-z0-9_-]{64}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const validHash = (h) => typeof h === 'string' && HASH_RE.test(h);
const validActor = (a) => typeof a === 'string' && a.trim().length > 0 && a.length <= 200;
const fail = (code, message) => ({ ok: false, code, message });

export function tckStoreDir(env = process.env) {
  return env.TOMORROW_TCK_DIR || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'tck');
}
export function dailyLimit(env = process.env) {
  const n = Number(env.TCK_DAILY_LIMIT);
  return Number.isInteger(n) && n >= 0 ? n : 3;
}

const empty = () => ({ version: TCK_STORE_VERSION, owners: {}, days: {} });

export function createTckStore({ dir = tckStoreDir() } = {}) {
  const indexPath = path.join(dir, 'index.json');
  const bundlePath = (hash) => path.join(dir, 'bundles', hash + '.tckb');
  const read = () => {
    if (!fs.existsSync(indexPath)) return { ok: true, state: empty() };
    try {
      const s = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      if (!s || s.version !== TCK_STORE_VERSION || typeof s.owners !== 'object' || typeof s.days !== 'object') return fail('tck.storage_error', '卡片索引损坏');
      return { ok: true, state: s };
    } catch { return fail('tck.storage_error', '卡片索引读取失败'); }
  };
  const write = (state) => { const w = persistStateAtomic(indexPath, state); return w.ok ? { ok: true } : fail('tck.storage_error', '卡片索引写入失败'); };
  const locked = (fn) => { try { return withFileLock(indexPath, fn, { waitMs: 2000 }); } catch { return fail('tck.busy', '卡片存储繁忙，请重试'); } };

  function prune(state, today) {
    const cutoff = Date.parse(today + 'T00:00:00Z') - KEEP_DAYS * 86400e3;
    for (const actor of Object.keys(state.days)) {
      for (const day of Object.keys(state.days[actor])) if (Date.parse(day + 'T00:00:00Z') < cutoff) delete state.days[actor][day];
      if (!Object.keys(state.days[actor]).length) delete state.days[actor];
    }
    const live = new Set();
    for (const a of Object.values(state.days)) for (const d of Object.values(a)) for (const c of d.cards || []) live.add(c.hash);
    for (const h of Object.keys(state.owners)) if (!live.has(h)) { delete state.owners[h]; try { fs.unlinkSync(bundlePath(h)); } catch {} }
  }

  return {
    /** 今日记录：{ day, runs, cards:[{hash,title,why,kind,basis,taskId?}], generatedAt } */
    today({ actor, day }) {
      if (!validActor(actor) || !DAY_RE.test(day || '')) return fail('tck.invalid_input', '参数不合法');
      const r = read(); if (!r.ok) return r;
      const d = r.state.days[actor]?.[day];
      return { ok: true, day, runs: d?.runs || 0, cards: d?.cards || [], generatedAt: d?.generatedAt || null };
    },
    /** 占用一次今日生成额度（超限 limit_exceeded）。生成前调用，失败也算一次（防刷模型）。 */
    reserveRun({ actor, day, limit }) {
      if (!validActor(actor) || !DAY_RE.test(day || '')) return fail('tck.invalid_input', '参数不合法');
      return locked(() => {
        const r = read(); if (!r.ok) return r;
        const d = ((r.state.days[actor] ||= {})[day] ||= { runs: 0, cards: [], generatedAt: null });
        if (d.runs >= limit) return { ...fail('tck.limit_exceeded', '今天的卡片生成次数已用完'), runs: d.runs, limit };
        d.runs += 1;
        const w = write(r.state); return w.ok ? { ok: true, runs: d.runs, limit } : w;
      });
    },
    /** 保存一次生成结果：包文件按指纹写（已存在不重写），今日卡整体替换。 */
    saveRun({ actor, day, cards }) {
      if (!validActor(actor) || !DAY_RE.test(day || '') || !Array.isArray(cards)) return fail('tck.invalid_input', '参数不合法');
      const ok = cards.filter((c) => c && validHash(c.hash) && Buffer.isBuffer(c.zip)).slice(0, MAX_CARDS_PER_DAY);
      try {
        fs.mkdirSync(path.join(dir, 'bundles'), { recursive: true });
        for (const c of ok) if (!fs.existsSync(bundlePath(c.hash))) {
          const tmp = bundlePath(c.hash) + '.tmp-' + process.pid;
          fs.writeFileSync(tmp, c.zip); fs.renameSync(tmp, bundlePath(c.hash));
        }
      } catch { return fail('tck.storage_error', '卡片包写入失败'); }
      return locked(() => {
        const r = read(); if (!r.ok) return r;
        const d = ((r.state.days[actor] ||= {})[day] ||= { runs: 0, cards: [], generatedAt: null });
        d.cards = ok.map((c) => ({ hash: c.hash, title: String(c.title || '').slice(0, 60), why: String(c.why || '').slice(0, 160),
          kind: String(c.kind || ''), basis: c.basis === 'model' ? 'model' : 'template', ...(c.taskId ? { taskId: String(c.taskId) } : {}) }));
        d.generatedAt = new Date().toISOString();
        for (const c of ok) { const o = (r.state.owners[c.hash] ||= []); if (!o.includes(actor)) o.push(actor); }
        prune(r.state, day);
        const w = write(r.state); return w.ok ? { ok: true, cards: d.cards } : w;
      });
    },
    /** 读包：非归属人与不存在同样返回 not_found。 */
    bundle({ actor, hash }) {
      if (!validActor(actor) || !validHash(hash)) return fail('tck.not_found', '卡片不存在');
      const r = read(); if (!r.ok) return r;
      if (!(r.state.owners[hash] || []).includes(actor)) return fail('tck.not_found', '卡片不存在');
      try { return { ok: true, zip: fs.readFileSync(bundlePath(hash)) }; } catch { return fail('tck.not_found', '卡片不存在'); }
    },
  };
}
