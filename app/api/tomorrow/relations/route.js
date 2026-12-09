import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createRelationStore, recordRelationSaved, cascadeDelete } from '@/server/tomorrow/application/relations';
import { personEntities, originOf } from '@/server/tomorrow/memory/personEntity';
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
// KG-04 契约 v2：补 relationLabel（他的叫法，不再丢）、aliases（合并后这个人的全部叫法）、depth、source（model/rule/manual）、
// validFrom（旧的「updatedAt 冒充起始时间」在 L2 修掉：validFrom 只认边自己的事件时间，未知不编 ''）。旧七字段原样保留。
// L2 时效契约：再补 status（active/superseded/ended/suppressed）、validTo、statusText（前同事/已结束/已抑制）、former。
const TIER_MUSE = { core: 'core', peripheral: 'often', stranger: 'rare' };
const RELATION_STATE_TEXT = { active: '', superseded: '已结束', ended: '已结束', suppressed: '已抑制' };
function edgeStatusOf(e) {
  const s = e && e.status;
  return ['active', 'superseded', 'ended', 'suppressed'].includes(s) ? s : 'active';
}
function edgeStateText(e) {
  const status = edgeStatusOf(e);
  if (status === 'ended' && e && e.endedReason === 'job_change') return '前同事';
  return RELATION_STATE_TEXT[status] || '';
}
function relationsMuseItems(groups, persons = [], actor = '') {
  const aliasByEdge = new Map();
  for (const person of Array.isArray(persons) ? persons : []) {
    for (const id of person.edgeIds || []) aliasByEdge.set(id, person.aliases || []);
  }
  const items = [];
  for (const depth of Object.keys(groups || {})) {
    for (const e of (groups && Array.isArray(groups[depth]) ? groups[depth] : [])) {
      const status = edgeStatusOf(e);
      items.push({
        id: e.id || '',
        name: e.to || '',
        role: e.kind || '',
        tier: TIER_MUSE[e.depth] || e.depth || 'rare',
        last: e.updatedAt ? String(e.updatedAt) : '',
        pref: '',
        taboo: '',
        relationLabel: typeof e.label === 'string' ? e.label : '',
        aliases: aliasByEdge.get(e.id) || (e.label ? [e.label] : []),
        depth: e.depth || '',
        // 新边带 origin（model/rule/manual）；老边没有这一列，用 from 推断（我→model / actor→rule / 其余→manual）。
        source: e.origin || originOf(e, actor),
        // G-06：事件时间只认边自己的 validFrom；缺 updatedAt 的旧边/不完整边不编时间。
        validFrom: e.updatedAt && Number.isFinite(e.validFrom) ? String(e.validFrom) : '',
        validTo: Number.isFinite(e.validTo) ? String(e.validTo) : '',
        status,
        statusText: edgeStateText(e),
        former: status !== 'active',
      });
    }
  }
  return items;
}

export async function GET(request) {
  return readForOwner(request, (actor) => {
    const r = createRelationStore().grouped(actor);
    if (!r.ok) return envelope({ object: 'error', code: 'demo.' + r.code, message: r.message }, STATUS[r.code] || 500);
    const edges = Object.values(r.groups || {}).flat();
    // KG-03：同人合并是读时派生视图（存储不动）。一条边仍一行存在于 groups（导出/删除零改动），
    // persons 是"一人一行"的合并结果，前端优先用它；老响应/缓存没有 persons 时前端退回 groups。
    const persons = personEntities(edges, actor);
    return {
      object: 'list',
      rule: '关系规则版（事实/意图/动态 × 核心/周边/陌生）· 仅事实计数，不做预测',
      groups: r.groups,
      muse: relationsMuseItems(r.groups, persons, actor),
      persons,
      counts: r.counts,
      total: r.total,
    };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  const store = createRelationStore();
  let r;
  if (body.mode === 'decay') {
    r = store.decay(session.actor, { from: body.from, to: body.to, kind: body.kind, depth: body.depth, factor: body.factor });
  } else {
    // KG-04：关系页手建的边 origin=manual；「关系叫法」由用户在详情页编辑后随 POST 传上来（≤20 字，store 校验）。
    r = store.upsert(session.actor, { from: body.from, to: body.to, kind: body.kind, depth: body.depth, strength: body.strength, label: body.label, origin: 'manual' });
  }
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.' + r.code, message: r.message }, { status: STATUS[r.code] || 500 });
  // 期二埋点⑤：关系写成功 → 深档事件（尽力而为）
  if (r.edge || r.ok) { try { recordRelationSaved({ actor: session.actor, edge: r.edge || { from: body.from, to: body.to } }); } catch(_) { /* 事件丢失只丢溯源 */ } }
  return NextResponse.json(r, { status: 200 });
}

export async function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  const r = createRelationStore().revoke(session.actor, { from: body.from, to: body.to, kind: body.kind, depth: body.depth });
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.' + r.code, message: r.message }, { status: STATUS[r.code] || 500 });
  // 期三真删级联：删关系 → 反查投影 → 墓碑 + 级联 + system 事件
  const edgeId = r.removed || (body.from + '|' + body.to);
  try { cascadeDelete({ actor: session.actor, target: 'relation', targetId: edgeId }); } catch(_) { /* 级联失败不影响删除本身 */ }
  return NextResponse.json(r, { status: 200 });
}
