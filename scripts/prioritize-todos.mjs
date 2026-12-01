// 以总图的工程状态和缺口决定待排项，再按四档优先级分组。
// 用法：node scripts/prioritize-todos.mjs [--data <总图数据模块路径>]
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { priorityBoard } from '../server/tomorrow/priorityOf.js';

const DEFAULT_DATA_PATH = String.raw`D:\chatgpt today验证路径\协作管理\03-交接与历史\tomorrow-master\tomorrow-master-data.mjs`;
const WINDOW_BY_PRIORITY = { P0: 'today', P1: 'week', P2: 'month', P3: 'none' };

function isFeature(row) {
  return row && row.rowType !== 'metric' && row.id !== 'I5';
}

function canSchedule(row) {
  return ['backend', 'local', 'none'].includes(row.status)
    || (row.status === 'done' && row.followUp === true);
}

function buildSchedule(rows) {
  const features = rows.filter(isFeature);
  const byId = new Map();
  for (const feature of features) {
    if (typeof feature.id !== 'string' || !feature.id || byId.has(feature.id)) {
      throw new Error('总图功能 ID 缺失或重复：' + String(feature.id ?? ''));
    }
    byId.set(feature.id, feature);
  }

  const fields = ({ id, name, status, gap }) => ({ id, name, status, gap: gap ?? null });
  const ready = [];
  const blocked = [];
  for (const feature of features.filter(canSchedule)) {
    const priority = String(feature.pri ?? '').trim().toUpperCase();
    const window = WINDOW_BY_PRIORITY[priority] ?? 'none';
    const required = feature.blockedBy ?? [];
    if (!Array.isArray(required) || required.some((id) => typeof id !== 'string' || !id)) {
      throw new Error(feature.id + ' 的 blockedBy 必须为功能 ID 数组');
    }
    const outstanding = [...new Set(required)].filter((id) => byId.get(id)?.status !== 'done');
    if (outstanding.length) {
      blocked.push({ ...fields(feature), blockedBy: outstanding });
    } else {
      ready.push({ id: feature.id, window });
    }
  }

  const board = priorityBoard(ready);
  return {
    ...Object.fromEntries(Object.entries(board).map(([priority, items]) => [
      priority,
      items.map(({ id }) => fields(byId.get(id))),
    ])),
    ...(blocked.length ? { blocked } : {}),
  };
}

async function main(args) {
  if (args.length && (args.length !== 2 || args[0] !== '--data' || !args[1])) {
    throw new Error('用法：node scripts/prioritize-todos.mjs [--data <总图数据模块路径>]');
  }
  const source = resolve(args[1] ?? process.env.TOMORROW_MASTER_DATA ?? DEFAULT_DATA_PATH);
  const { FEATURES, TOMORROW_ONLY = [] } = await import(pathToFileURL(source).href);
  if (!Array.isArray(FEATURES) || !Array.isArray(TOMORROW_ONLY)) {
    throw new Error('总图模块需导出 FEATURES 数组，TOMORROW_ONLY 如有也应为数组');
  }
  console.log(JSON.stringify(buildSchedule([...FEATURES, ...TOMORROW_ONLY]), null, 2));
}

main(process.argv.slice(2)).catch((error) => {
  console.error('排期失败：' + error.message);
  process.exitCode = 1;
});
