// TCK 信息源注册表（任务卡第一节接口形状，先定后不改）【L4 采集刀 · 五层归层 2026-12-06】：
//   新增源 = 新文件（导出固定形状对象）+ 在 sourcesFor 结果里加一行，生成侧零改动。
// collectFacts({actor, now, env})：
//   - 按注册顺序调用所有 enabled 源（关=不读，记 skipped 运行）；
//   - 单源失败只记 sourceRuns（ok:false + error），不抛、不拖垮整体；
//   - 返回 { facts, sourceRuns: [{name, ok, count, error?, ms}] }（对齐 Today 的 sourceRuns 思路）。
// 11b QA 卡源：QA_CARD_V2='1' 才注册进采集（开关关 = 与既有 3 源口径逐字一致，
//   冻结测试 sources.test.mjs 的 3 源断言不受影响）。
import conversation from './conversation.mjs';
import memory from './memory.mjs';
import task from './task.mjs';
import ask from './ask.mjs';

// 基线 3 源（默认关态下的完整源集合；既有测试直接向该数组注入探针）。
export const BASE_SOURCES = [conversation, memory, task];
export const SOURCES = BASE_SOURCES;
// QA_CARD_V2 开启时追加的源。
export const QA_SOURCES = [ask];
export const DEFAULT_SOURCE_LIMIT = 50;

export function sourcesFor(env = process.env) {
  return env.QA_CARD_V2 === '1' ? [...BASE_SOURCES, ...QA_SOURCES] : [...BASE_SOURCES];
}

export async function collectFacts({ actor, now = new Date(), env = process.env, limit = DEFAULT_SOURCE_LIMIT, stores } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) throw new TypeError('collectFacts: actor 必填（非空字符串）');
  const facts = [];
  const sourceRuns = [];
  for (const source of sourcesFor(env)) {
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
