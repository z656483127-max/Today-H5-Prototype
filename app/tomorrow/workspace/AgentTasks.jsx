import { Empty, RequestState } from './Shared';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useEffect, useRef, useState } from 'react';
import { Button, Card, Input } from '@/components/tomorrow/design';
import { api } from './api';

const labels = {
  queued: '排队中', planning: '规划中', running: '进行中', pending_user_answer: '等你回答',
  succeeded: '已完成', failed: '失败', cancelled: '已停止',
};
const active = task => ['queued', 'planning', 'running', 'pending_user_answer'].includes(task.status);

function Progress({ task, stop, busy, answer }) {
  const { name, status, result, question, steps = [] } = task;
  return <Card>
    <strong>{name}</strong>
    <p className="subtle">{labels[status] || '状态未知'} · {new Date(task.updatedAt).toLocaleString('zh-CN')}</p>
    {task.brief && <p>{task.brief}</p>}
    {steps.length > 0 && <details>
      <summary>执行记录 · {steps.at(-1).text}</summary>
      <ol>{steps.map((step, i) => <li key={i}>{step.text}</li>)}</ol>
    </details>}
    {status === 'pending_user_answer' && question && <>
      <p>{question.text}</p>
      {question.options?.length > 0 && <p>{question.options.join(' / ')}</p>}
      {answer && task.conversationId && <Button disabled={busy} onClick={() => answer({
        id: task.conversationId, text: '回复后台任务「' + name + '」的问题：',
      })}>去原对话回答</Button>}
    </>}
    {result?.summary && <p>{result.summary}</p>}
    {result?.report && <details><summary>查看报告</summary>
      <p className="tm-pre">{result.report}</p>
      {result.sources?.map(({ url, title }, i) => /^https?:\/\//i.test(url) &&
        <p key={i}><a href={url} target="_blank" rel="noopener noreferrer">{title || url}</a></p>)}
    </details>}
    {task.error?.message && <p>{task.error.message}</p>}
    {active(task) && <Button tone="quiet" disabled={busy} onClick={() => stop(task)}>停止任务</Button>}
  </Card>;
}

export default function AgentTasks({ prepareTask }) {
  const ask = useDialog();
  const [list, setList] = useState(null);
  const [error, fail] = useState('');
  const [notice, notify] = useState('');
  const [busy, lock] = useState(false);
  const [brief, edit] = useState('');
  const [revision, refresh] = useState(0);
  const write = useRef(null);
  const reload = () => refresh(n => n + 1);
  const polling = list?.items.some(active);
  useEffect(() => () => write.current?.abort(), []);
  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    let timer;
    let repeat = false;
    function visibility() {
      if (!document.hidden) reload();
    }
    document.addEventListener('visibilitychange', visibility);
    async function read() {
      try {
        const data = await api('agent-tasks', 'GET', undefined, controller.signal);
        if (controller.signal.aborted || write.current) return;
        if (!Array.isArray(data.items)) throw Error('任务列表暂不可用');
        repeat = data.items.some(active);
        setList(data);
        fail('');
      } catch (e) {
        if (!controller.signal.aborted) fail(e.message);
      } finally {
        if (!controller.signal.aborted && repeat) timer = setTimeout(visibility, 15000);
      }
    }
    if (!document.hidden) read();
    return () => {
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [busy, revision]);

  async function stop(task) {
    if (write.current || !await ask('确定停止「' + task.name + '」？', { danger: true })) return;
    const controller = new AbortController();
    write.current = controller;
    lock(true);
    notify('');
    try {
      const data = await api('agent-tasks', 'POST', { action: 'stop', taskId: task.taskId }, controller.signal);
      setList(prev => ({ ...prev, items: prev.items.map(t => t.taskId === task.taskId ? data.task : t) }));
      notify('已停止任务');
    } catch (e) {
      notify([404, 409].includes(e.status) ? '任务状态已变化，正在重新读取列表。' : '停止未确认，请核对状态。' + e.message);
    } finally {
      write.current = null;
      lock(false);
      reload();
    }
  }

  return <div className="tm-stack">
    <div className="tm-actions">
      <span className="subtle">最近 20 条{polling && !error && ' · 每 15 秒刷新'}</span>
      <Button tone="quiet" disabled={busy} onClick={reload}>刷新列表</Button>
    </div>
    <RequestState busy={busy || (!list && !error)} fallback={busy ? '正在停止任务…' : '正在读取任务…'}
      error={error && (error + (list ? ' 当前显示上次读取的记录。' : ''))}
      retry={!list ? reload : undefined} notice={notice}/>
    {list && (list.enabled ? <Card>
      <Input label="任务要求" maxLength={1500} value={brief} onChange={e => edit(e.target.value)}/>
      <p className="subtle">在主对话确认发送，由助手判断是否派发。</p>
      <Button disabled={busy || !brief.trim()} onClick={() => prepareTask({
        id: 'main', text: '请新建后台任务：' + brief.trim(),
      })}>新建后台任务</Button>
    </Card> : <p>后台任务未开启，仍可查看历史记录。</p>)}
    {list?.items.length === 0 && <Empty>暂无后台任务。</Empty>}
    {list?.items.map(task => <Progress key={task.taskId} task={task} busy={busy} stop={stop}
      answer={list.enabled && prepareTask}/>)}
  </div>;
}
