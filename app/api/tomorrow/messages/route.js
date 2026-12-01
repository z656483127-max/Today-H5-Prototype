import { ownerSession } from '@/server/tomorrow/ownerRead';
import { createMessageStore, MAIN_CONVERSATION } from '@/server/tomorrow/messageStore';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { withMessageReactions } from '@/server/tomorrow/messageReactions';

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
