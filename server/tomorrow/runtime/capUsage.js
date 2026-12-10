// 能力用量账（cc 2026-12-10，底座第一期）【L3 存储】：按「账号 × 日 × 能力」计次与费用，供 invoke 的每日上限与管理平台看数。
// 不改 usageLedger（模型 token 账，DSH 在接工具计费）；两本账口径分开：这里只记能力调用。
// 只保留近 14 天；注销清除见 ownerPurge（capability-usage.json）。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../fileLock.js';
import { persistStateAtomic } from '../../../lib/atomicJson.js';

const KEEP_DAYS = 14;
export function capUsagePath(env = process.env) {
  return env.TOMORROW_CAP_USAGE_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'capability-usage.json');
}
function read(file) {
  try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); return s && s.version === 1 && Array.isArray(s.rows) ? s : { version: 1, rows: [] }; }
  catch { return { version: 1, rows: [] }; }
}
export function createCapUsage({ env = process.env } = {}) {
  const file = capUsagePath(env);
  return {
    count(actor, name, day) {
      const r = read(file).rows.find((x) => x.actor === actor && x.name === name && x.day === day);
      return r ? r.n : 0;
    },
    record({ actor, name, day, units = 0, costYuan = 0, ok = true }) {
      return withFileLock(file, () => {
        const s = read(file);
        const cutoff = new Date(Date.parse(day + 'T00:00:00Z') - KEEP_DAYS * 86400e3).toISOString().slice(0, 10);
        s.rows = s.rows.filter((x) => x.day >= cutoff);
        let r = s.rows.find((x) => x.actor === actor && x.name === name && x.day === day);
        if (!r) { r = { actor, name, day, n: 0, fail: 0, units: 0, costYuan: 0 }; s.rows.push(r); }
        r.n += 1; if (!ok) r.fail += 1; r.units += Number(units) || 0; r.costYuan = Math.round((r.costYuan + (Number(costYuan) || 0)) * 1e6) / 1e6;
        return persistStateAtomic(file, s);
      });
    },
    rows({ actor = null, from = null, to = null } = {}) {
      return read(file).rows.filter((x) => (!actor || x.actor === actor) && (!from || x.day >= from) && (!to || x.day <= to));
    },
  };
}

/**
 * 全家桶（不经 invoke 执行的外部能力：官方联网工具轮次 / Files API / OCR）只记账：
 * 开关 TOMORROW_RUNTIME_V1=1 才记（与统一入口同开关），失败不抛。name 用注册表里的 ds_web_tools / ds_files / ds_ocr。
 */
export function recordSuiteUse({ actor, name, units = 1, ok = true, env = process.env, now = Date.now() } = {}) {
  if (env.TOMORROW_RUNTIME_V1 !== '1' || !actor || !name) return false;
  try { createCapUsage({ env }).record({ actor, name, day: new Date(now).toISOString().slice(0, 10), units, costYuan: 0, ok }); return true; } catch { return false; }
}
