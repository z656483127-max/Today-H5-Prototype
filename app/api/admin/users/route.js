import { createUser, listUsers, requireAdmin } from '../../../../server/tomorrow/application/admin.js';
import { loginClientIp } from '../../../../server/tomorrow/authn/loginLimiter.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const PRIVATE = { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' };

function denied(result) {
  return Response.json({ ok: false, code: result.code, message: result.error }, { status: result.status, headers: PRIVATE });
}

async function readJson(request) {
  try {
    const body = await request.json();
    return typeof body === 'object' && body !== null ? body : null;
  } catch {
    return null;
  }
}

export function GET(request) {
  const admin = requireAdmin(request);
  if (!admin.ok) return denied(admin);
  const params = new URL(request.url).searchParams;
  const result = listUsers({
    search: params.get('search') || '',
    page: params.get('page') ?? undefined,
    pageSize: params.get('pageSize') ?? undefined,
  });
  if (!result.ok) return denied(result);
  return Response.json(result, { headers: PRIVATE });
}

export async function POST(request) {
  const admin = requireAdmin(request);
  if (!admin.ok) return denied(admin);
  const body = await readJson(request);
  if (!body) {
    return Response.json({ ok: false, code: 'admin.invalid_input', message: '请求体须为 JSON 对象' }, { status: 400, headers: PRIVATE });
  }
  const result = await createUser({
    username: body.username,
    password: body.password,
    displayName: body.displayName,
    role: body.role,
  }, { actor: admin.ownerId, ip: loginClientIp(request) });
  if (!result.ok) return denied(result);
  return Response.json(result, { headers: PRIVATE });
}
