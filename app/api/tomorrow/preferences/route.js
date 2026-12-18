import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { listPrefs, upsertPref } from '@/server/tomorrow/application/preferences';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';

export const dynamic = 'force-dynamic';

export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  try {
    const store = storeForOwner(v.actor);
    const items = listPrefs(store, v.actor);
    // 附带管理快照版本/哈希：MANAGE_BYPASS=1 写偏好必须带 CAS；关态旧表来源忽略，合并视图中来自管理权威的条目
    // 在旧改/旧删时作为可选 CAS 基线（未带则以当前快照为基线）。
    // task-124：合并读/来源判定读取失败必须 fail-closed 503，不能返回可能掩盖管理偏好条目的旧表列表。
    const r = store.managementPreferences.read(v.actor);
    if (!r || !r.ok || !r.snapshot) throw new Error('preference_storage_unavailable');
    return NextResponse.json({ object: 'list', items, version: r.snapshot.version, contentHash: r.snapshot.contentHash });
  } catch {
    return NextResponse.json({ object: 'error', code: 'store.unavailable', message: '偏好暂不可读，请稍后重试' }, { status: 503 });
  }
}

// W3-A：POST 写端点接每 actor 每端点限流（GET 读不限；401/403/429 由 ownerWriteSession 统一返回）。
export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  let r;
  try {
    r = upsertPref(storeForOwner(session.actor), { id: typeof body.id === 'string' ? body.id : undefined, text: body.text, actor: session.actor,expectedVersion:body.expectedVersion,expectedHash:body.expectedHash,operationId:body.operationId });
  } catch {
    return NextResponse.json({ object: 'error', code: 'storage_error', message: '偏好存储暂不可用，请稍后重试' }, { status: 503 });
  }
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.code || (r.status === 404 ? 'demo.not_found' : 'demo.invalid_input'), message: r.error }, { status: r.status || 400 });
  return NextResponse.json({ object: 'preference', preference: r.preference, created: !!r.created, modified: !!r.modified, ...(r.snapshot ? { version: r.snapshot.version, contentHash: r.snapshot.contentHash } : {}) });
}
