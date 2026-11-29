import { store } from '@/server/store';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { boardOf, recordOutcome, projectRecord, GRID_TYPES, GRID_LAYERS, STAGE_ZONES, OUTCOMES } from '@/server/tomorrow/insightBoard';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// B2 #60 照见 12 格读口（GET，只读）+ 结局记账（POST recordOutcome）。
// 12 格只装「已发生的记录」；空态 = 暂无记录（不编造）。结局四态：对/不是/先放着/没反应。
function db() {
  store.tasks.list({ limit: 0 }); // 触发 sqlite 初始化（迁移 024/025 随之执行）
  return globalThis.__todaySqlite;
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
      counts: board.counts,
      ignored: board.ignored,
    };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body;
  try { body = await request.json(); } catch {
    return Response.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400 });
  }
  const d = db();
  const rows = d.prepare('SELECT * FROM insight_board WHERE actor=?').all(session.actor);
  const r = recordOutcome({ records: rows, recordId: typeof body.recordId === 'string' ? body.recordId : '', outcome: body.outcome });
  if (!r.ok) {
    return Response.json(errorBody(r.code === 'not_found' ? 'demo.not_found' : 'demo.invalid_input', r.message), { status: r.code === 'not_found' ? 404 : 400 });
  }
  const now = new Date().toISOString();
  d.prepare('UPDATE insight_board SET outcome=?, outcome_at=?, updated_at=? WHERE id=? AND actor=?')
    .run(r.record.outcome, r.record.outcomeAt, now, r.record.id, session.actor);
  const back = d.prepare('SELECT * FROM insight_board WHERE id=? AND actor=?').get(r.record.id, session.actor);
  return Response.json({ object: 'insight-outcome', record: projectRecord(back) }, { headers: session.headers });
}
