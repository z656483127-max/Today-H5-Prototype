import { store } from '@/server/tomorrow/application/persistence';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { boardOf, recordOutcome, projectRecord, growthEventIdOf, OUTCOME_EVENT_KIND, GRID_TYPES, GRID_LAYERS, STAGE_ZONES, OUTCOMES } from '@/server/tomorrow/insightBoard';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// B2 #60 照见 12 格读口（GET，只读）+ 结局记账（POST recordOutcome）。
// 12 格只装「已发生的记录」；空态 = 暂无记录（不编造）。结局四态：对/不是/先放着/没反应。
// K2 成长链接线：recordOutcome 成功时同事务写 growth_events（对→adopted/不是→corrected/没反应→retracted/
//   先放着→不计数）；幂等 = 事件 id 由 actor+recordId+outcome 派生，INSERT OR IGNORE 不重复计数；失败全回滚不半写。
function db() {
  store.tasks.list({ limit: 0 }); // 触发 sqlite 初始化（迁移 024/025 随之执行）
  return globalThis.__todaySqlite;
}

// B1C 契约映射（仅返回形状映射层，不动 insightBoard 纯函数）：
// Muse 批1 形状数组 [{cat,layer,title,text,basis,step,state,stepType,stepTo}] 以 muse 字段附加（顶层保持对象，旧字段兼容）。
// cat = STAGE_ZONES（懂你/助你/成就你/延续你，按 GRID_TYPES 序）；layer = 思考层/行为层/规划层 → 1/2/3；
// state 由 outcome 映射（对→accepted / 不是·没反应→rejected / 先放着·未记→new）；step 为空串（规则版无最小一步数据，不编）。
function insightsMuseItems(board) {
  const items = [];
  const typeIndex = (t) => Math.max(0, GRID_TYPES.indexOf(t));
  const layerNumber = (l) => Math.max(1, GRID_LAYERS.indexOf(l) + 1);
  const stateOf = (outcome) => (outcome === '对' ? 'accepted' : (outcome === '不是' || outcome === '没反应' ? 'rejected' : 'new'));
  for (const cell of (board && Array.isArray(board.grid) ? board.grid : [])) {
    for (const rec of (cell && Array.isArray(cell.records) ? cell.records : [])) {
      const content = rec && typeof rec.content === 'string' ? rec.content : '';
      items.push({
        id: (rec && rec.id) || '', // 12-10 盘点 P0-4：前端「认/不认」要带 recordId 回写服务端（此前没有 id，只能改本机→假成功）
        cat: STAGE_ZONES[typeIndex(rec && rec.type)] || (rec && rec.type) || '懂你',
        layer: layerNumber(rec && rec.layer),
        title: (content.split('\n')[0] || '').slice(0, 40) || (rec && rec.type) || '',
        text: content,
        basis: (rec && rec.sourceQuote) || '',
        step: '',
        state: stateOf(rec && rec.outcome),
        stepType: 'task',
        stepTo: '',
      });
    }
  }
  return items;
}

export function GET(request) {
  return readForOwner(request, (actor) => {
    const rows = db().prepare('SELECT * FROM insight_board WHERE actor=? ORDER BY created_at DESC').all(actor);
    const board = boardOf({ records: rows });
    return {
      object: 'insight-board',
      mode: 'rule',
      gridTypes: GRID_TYPES,
      gridLayers: GRID_LAYERS,
      stageZones: STAGE_ZONES,
      outcomes: OUTCOMES,
      grid: board.grid,
      muse: insightsMuseItems(board),
      counts: board.counts,
      ignored: board.ignored,
    };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  const d = db();
  const rows = d.prepare('SELECT * FROM insight_board WHERE actor=?').all(session.actor);
  const r = recordOutcome({ records: rows, recordId: typeof body.recordId === 'string' ? body.recordId : '', outcome: body.outcome });
  if (!r.ok) {
    return Response.json(errorBody(r.code === 'not_found' ? 'demo.not_found' : 'demo.invalid_input', r.message), { status: r.code === 'not_found' ? 404 : 400 });
  }
  const now = new Date().toISOString();
  const kind = OUTCOME_EVENT_KIND[r.record.outcome];
  try {
    d.exec('BEGIN IMMEDIATE');
    d.prepare('UPDATE insight_board SET outcome=?, outcome_at=?, updated_at=? WHERE id=? AND actor=?')
      .run(r.record.outcome, r.record.outcomeAt, now, r.record.id, session.actor);
    if (kind) {
      // K2：成长事件幂等写入（同 actor+recordId+outcome 只落一条；task_id 存 recordId 供溯源）
      d.prepare('INSERT OR IGNORE INTO growth_events(id, actor, kind, task_id, at) VALUES (?,?,?,?,?)')
        .run(growthEventIdOf(session.actor, r.record.id, r.record.outcome), session.actor, kind, r.record.id, now);
    }
    d.exec('COMMIT');
  } catch (e) {
    try { d.exec('ROLLBACK'); } catch (_) {}
    return Response.json(errorBody('demo.storage_error', '写入失败，已回滚'), { status: 500 });
  }
  const back = d.prepare('SELECT * FROM insight_board WHERE id=? AND actor=?').get(r.record.id, session.actor);
  return Response.json({
    object: 'insight-outcome',
    record: projectRecord(back),
    growthEvent: kind ? { kind, idempotent: true } : null,
  }, { headers: session.headers });
}
