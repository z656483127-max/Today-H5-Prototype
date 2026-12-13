import { Button, Fieldset, Input, Modal, Select } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useState } from 'react';
import { api, useResource } from './api';
import { Badges, dueText, titleOf } from './TaskCards';
import { Result } from './Shared';

const actions = { complete: '完成任务', defer: '延后任务', restore: '恢复待办', cancel: '取消任务', recover: '恢复计划' };
const transitions = { pending: ['complete', 'defer', 'cancel'], deferred: ['restore', 'cancel'], done: ['restore'] };
const split = text => [...new Set(text.split(/[,，]/).map(s => s.trim()).filter(Boolean))];

function Organization({ task, save }) {
  const projects = useResource('projects');
  const tasks = useResource('tasks?limit=50');
  const { projectId = null, parentId = null, priority = null, tags = [], dependsOn = [] } = task;
  function submit(e) {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    const patch = {};
    for (const [key, value] of Object.entries({ projectId, parentId, priority, tags, dependsOn })) {
      const next = Array.isArray(value) ? split(fields.get(key)) : fields.get(key).trim() || null;
      if (JSON.stringify(next) !== JSON.stringify(value)) patch[key] = next;
    }
    if (Object.keys(patch).length) save('PATCH', patch);
  }
  const options = projects.data?.items || [];
  return <details><summary>整理任务</summary>
    <form className="tm-stack" onSubmit={submit}>
      <Select label="优先级" name="priority" defaultValue={priority || ''}>
        <option value="">无</option><option value="high">高</option><option value="med">中</option><option value="low">低</option>
      </Select>
      <Select label="所属项目" name="projectId" defaultValue={projectId || ''}>
        <option value="">无项目</option>
        {projectId && !options.some(p => p.id === projectId) && <option value={projectId}>{projectId}</option>}
        {options.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </Select>
      {projects.error && <p role="alert">{projects.error}</p>}
      <Input label="标签（逗号分隔）" name="tags" defaultValue={tags.join('，')}/>
      <Input label="父任务 ID" name="parentId" defaultValue={parentId || ''} list="task-options"/>
      <datalist id="task-options">{tasks.data?.items.filter(t => t.id !== task.id).map(t =>
        <option key={t.id} value={t.id}>{t.title}</option>)}</datalist>
      <Input label="依赖任务 ID（逗号分隔）" name="dependsOn" defaultValue={dependsOn.join('，')}/>
      <details><summary>查找任务 ID</summary><Result resource={tasks}>{data =>
        data.items.filter(t => t.id !== task.id).map(t => <p key={t.id}>{t.title} · {t.id}</p>)}</Result></details>
      <Button type="submit">保存组织信息</Button>
    </form>
  </details>;
}

export default function TaskDetail({ id, close, refresh, prepareTask, reschedule }) {
  const ask = useDialog();
  const path = 'tasks/' + encodeURIComponent(id);
  const resource = useResource(path);
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const [pending, confirmAction] = useState(null);
  const [link, setLink] = useState(null);
  async function run(work) {
    if (busy) return;
    lock(true);
    fail('');
    try { await work(); }
    catch (e) {
      if ([404, 409].includes(e.status)) refresh(e.message + '，已刷新任务列表');
      else fail(e.message);
    } finally { lock(false); }
  }
  function save(method, body) {
    return run(async () => {
      await api(path, method, body);
      refresh(method === 'DELETE' ? '任务已删除' : '任务已更新');
    });
  }
  const endpoint = path + '/actions';
  function request(task, action, previous) {
    run(async () => {
      const input = previous ? { ...previous, stage: 'confirm', consent: true } :
        { action, requestId: crypto.randomUUID(), taskVersion: task.version };
      const { confirmationRequired, receipt } = await api(endpoint, 'POST', input);
      if (confirmationRequired) return confirmAction(input);
      confirmAction(null);
      if (!receipt?.id) throw Error('缺少操作回执，请刷新核对');
      const ack = { stage: 'ack', receiptId: receipt.id, taskVersion: task.version };
      if (action === 'reply' && receipt.type === 'chat.composer.fill') {
        const context = receipt.replyContext || {};
        close();
        prepareTask({ id: context.conversationId || 'main', text: '关于「' + (context.title || task.title) +
          '」（任务 ' + id + '@v' + task.version + '）：', endpoint, ack });
      } else if (action === 'open' && receipt.type === 'web.open') {
        const url = new URL(receipt.url, location.origin);
        if (!receipt.url || !['http:', 'https:'].includes(url.protocol)) throw Error('链接不可打开');
        setLink({ url, ack });
      } else throw Error('操作与回执不匹配');
    });
  }
  return <Modal title="任务详情" onClose={() => !busy && close()}>
    <Result resource={resource}>{({ task }) => {
      const available = [...(transitions[task.disposition || 'pending'] || [])];
      if (task.taskType === 'plan' && ['queued', 'running'].includes(task.status) && task.disposition !== 'cancelled') available.push('recover');
      const valid = Number.isInteger(task.version) && task.version > 0;
      return <Fieldset disabled={busy}>
        <strong className="tk-detail-title">{titleOf(task)}</strong>
        <Badges task={task}/>
        <p className="subtle">到期 {dueText(task)[0]}</p>
        {!!task.tags?.length && <p>{task.tags.join(' · ')}</p>}
        <p>{task.description}</p>
        <p>{task.result?.title || task.summary}</p>
        <ol>{task.result?.items?.map((item, i) => <li key={i}>{[item.what, item.when, item.who].filter(Boolean).join(' · ')}</li>)}</ol>
        {task.card?.elements?.conclusion && <p>{task.card.elements.conclusion}</p>}
        <div className="tm-actions">{available.map(action => <Button key={action} disabled={!valid} onClick={async () => {
          if (action === 'cancel' && !await ask('取消后无法恢复，确认取消任务？', { danger: true })) return;
          save('POST', { action, expectedVersion: task.version });
        }}>{actions[action]}</Button>)}</div>
        {valid && available.includes('cancel') && <Button tone="quiet" onClick={() => reschedule(task)}>改时间</Button>}
        {!valid && <p>缺少权威版本，暂不可处置。</p>}
        {task.card?.elements?.actions?.filter(a => a.enabled && ['open', 'reply'].includes(a.id)).map(a =>
          <Button key={a.id} disabled={!valid || !!pending || !!link} onClick={() => request(task, a.id)}>{a.label}</Button>)}
        {pending && <div className="tm-actions">
          <Button onClick={() => request(task, pending.action, pending)}>确认{pending.action === 'open' ? '打开来源' : '回应任务'}</Button>
          <Button tone="quiet" onClick={() => confirmAction(null)}>放弃操作</Button>
        </div>}
        {link && <Button onClick={() => run(async () => {
          const popup = window.open('about:blank', '_blank');
          if (popup) { popup.opener = null; popup.location.replace(link.url.href); }
          setLink(null);
          await api(endpoint, 'POST', { ...link.ack, outcome: popup ? 'opened' : 'blocked' });
          if (!popup) fail('浏览器拦截了新窗口');
        })}>访问 {link.url.hostname}</Button>}
        <Organization task={task} save={save}/>
        <a href={'/tomorrow.html?tab=tasks&taskId=' + encodeURIComponent(task.id)}>经典版详情 →</a>
        <Button tone="quiet" onClick={async () => await ask('永久删除「' + titleOf(task) + '」？', { danger: true }) && save('DELETE')}>删除任务</Button>
      </Fieldset>;
    }}</Result>
    {error && <p role="alert">{error}</p>}
  </Modal>;
}
