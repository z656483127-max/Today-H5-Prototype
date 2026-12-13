import { RequestState } from './Shared';
import { Button, Card, Input, Select } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useRef, useState } from 'react';
import { api } from './api';

export default function Plan({ refresh }) {
  const ask = useDialog();
  const [text, edit] = useState('');
  const [preview, show] = useState(null);
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const [notice, tell] = useState('');
  const [stale, invalidate] = useState(false);
  const operation = useRef(null);
  const { runId, draft, draftVersion, questions } = preview || {};
  const path = 'runs/' + encodeURIComponent(runId);
  async function run(work) {
    if (busy) return;
    lock(true);
    fail('');
    tell('');
    try { await work(); }
    catch (e) {
      fail(e.message);
      if (e.status === 409 && preview) invalidate(true);
    } finally { lock(false); }
  }
  function finish(message) {
    operation.current = null;
    tell(message);
    show(null);
    invalidate(false);
    edit('');
    refresh();
  }
  function accept(data) {
    const id = data.runId || data.run?.id;
    if (data.run?.status === 'succeeded') return finish('计划已完成，请核对任务列表。');
    if (data.run?.status === 'cancelled') return finish('草稿已取消。');
    if (!id || !Array.isArray(data.draft?.items) || !Number.isInteger(data.draftVersion)) {
      throw Error(data.message || '草稿暂不可用，请重试');
    }
    show({ ...data, runId: id });
    invalidate(false);
  }
  function generate(e) {
    e.preventDefault();
    run(async () => {
      if (!operation.current) operation.current = crypto.randomUUID();
      accept(await api('plan', 'POST', { text: text.trim(), operationId: operation.current }));
    });
  }
  function clarify(e, itemIndex) {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    const value = fields.get('value').trim();
    if (!value) return;
    run(async () => accept(await api(path, 'POST', {
      action: 'clarify', itemIndex, draftVersion, revisionId: crypto.randomUUID(), [fields.get('field')]: value,
    })));
  }
  async function decide(decision) {
    if (decision === 'rejected' && !await ask('取消这份计划草稿？', { danger: true })) return;
    run(async () => {
      // cancelRun currently ignores draftVersion. Recheck before cancelling.
      if (decision === 'rejected') {
        const latest = await api(path);
        if (latest.draftVersion !== draftVersion || !['previewing', 'awaiting_confirm'].includes(latest.run?.status)) {
          accept(latest);
          fail('草稿状态已变化，未提交取消，请核对。');
          return;
        }
      }
      const result = await api('plan/confirm', 'POST', { runId, draftVersion, decision });
      if (decision === 'rejected' && result.decision === decision) return finish('草稿已取消。');
      if (!result.taskId) throw Error('未确认任务结果，请重新读取草稿。');
      finish((result.duplicate ? '已有任务' : '已生成任务') + ' · ' + (result.task?.name || result.taskId) +
        (result.siblingTaskIds?.length ? '，另有 ' + result.siblingTaskIds.length + ' 个关联任务' : ''));
    });
  }
  return <Card>
    <h2>计划草稿</h2>
    <RequestState busy={busy} error={error} notice={notice} fallback="正在处理…"/>
    {!preview ? <form className="tm-stack" onSubmit={generate}>
      <label className="tm-field">计划原文<textarea rows={3} value={text} disabled={busy} onChange={e => {
        operation.current = null;
        edit(e.target.value);
      }}/></label>
      <p className="subtle">先预览，确认后才创建任务。</p>
      <Button type="submit" disabled={busy || !text.trim()}>生成草稿</Button>
    </form> : <div className="tm-stack">
      <strong>{draft.title} · 版本 {draftVersion}</strong>
      {draft.items.map((item, i) => <details key={draftVersion + '-' + i}>
        <summary>{i + 1}. {item.what} · {item.when || '时间待定'}</summary>
        <p>{item.note}</p>
        <form className="tm-stack" onSubmit={e => clarify(e, i)}>
          <Select label="补充类型" name="field"><option value="when">时间</option><option value="note">说明</option></Select>
          <Input label="补充内容" name="value" required maxLength={200}/>
          <Button disabled={busy || stale} type="submit">更新草稿</Button>
        </form>
      </details>)}
      {questions?.length > 0 && <div>待核对<ul>{questions.map((q, i) => <li key={i}>{q}</li>)}</ul></div>}
      <Button disabled={busy} tone="quiet" onClick={() => run(async () => accept(await api(path)))}>重新读取草稿</Button>
      <div className="tm-actions">
        <Button disabled={busy || stale} onClick={() => decide('approved')}>确认创建任务</Button>
        <Button disabled={busy || stale} tone="quiet" onClick={() => decide('rejected')}>取消草稿</Button>
      </div>
    </div>}
  </Card>;
}
