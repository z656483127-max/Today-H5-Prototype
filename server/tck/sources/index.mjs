// TCK 信息源注册表（任务卡第一节接口形状，先定后不改）：
//   新增源 = 新文件（导出固定形状对象）+ 在 SOURCES 数组加一行，生成侧零改动。
// collectFacts({actor, now, env})：
//   - 按注册顺序调用所有 enabled 源（关=不读，记 skipped 运行）；
//   - 单源失败只记 sourceRuns（ok:false + error），不抛、不拖垮整体；
//   - 返回 { facts, sourceRuns: [{name, ok, count, error?, ms}] }（对齐 Today 的 sourceRuns 思路）。
import conversation from './conversation.mjs';
import memory from './memory.mjs';
import task from './task.mjs';

export const SOURCES = [conversation, memory, task];
export const DEFAULT_SOURCE_LIMIT = 50;

export async function collectFacts({ actor, now = new Date(), env = process.env, limit = DEFAULT_SOURCE_LIMIT, stores } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) throw new TypeError('collectFacts: actor 必填（非空字符串）');
  const facts = [];
  const sourceRuns = [];
  for (const source of SOURCES) {
    if (source.enabled(env) !== true) {
      sourceRuns.push({ name: source.name, ok: true, count: 0, skipped: true, ms: 0 });
      continue;
    }
    const started = Date.now();
    try {
      const items = await source.collect({ actor, now, limit, env, stores });
      const list = Array.isArray(items) ? items : [];
      facts.push(...list);
      sourceRuns.push({ name: source.name, ok: true, count: list.length, ms: Date.now() - started });
    } catch (error) {
      sourceRuns.push({
        name: source.name,
        ok: false,
        count: 0,
        error: String((error && error.message) || error).slice(0, 500),
        ms: Date.now() - started,
      });
    }
  }
  return { facts, sourceRuns };
}
