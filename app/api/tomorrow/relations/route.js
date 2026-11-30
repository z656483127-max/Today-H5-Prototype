import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createRelationStore } from '@/server/tomorrow/relationGraph';
import { recordRelationSaved } from '@/server/tomorrow/events/ingest';
import { cascadeDelete } from '@/server/tomorrow/events/record';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// B1b #44 关系库端点：GET 按 depth 分组返回（readForOwner，读不限流）；
// POST 建/升边（ownerWriteSession，每 actor 每端点限流；mode:'decay' 仅衰减 dynamic 边）；DELETE 撤边（可逆，重建即恢复）。
const STATUS = { invalid_input: 400, invalid_json: 400, not_found: 404, forbidden: 403, storage_error: 503 };

function envelope(result, status) {
  return NextResponse.json({ ...result }, { status });
}

// B1C 契约映射（仅返回形状映射层，不动 relationGraph 纯函数）：
// Muse 批1 形状数组 [{id,name,role,tier,last,pref,taboo}] 以 muse 字段附加（顶层保持对象，旧字段兼容）。
// name=边的对方节点；role=kind（fact/intent/dynamic）；tier 由 depth 映射（core→core / peripheral→often / stranger→rare）；
// last=updatedAt；pref/taboo 恒空串（防 Muse 渲染 undefined，规则版无偏好/禁忌数据不编）。
const TIER_MUSE = { core: 'core', peripheral: 'often', stranger: 'rare' };
function relationsMuseItems(groups) {
  const items = [];
  for (const depth of Object.keys(groups || {})) {
    for (const e of (groups && Array.isArray(groups[depth]) ? groups[depth] : [])) {
      items.push({
        id: e.id || '',
        name: e.to || '',
        role: e.kind || '',
        tier: TIER_MUSE[e.depth] || e.depth || 'rare',
        last: e.updatedAt ? String(e.updatedAt) : '',
        pref: '',
        taboo: '',
      });
    }
  }
  return items;
}

export async function GET(request) {
  return readForOwner(request, (actor) => {
    const r = createRelationStore().grouped(actor);
    if (!r.ok) return envelope({ object: 'error', code: 'demo.' + r.code, message: r.message }, STATUS[r.code] || 500);
    return {
      object: 'list',
      rule: '关系规则版（事实/意图/动态 × 核心/周边/陌生）· 仅事实计数，不做预测',
      groups: r.groups,
      muse: relationsMuseItems(r.groups),
      counts: r.counts,
      total: r.total,
    };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = null;
  try { body = await request.json(); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_json', message: '无效 JSON' }, { status: 400 });
  }
  const store = createRelationStore();
  let r;
  if (body.mode === 'decay') {
    r = store.decay(session.actor, { from: body.from, to: body.to, kind: body.kind, depth: body.depth, factor: body.factor });
  } else {
    r = store.upsert(session.actor, { from: body.from, to: body.to, kind: body.kind, depth: body.depth, strength: body.strength });
  }
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.' + r.code, message: r.message }, { status: STATUS[r.code] || 500 });
  // 期二埋点⑤：关系写成功 → 深档事件（尽力而为）
  if (r.edge || r.ok) { try { recordRelationSaved({ actor: session.actor, edge: r.edge || { from: body.from, to: body.to } }); } catch(_) { /* 事件丢失只丢溯源 */ } }
  return NextResponse.json(r, { status: 200 });
}

export async function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = null;
  try { body = await request.json(); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_json', message: '无效 JSON' }, { status: 400 });
  }
  const r = createRelationStore().revoke(session.actor, { from: body.from, to: body.to, kind: body.kind, depth: body.depth });
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.' + r.code, message: r.message }, { status: STATUS[r.code] || 500 });
  // 期三真删级联：删关系 → 反查投影 → 墓碑 + 级联 + system 事件
  const edgeId = r.removed || (body.from + '|' + body.to);
  try { cascadeDelete({ actor: session.actor, target: 'relation', targetId: edgeId }); } catch(_) { /* 级联失败不影响删除本身 */ }
  return NextResponse.json(r, { status: 200 });
}
