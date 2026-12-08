import { ownerSession } from '@/server/tomorrow/ownerRead';
import { createMessageStore, MAIN_CONVERSATION, defaultFeedbackStore, withMessageReactions, forgetUtterance } from '@/server/tomorrow/application/messages';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';

export const dynamic = 'force-dynamic';

function integerParam(params, key) {
  if (!params.has(key)) return undefined;
  const raw = params.get(key);
  return /^\d{1,15}$/.test(raw) ? Number(raw) : NaN;
}

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const params = new URL(request.url).searchParams;
  const conversationId = params.get('conversationId') ?? MAIN_CONVERSATION;
  let result = createMessageStore().list({
    actor: session.actor,
    conversationId,
    cursor: params.get('cursor') ?? undefined,
    since: integerParam(params, 'since'),
    until: integerParam(params, 'until'),
    limit: integerParam(params, 'limit'),
    missing: params.getAll('missing').flatMap((value) => value.split(',')),
  });
  if (result.ok && params.get('includeReactions') === '1') {
    result = withMessageReactions(result, defaultFeedbackStore().fresh(), session.actor, conversationId);
  }
  return Response.json(result, {
    headers: session.headers,
    status: result.ok ? 200 : result.code === 'messages.storage_error' ? 503 : 400,
  });
}

// 聊天里「删除这条」：按原文删这人说过的这句话（见 application/messages.js forgetUtterance）
export async function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const text = parsed.body.text;
  if (typeof text !== 'string' || !text.trim()) return Response.json({ ok: false, code: 'messages.invalid_input', message: '要删的原话不能为空' }, { status: 400, headers: session.headers });
  const result = forgetUtterance(session.actor, text);
  return Response.json(result, { headers: session.headers, status: result.ok ? 200 : result.code === 'messages.storage_error' ? 503 : 400 });
}
