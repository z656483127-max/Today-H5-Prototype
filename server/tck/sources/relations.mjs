// TCK 信息源：relations —— 人物关系（relationGraph 只读投影）【L4 采集刀 · ⑦ 今天卡片补信息源】。
// 默认关：TCK_SOURCE_RELATIONS=1 才进采集（注册表 sourcesFor 过滤 + enabled 同口径双保险）；
// 关 = 不读（记 skipped 运行），与既有 3 源口径逐字一致。
// 读失败抛错：注册表统一捕获 → 记 sourceRuns（ok:false），不拖垮整体采集。
// 数据来源：server/tomorrow/relationGraph.js（grouped 读口：core → peripheral → stranger 全量边）。
import path from 'node:path';
import { createRelationStore } from '../../tomorrow/relationGraph.js';
import { sourceFlag } from './contract.mjs';

export const RELATIONS_SOURCE = 'relations';
export const RELATIONS_FLAG = sourceFlag(RELATIONS_SOURCE);
export const FACT_TEXT_MAX = 2000;

const KIND_LABEL = { fact: '事实', intent: '意图', dynamic: '动态' };
const DEPTH_LABEL = { core: '核心', peripheral: '周边', stranger: '陌生' };
const DEPTH_ORDER = ['core', 'peripheral', 'stranger'];

export function relationsPathOf(env = process.env) {
  return env.TOMORROW_RELATIONS_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'relations.json');
}

function textOf(edge) {
  const kind = KIND_LABEL[edge.kind] || String(edge.kind ?? '');
  const depth = DEPTH_LABEL[edge.depth] || String(edge.depth ?? '');
  const strength = Number.isFinite(edge.strength) ? '强度 ' + Math.round(edge.strength * 100) / 100 : '';
  return ([edge.from, edge.to].filter((part) => part && String(part).trim()).join(' → ')
    + '（' + [edge.label ? String(edge.label).slice(0, 20) : '', kind, depth, strength].filter(Boolean).join(' · ') + '）').slice(0, FACT_TEXT_MAX);
}

function occurredAtOf(edge, now) {
  if (Number.isFinite(edge.updatedAt)) return new Date(edge.updatedAt).toISOString();
  return now instanceof Date ? now.toISOString() : new Date().toISOString();
}

export default {
  name: RELATIONS_SOURCE,
  enabled: (env = process.env) => env[RELATIONS_FLAG] === '1',
  async collect({ actor, now = new Date(), limit = 50, env = process.env, stores } = {}) {
    const target = Number.isSafeInteger(limit) && limit > 0 ? limit : 50;
    const store = stores?.relations ?? createRelationStore({ filePath: relationsPathOf(env) });
    const read = store.grouped(actor);
    if (!read || read.ok !== true || !read.groups || typeof read.groups !== 'object') throw new Error('关系存储不可读');
    const edges = DEPTH_ORDER.flatMap((depth) => (Array.isArray(read.groups[depth]) ? read.groups[depth] : []));
    return edges
      .filter((edge) => edge && typeof edge.id === 'string' && edge.actor === actor)
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
      .slice(0, target)
      .map((edge) => ({
        id: 'rel:' + edge.id,
        source: RELATIONS_SOURCE,
        kind: 'contact',
        text: textOf(edge),
        occurredAt: occurredAtOf(edge, now),
        ref: { relationEdgeId: edge.id },
        meta: { kind: edge.kind ?? null, depth: edge.depth ?? null, strength: Number.isFinite(edge.strength) ? edge.strength : null },
      }));
  },
};
