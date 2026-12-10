// TCK 信息源注册表（任务卡第一节接口形状，先定后不改）【L4 采集刀 · 五层归层 2026-12-06】：
//   新增源 = 新文件（导出固定形状对象）+ 在 sourcesFor 结果里加一行，生成侧零改动。
// collectFacts({actor, now, env})：
//   - 按注册顺序调用所有 enabled 源（关=不读，记 skipped 运行）；
//   - 单源失败只记 sourceRuns（ok:false + error），不抛、不拖垮整体；
//   - 返回 { facts, sourceRuns: [{name, ok, count, error?, ms}] }（对齐 Today 的 sourceRuns 思路）。
// 11b QA 卡源：QA_CARD_V2='1' 才注册进采集（开关关 = 与既有 3 源口径逐字一致，
//   冻结测试 sources.test.mjs 的 3 源断言不受影响）。
// ⑦ 今天卡片补信息源（DSH 2026-12-06）：calendar/relations/voiceNotes 三源默认关
//   （TCK_SOURCE_<NAME>=1 才进采集），挂在 SOURCES 注册表但不进默认 sourceRuns——
//   开关全关时 sourcesFor 与既有源集合逐字一致（冻结断言不受影响）。
import conversation from './conversation.mjs';
import memory from './memory.mjs';
import task from './task.mjs';
import ask from './ask.mjs';
import calendar from './calendar.mjs';
import relations from './relations.mjs';
import voiceNotes from './voiceNotes.mjs';
import season from './season.mjs';
import { CONNECTOR_IDS, connectorFlag, connectorSource, sourceFlag } from './contract.mjs';

// 基线 3 源（默认关态下的完整源集合；既有测试直接向 SOURCES 数组注入探针）。
export const BASE_SOURCES = [conversation, memory, task];
// 补信息源三源（默认关）：进 SOURCES 注册表，开关关时被 sourcesFor 过滤、不进 sourceRuns。
export const EXTRA_SOURCES = [calendar, relations, voiceNotes];
export const SOURCES = [...BASE_SOURCES, ...EXTRA_SOURCES];
// 公共日历上下文源（12-10 卡片「形」）：节气/固定节日，不读用户数据；默认关，TCK_SOURCE_SEASON=1 才进采集（不进 SOURCES，冻结断言不受影响）
export const CONTEXT_SOURCES = [season];
// QA_CARD_V2 开启时追加的源。
export const QA_SOURCES = [ask];
export const DEFAULT_SOURCE_LIMIT = 50;

// 连接器源（预留，契约见 ./contract.mjs，对齐 Today connectorId）：registerConnector 注入取数实现后，
// 只有 TCK_SOURCE_<ID>=1 的才进采集；默认一个都不注册 → 与既有源集合逐字一致。
const CONNECTORS = new Map();
export function registerConnector(connectorId, deps) {
  const source = connectorSource(connectorId, deps);
  CONNECTORS.set(connectorId, source);
  return source;
}
export function unregisterConnector(connectorId) { return CONNECTORS.delete(connectorId); }
export const connectorIds = () => [...CONNECTORS.keys()].filter((id) => CONNECTOR_IDS.includes(id));

export function sourcesFor(env = process.env) {
  const qaOn = env.QA_CARD_V2 === '1';
  // 补信息源（calendar/relations/voiceNotes）默认关：开关关时被过滤，sourceRuns 与既有口径逐字一致；
  // 探针（既有测试 push 进 SOURCES 的对象）不属于 EXTRA_SOURCES，始终保留。
  const live = SOURCES.filter((s) => (EXTRA_SOURCES.includes(s) ? env[sourceFlag(s.name)] === '1' : true));
  const context = CONTEXT_SOURCES.filter((s) => env[sourceFlag(s.name)] === '1');
  const qa = qaOn ? [...QA_SOURCES] : [];
  const connectors = [...CONNECTORS.values()].filter((s) => env[connectorFlag(s.name)] === '1');
  return [...live, ...context, ...qa, ...connectors];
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
      sourceRuns.push({
        name: source.name, ok: true, count: list.length, ms: Date.now() - started,
        ...(items && items.skippedReason ? { skipped: true, reason: items.skippedReason } : {}),
        ...(items && items.dropped && Object.keys(items.dropped).length ? { dropped: items.dropped } : {}),
      });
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
