import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/authn/ownerStore';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { createSuppressionStore, isRuleActive, SUPPRESSION_SCOPES } from '@/server/tomorrow/suppression';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { topicKey, topicTextOfTask } from '@/server/tomorrow/feedbackShadow';
import { recordTabooMoved } from '@/server/tomorrow/events/ingest';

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

function taskTitle(taskId, actor) {
  const t = storeForOwner(actor).tasks.get(taskId);
  if (!t) return String(taskId || '');
  return String(t.name || (t.result && t.result.title) || t.id || '');
}

// 唯一去重口径：muted + active suppression → 合并条目（键集交集合并，source 拼接）。
// 键：task:<taskId> / topic:<topicKey> / global。
export function mergedTabooEntries(actor) {
  const items = [];
  const keyToIndex = new Map();
  const merge = (item, keys) => {
    let idx = -1;
    for (const k of keys) if (keyToIndex.has(k)) { idx = keyToIndex.get(k); break; }
    if (idx >= 0) {
      const base = items[idx];
      for (const k of keys) if (!keyToIndex.has(k)) keyToIndex.set(k, idx);
      if (item.source && !base.source.includes(item.source)) base.source = base.source + ' · ' + item.source;
      return;
    }
    const i = items.length;
    items.push(item);
    for (const k of keys) keyToIndex.set(k, i);
  };
  // 来源一：禁提任务（listTaskStates 为扁平记录数组，取 state==='muted'）
  try {
    const states = defaultFeedbackStore().listTaskStates({ actor });
    for (const rec of (Array.isArray(states) ? states : [])) {
      if (!rec || rec.state !== 'muted') continue;
      const taskId = String(rec.taskId || '');
      const title = taskTitle(rec.taskId, actor);
      const t = storeForOwner(actor).tasks.get(taskId);
      const keys = ['task:' + taskId];
      const tk = topicKey(topicTextOfTask(t || { id: taskId, name: title }) || title);
      if (tk) keys.push('topic:' + tk);
      merge({ id: 'muted-' + taskId, text: title, source: '你在任务上点了不再提醒', at: rec.updatedAt || '' }, keys);
    }
  } catch { /* 状态文件损坏时不伪造 */ }
  // 来源二：屏蔽链规则（仅 active）
  try {
    const all = createSuppressionStore().list(actor, { includeRevoked: true });
    for (const rule of (all && Array.isArray(all.rules) ? all.rules : [])) {
      if (!isRuleActive(rule)) continue;
      const scopeLabel = { task: '单任务', theme: '同主题', global: '全局' }[rule.scope] || rule.scope;
      const text = rule.scope === 'task'
        ? taskTitle(rule.taskId, actor)
        : String(rule.topic || rule.taskId || rule.reason || '');
      const keys = rule.scope === 'task'
        ? ['task:' + String(rule.taskId || '')]
        : (rule.scope === 'theme'
          ? ['topic:' + topicKey(String(rule.topic || ''))]
          : ['global']);
      merge({
        id: String(rule.id || ''),
        text,
        source: '屏蔽链 · ' + scopeLabel + (rule.reason ? ' · ' + String(rule.reason) : ''),
        at: rule.createdAt || '',
      }, keys);
    }
  } catch { /* 同上 */ }
  return items;
}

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
  return NextResponse.json({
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
