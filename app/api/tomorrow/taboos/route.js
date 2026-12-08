import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { recordCommandTurn } from '@/server/tomorrow/application/messages';
import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { mergedTabooEntries } from '@/server/tomorrow/application/taboos';
import { defaultFeedbackStore, createSuppressionStore, recordTabooMoved } from '@/server/tomorrow/application/taboosAdmin';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// B2C taboos 端点（Muse 批2 模块 4：禁忌名单，三处同源读口）：
//   GET    readForOwner → Muse 形状数组 [{id,text,source,at}]（空数组=合法，不是错误）。
//          合并两来源：taskStates.muted（任务不再提醒）+ suppression 规则（屏蔽链，仅 active）。
//   POST   ownerWriteSession {text,source} → 写回走既有 suppression 机制（建 theme 屏蔽规则，reason=source）。
//   DELETE ownerWriteSession ?id= → 恢复：muted-* 前缀走 taskStates 改 pending；其余走 suppression revoke。
// 一切可撤回（红线）：记忆不删除只转禁忌；禁忌也可恢复。
// FIX3-B2C 去重收口：按 topicKey 归一去重——muted 任务与同主题 theme-scope 规则合并一条（键集交集合并，source 合并）；
//   mergedTabooEntries 为唯一去重口径，profile 的 tabooCount 复用本函数（跨文件一致）。
// D2：重复 DELETE 返回 alreadyRevoked 语义标注（与 /suppression 一致）。

export { mergedTabooEntries };

function listTaboos(actor) {
  return mergedTabooEntries(actor);
}

export function GET(request) {
  return readForOwner(request, (actor) => listTaboos(actor));
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const source = typeof body.source === 'string' ? body.source.trim() : '';
  if (!text) return NextResponse.json(errorBody('demo.invalid_input', 'text 不能为空'), { status: 400 });
  const r = createSuppressionStore().create({
    actor: session.actor,
    scope: 'theme',
    topic: text.slice(0, 120),
    reason: (source || '来自禁忌新增').slice(0, 200),
  });
  if (!r.ok) return NextResponse.json(errorBody('demo.invalid_input', r.error || r.message || '创建失败'), { status: 400 });
  const rule = r.rule;
  // 期一埋点③：建屏蔽规则 → 深档事件（channel=taboo，supersedes 指向同文本 memory 事件）
  try { recordTabooMoved({ actor: session.actor, fact: { text: text.slice(0, 120), domain: null } }); } catch(_) { /* 事件丢失只丢溯源 */ }
  // 「X 别再提了」指令轮落进会话账本（DSH 审计 ⑥）
  const turnRecorded = body.turn ? !!recordCommandTurn(session.actor, body.turn,
    '好，「' + text.slice(0, 120) + '」转进禁忌区了——不删除，只是以后不拿它打扰你；想恢复，去记忆页点「恢复提醒」。')?.ok : undefined;
  return NextResponse.json({
    ...(turnRecorded === undefined ? {} : { turnRecorded }),
    object: 'taboo-created',
    item: {
      id: String(rule.id || ''),
      text: String(rule.topic || ''),
      source: '屏蔽链 · 同主题' + (rule.reason ? ' · ' + String(rule.reason) : ''),
      at: rule.createdAt || '',
    },
  }, { headers: session.headers });
}

export async function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const id = String(new URL(request.url).searchParams.get('id') || '').trim();
  if (!id) return NextResponse.json(errorBody('demo.invalid_input', '缺 id'), { status: 400 });
  if (id.startsWith('muted-')) {
    // 恢复禁提任务：taskStates → pending；D2 重复删除 → alreadyRevoked 标注（与 /suppression 一致）
    const taskId = id.slice('muted-'.length);
    let rec = null;
    try {
      const states = defaultFeedbackStore().listTaskStates({ actor: session.actor });
      rec = (Array.isArray(states) ? states : []).find((r) => r && r.taskId === taskId);
    } catch { rec = null; }
    if (!rec || rec.state !== 'muted') {
      return NextResponse.json({ object: 'taboo-restored', id, alreadyRevoked: true, path: 'taskStates.pending' }, { headers: session.headers });
    }
    const r = defaultFeedbackStore().restoreTaskState({ taskId, actor: session.actor });
    if (!r.ok) return NextResponse.json(errorBody('demo.not_found', '任务状态不存在或已恢复'), { status: 404 });
    return NextResponse.json({ object: 'taboo-restored', id, path: 'taskStates.pending' }, { headers: session.headers });
  }
  // 撤回屏蔽链规则（保留记录可查，一切可撤回）；重复删除 → alreadyRevoked 标注
  const r = createSuppressionStore().revoke(session.actor, id);
  if (!r.ok) return NextResponse.json(errorBody('demo.not_found', r.error || r.message || '规则不存在或已撤回'), { status: 404 });
  return NextResponse.json(
    r.alreadyRevoked
      ? { object: 'taboo-restored', id, alreadyRevoked: true, path: 'suppression.revoked' }
      : { object: 'taboo-restored', id, path: 'suppression.revoked' },
    { headers: session.headers },
  );
}
