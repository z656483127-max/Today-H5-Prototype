// B2 #60 照见 12 格（规则版，红线内）——纯函数：只组织「已发生的记录」，绝不生成/编造内容。
// 12 格 = 四类发现（盲区/惯性/拉扯/苗头）× 三层（思考层/行为层/规划层）（A1 §19.1 口径）。
// 口径说明：任务描述把「三层」写作四阶段名（懂你/助你/成就你/延续你）——那是 A1 四区界面的阶段映射，
//   不是网格的三个维度；本实现按概念包 12 格 = 四类×三层（思考/行为/规划），四阶段名作为 STAGE_ZONES
//   常量保留（供展示区标注，不属于 12 格维度）。每格只装 records 里已存在的记录；空 → 暂无记录（不编造）。
// 结局四态：对 / 不是 / 先放着 / 没反应（A1 §19.1 四种结局）。
import { createHash } from 'node:crypto';

export const GRID_TYPES = ['盲区', '惯性', '拉扯', '苗头'];
export const GRID_LAYERS = ['思考层', '行为层', '规划层'];
export const STAGE_ZONES = ['懂你', '助你', '成就你', '延续你']; // 四区界面阶段（展示用，非网格维度）
export const OUTCOMES = ['对', '不是', '先放着', '没反应'];
export const GRID_CELLS = GRID_TYPES.length * GRID_LAYERS.length; // 12

// K2 成长链接线：结局四态 → growth_events 事件 kind（对→adopted；不是→corrected；没反应→retracted；先放着→不计数）。
// 与 /api/tomorrow/insight-board 的 POST recordOutcome 同请求同事务写入（幂等：同 actor+recordId+outcome 只落一条）。
export const OUTCOME_EVENT_KIND = { 对: 'adopted', 不是: 'corrected', 没反应: 'retracted', 先放着: null };

// 幂等事件 id：actor+recordId+outcome 的 sha256 前缀（growth_events.id 为主键，INSERT OR IGNORE 去重）。
export function growthEventIdOf(actor, recordId, outcome) {
  const h = createHash('sha256').update([String(actor), String(recordId), String(outcome)].join('|')).digest('hex').slice(0, 16);
  return 'gev-' + h;
}

export function cellKey(type, layer) {
  return type + '·' + layer;
}

// 结局 → 展示注记（纯派生，不落库）：「不是」= 永久归档不再提（红线3）。
export function noteForOutcome(outcome) {
  if (outcome === '不是') return '永久归档不再提（红线3：否认不再提）';
  if (outcome === '先放着') return '进「我在想的」，不催';
  if (outcome === '对') return '假设升级为事实，可以往下走';
  return null;
}

function project(record) {
  const outcome = record.outcome || null;
  return {
    id: record.id,
    type: record.type,
    layer: record.layer,
    content: record.content,
    sourceQuote: typeof record.source_quote === 'string' ? record.source_quote : null,
    outcome,
    outcomeAt: record.outcome_at || null,
    note: noteForOutcome(outcome),
    createdAt: record.created_at || null,
  };
}

export function projectRecord(record) { return project(record); }

export function boardOf({ records = [] } = {}) {
  const grid = [];
  const ignored = [];
  const seen = new Set();
  for (const type of GRID_TYPES) {
    for (const layer of GRID_LAYERS) {
      const key = cellKey(type, layer);
      seen.add(key);
      const rs = (Array.isArray(records) ? records : []).filter((r) => r && r.type === type && r.layer === layer);
      grid.push({
        key,
        type,
        layer,
        empty: rs.length === 0,
        note: rs.length ? null : '暂无记录（不编造）',
        records: rs.map(project),
      });
    }
  }
  for (const r of Array.isArray(records) ? records : []) {
    if (r && !seen.has(cellKey(r.type, r.layer))) ignored.push(project(r));
  }
  const filled = grid.reduce((s, c) => s + c.records.length, 0);
  return { grid, counts: { cells: GRID_CELLS, filled, ignored: ignored.length }, ignored };
}

// 结局记账（纯函数，now 可注入）：outcome ∈ OUTCOMES；「不是」→ 永久归档不再提（红线3）。
export function recordOutcome({ records = [], recordId, outcome, at = new Date().toISOString() } = {}) {
  if (!OUTCOMES.includes(outcome)) {
    return { ok: false, code: 'invalid_outcome', message: 'outcome 必须是 对/不是/先放着/没反应' };
  }
  const rec = (Array.isArray(records) ? records : []).find((r) => r && r.id === recordId);
  if (!rec) return { ok: false, code: 'not_found', message: '记录不存在' };
  const next = { ...rec, outcome, outcome_at: at };
  return { ok: true, record: project(next) };
}
