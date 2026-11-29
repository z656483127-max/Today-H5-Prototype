import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import {
  SUPPRESSION_SCOPES,
  DEFAULT_TTL_MS,
  MAX_TTL_MS,
  isRuleActive,
  ruleRevocable,
  createSuppressionStore,
} from '@/server/tomorrow/suppression';

export const dynamic = 'force-dynamic';

// B1b #62 屏蔽链端点（规则版，非 user_state）：
// GET    readForOwner：规则列表（active+revoked，均可查可改可撤回）。
// POST   ownerWriteSession：建屏蔽规则 {scope,topic|taskId,reason,ttlMs?}（reason 必填；ttl 有上限，不永久）。
// PATCH  ownerWriteSession：改理由/改期（已撤回规则不可改，409）。
// DELETE ownerWriteSession：撤回（?id= 或 body.id；保留记录，不物理删除 → 可查）。
const RULE = '屏蔽链（规则版）· 可查可改可撤回；屏蔽有期（≤30 天），不替用户做永久决定';

async function jsonBody(request) {
  try {
    const b = await request.json();
    if (b && typeof b === 'object' && !Array.isArray(b)) return { ok: true, body: b };
  } catch {
    /* fallthrough */
  }
  return { ok: false };
}

function view(rule, now = Date.now) {
  return { ...rule, active: isRuleActive(rule, now), revocable: ruleRevocable(rule) };
}

export function GET(request) {
  return readForOwner(request, (actor) => {
    const s = createSuppressionStore();
    const all = s.list(actor, { includeRevoked: true });
    const rules = all.rules.map((r) => view(r));
    return {
      object: 'suppressionRules',
      rule: RULE,
      scopes: SUPPRESSION_SCOPES.map((k) => ({ key: k, label: { task: '单任务', theme: '同主题', global: '全局' }[k] })),
      defaults: { ttlMs: DEFAULT_TTL_MS, maxTtlMs: MAX_TTL_MS },
      counts: { total: rules.length, active: rules.filter((r) => r.active).length, revoked: rules.filter((r) => r.revokedAt).length },
      rules,
    };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await jsonBody(request);
  if (!parsed.ok) return NextResponse.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400, headers: session.headers });
  const r = createSuppressionStore().create({ ...parsed.body, actor: session.actor });
  if (!r.ok) return NextResponse.json(errorBody(r.error.code, r.error.message), { status: 400, headers: session.headers });
  return NextResponse.json({ object: 'suppressionRule', rule: view(r.rule), active: r.active, note: RULE }, { status: 201, headers: session.headers });
}

export async function PATCH(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await jsonBody(request);
  if (!parsed.ok) return NextResponse.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400, headers: session.headers });
  const id = typeof parsed.body.id === 'string' ? parsed.body.id.trim() : '';
  if (!id) return NextResponse.json(errorBody('demo.invalid_input', 'id 必填'), { status: 400, headers: session.headers });
  const r = createSuppressionStore().update(session.actor, id, parsed.body);
  if (!r.ok) {
    const status = r.error.code === 'suppression.not_found' ? 404 : r.error.code === 'suppression.revoked' ? 409 : 400;
    return NextResponse.json(errorBody(r.error.code, r.error.message), { status, headers: session.headers });
  }
  return NextResponse.json({ object: 'suppressionRule', rule: view(r.rule), note: RULE }, { headers: session.headers });
}

export async function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let id = '';
  try {
    id = String(new URL(request.url).searchParams.get('id') || '').trim();
  } catch {
    id = '';
  }
  if (!id) {
    const parsed = await jsonBody(request);
    if (parsed.ok && typeof parsed.body.id === 'string') id = parsed.body.id.trim();
  }
  if (!id) return NextResponse.json(errorBody('demo.invalid_input', 'id 必填（?id= 或 JSON body）'), { status: 400, headers: session.headers });
  const r = createSuppressionStore().revoke(session.actor, id);
  if (!r.ok) {
    const status = r.error.code === 'suppression.not_found' ? 404 : 400;
    return NextResponse.json(errorBody(r.error.code, r.error.message), { status, headers: session.headers });
  }
  return NextResponse.json({ object: 'suppressionRule', rule: view(r.rule), revoked: true, alreadyRevoked: !!r.alreadyRevoked, note: RULE }, { headers: session.headers });
}
