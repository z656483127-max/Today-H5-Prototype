// TCK 信息源：memory —— 对话沉淀的记忆（memory.json 只读投影）【L4 采集刀】。
// 与 memory.js 同路径口径（TOMORROW_MEMORY_PATH / STORE_DATA_DIR / cwd/data），
// 只读不触发写锁/热度挂账；taboo 与过期事实不进素材。
// 读失败抛错：注册表统一捕获 → 记 sourceRuns（ok:false），不拖垮整体采集。
import { factTextWithSlotNote } from '../../tomorrow/memory/slots.js';
import { freshnessMark } from '../../tomorrow/memory/freshness.js';
// E0 第 2 批（2026-12-11）：按存储模式读（json/dual 读 memory.json；sqlite 读 tomorrow.sqlite），不再直读文件。
import { readMemoryState } from '../../tomorrow/memory/backend.js';
import path from 'node:path';

export const MEMORY_SOURCE = 'memory';
export const FACT_TEXT_MAX = 2000;

export function memoryPathOf(env = process.env) {
  return env.TOMORROW_MEMORY_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'memory.json');
}

export function readMemoryFacts(filePath = memoryPathOf(), env = process.env) {
  let state;
  try {
    state = readMemoryState({ filePath, env });
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, facts: [] };
    throw error;
  }
  if (!state || state.version !== 1 || !Array.isArray(state.facts)) throw new Error('记忆存储损坏或版本不受支持');
  return { ok: true, facts: state.facts };
}

function atMs(now) {
  if (now instanceof Date) return now.getTime();
  if (typeof now === 'number') return now;
  const parsed = Date.parse(now);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

export default {
  name: MEMORY_SOURCE,
  enabled: () => true,
  async collect({ actor, now, limit = 50, env = process.env, stores } = {}) {
    const target = Number.isSafeInteger(limit) && limit > 0 ? limit : 50;
    const at = atMs(now);
    const read = stores?.readMemoryFacts ?? readMemoryFacts;
    const result = read(stores?.memoryPath ?? memoryPathOf(env), env);
    if (!result || result.ok !== true) throw new Error('记忆存储不可读');
    return (result.facts ?? [])
      .filter((fact) => fact && fact.actor === actor
        && (fact.type === undefined || fact.type !== 'taboo')
        && (fact.expiresAt === null || fact.expiresAt === undefined || fact.expiresAt > at))
      .sort((a, b) => Date.parse(b.updatedAt ?? b.createdAt ?? 0) - Date.parse(a.updatedAt ?? a.createdAt ?? 0))
      .slice(0, target)
      .map((fact) => ({
        id: 'mem:' + fact.factId,
        source: MEMORY_SOURCE,
        // 记忆架构补强 #2：目标类单独给 kind='goal'，卡片选题能看出「这是他一直在追的事」
        kind: fact.type === 'goal' || fact.goal === true ? 'goal' : 'memory',
        text: (factTextWithSlotNote(fact) + freshnessMark(fact, at)).slice(0, FACT_TEXT_MAX), // 记忆时效：卡片能挑「这事还在吗」
        occurredAt: fact.createdAt ?? fact.updatedAt,
        ref: { factId: fact.factId },
        meta: { scope: fact.scope ?? null, theme: fact.theme ?? null, topic: fact.topic ?? null, goal: fact.type === 'goal' || fact.goal === true, taskId: fact.taskId ?? null },
      }));
  },
};
