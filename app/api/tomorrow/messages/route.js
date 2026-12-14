import { ownerSession } from '@/server/tomorrow/ownerRead';
import { createMessageStore, MAIN_CONVERSATION, defaultFeedbackStore, withMessageReactions, forgetUtterance } from '@/server/tomorrow/application/messages';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { errorBody, ERROR_CODE } from '@/server/tomorrow/errorEnvelope';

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
  if (typeof text !== 'string' || !text.trim()) return Response.json(errorBody(ERROR_CODE.INVALID_INPUT, '要删的原话不能为空'), { status: 400, headers: session.headers });
  const result = forgetUtterance(session.actor, text);
  // W2-B 统一信封：内部码 messages.* 只在应用层，路由边界归一为 demo.*。
  if (!result.ok) {
    const status = result.code === 'messages.storage_error' ? 503 : 400;
    const code = result.code === 'messages.storage_error' ? ERROR_CODE.STORAGE_ERROR : ERROR_CODE.INVALID_INPUT;
    return Response.json(errorBody(code, result.message || '请求不合法'), { status, headers: session.headers });
  }
  return Response.json(result, { headers: session.headers, status: 200 });
}
