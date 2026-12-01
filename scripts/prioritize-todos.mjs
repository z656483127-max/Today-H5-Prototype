// prioritize-todos.mjs — 把总图 FEATURES 的 P 优先级接进 priorityOf 自动排期。
// 数据源（协作目录，绝对路径 import）：tomorrow-master-data.mjs 的 FEATURES 数组。
// 映射：P0→today、P1→week、P2→month、P3→none（开发排期四档 → 时机窗口四档，与 priorityOf 输入对齐）。
// 用法：D:\node.exe scripts/prioritize-todos.mjs   （输出排期 JSON）
import { pathToFileURL } from 'node:url';
import { priorityBoard } from '../server/tomorrow/priorityOf.js';

const DATA_PATH = 'D:\\chatgpt today验证路径\\协作管理\\03-交接与历史\\tomorrow-master\\tomorrow-master-data.mjs';
const WINDOW_BY_P = { P0: 'today', P1: 'week', P2: 'month', P3: 'none' };
const PRI_KEYS = ['P0', 'P1', 'P2', 'P3'];

const mod = await import(pathToFileURL(DATA_PATH).href);
const features = Array.isArray(mod.FEATURES) ? mod.FEATURES : [];

const items = features
  .filter((f) => f && typeof f === 'object')
  .map((f) => {
    const p = String(f.pri ?? '').trim().toUpperCase();
    const window = WINDOW_BY_P[p] ?? 'none';
    return { id: f.id, name: f.name, window };
  });

const board = priorityBoard(items);
const nameById = new Map(items.map((it) => [it.id, it.name]));

const out = {};
for (const k of PRI_KEYS) {
  out[k] = (board[k] || []).map((it) => ({ id: it.id, name: nameById.get(it.id) ?? it.id }));
}

console.log(JSON.stringify(out, null, 2));
