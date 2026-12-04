import {requireMemoryEdit} from '@/server/tomorrow/application/memory';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createMemoryStore } from '@/server/tomorrow/memory';
import { refresh } from '@/server/tomorrow/memoryRefresh';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// B3 #48 记忆刷新（手动单条）：POST /api/tomorrow/memory/[id]/refresh。
// 复用 B2 #48 持续刷新的 refresh 纯函数（既有 CAS：version 乐观锁；陈旧版本 409）：
//   新证据 → source 追加「[刷新] note」、lastRefreshedAt 更新、version+1；taboo 保持 taboo。
// 规则版口径：无真实模型重推 → changed 恒 false（内容不被重新推导）。
const STATUS = { invalid_input: 400, not_found: 404, forbidden: 403, conflict: 409, storage_error: 503 };
const RULE = '记忆刷新（规则版）· 无模型重推：新证据追加置信 note、lastRefreshedAt 更新（changed:false）';

export async function POST(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const denied=requireMemoryEdit(session.actor);if(denied)return Response.json(denied,{status:denied.status});
  const id = (await params).id;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  const r = refresh(createMemoryStore(), session.actor, id, body.version, { evidence: body.evidence });
  if (!r.ok) {
    return Response.json(errorBody('demo.' + r.code, r.message), { status: STATUS[r.code] || 400 });
  }
  return Response.json({
    ok: true,
    object: 'memory-refresh',
    fact: r.fact,
    changed: false,
    rule: RULE,
  }, { headers: session.headers });
}
