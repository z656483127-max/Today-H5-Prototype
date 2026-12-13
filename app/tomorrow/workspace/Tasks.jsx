import dynamic from 'next/dynamic';
import Reschedule from './Reschedule';
import { useState } from 'react';
import { Button, Card, Input, Tabs, Toast } from '@/components/tomorrow/design';
import { api, useResource } from './api';
import { Empty, Result } from './Shared';

const Plan = dynamic(() => import('./Plan'));
const TaskDetail = dynamic(() => import('./TaskDetail'));
const AgentTasks = dynamic(() => import('./AgentTasks'), { loading: () => <p role="status">正在加载后台任务…</p> });

function List({ items, query, open, inspect, board }) {
  const matches = items.filter(t => t.title?.toLowerCase().includes(query.trim().toLowerCase()));
  return matches.length ? matches.map(t => <Card key={t.id}>
    <details draggable={!!board} onDragStart={e => e.dataTransfer.setData('application/x-tomorrow-task', t.id)}><summary>{t.title}</summary>
      <p>{t.description || t.summary || '暂无补充说明'}</p>
      {t.dueAt != null && <p>截止于 {new Date(t.dueAt).toLocaleString('zh-CN')}</p>}
      {t.tags?.length > 0 && <p>{t.tags.join(' · ')}</p>}
      {['pending', 'deferred'].includes(t.disposition ?? 'pending') &&
        Number.isInteger(t.version) && t.version > 0 &&
        <div><Button tone="quiet" onClick={() => open(t)}>改时间</Button></div>}
      <Button tone="quiet" onClick={() => inspect(t.id)}>任务详情</Button>
      {board && <label className="tm-field">移动到<select disabled={board.busy} value={board.key}
        onChange={e => board.move(t.id, e.target.value)}>
        {board.columns.map(col => <option key={col.key} value={col.key}>{col.title}</option>)}
      </select></label>}
      <a href={'/tomorrow.html?tab=tasks&taskId=' + encodeURIComponent(t.id)}>经典版详情 →</a>
    </details>
  </Card>) : <Empty>{query ? '没有匹配的任务。' : '暂无任务。'}</Empty>;
}

export default function Tasks({ prepareTask }) {
  const [started, start] = useState(false);
  const [planning, toggle] = useState(false);
  const [revision, refresh] = useState(0);
  const [query, search] = useState('');
  const [view, select] = useState('list');
  return <>
    <Button tone="quiet" aria-expanded={planning} onClick={() => { start(true); toggle(!planning); }}>整理计划</Button>
    {started && <div hidden={!planning}><Plan refresh={() => { refresh(n => n + 1); search(''); select('list'); }}/></div>}
    {view !== 'agent' && <Input label="搜索任务" type="search" value={query} onChange={e => search(e.target.value)} />}
    <Tabs label="任务视图" value={view} onChange={select} items={[
      { key: 'list', name: '最近 50 条', content: <Recent key={revision} prepareTask={prepareTask} query={query}/> },
      { key: 'board', name: '项目看板', content: <Board prepareTask={prepareTask} query={query}/> },
      { key: 'agent', name: '后台任务', content: <AgentTasks prepareTask={prepareTask}/> },
    ]}/>
  </>;
}

function Recent({ query, prepareTask }) {
  const resource = useResource('tasks?limit=50');
  return <TaskView prepareTask={prepareTask} resource={resource}>{(data, open, inspect) =>
    <List inspect={inspect} items={data.items} query={query} open={open}/>}</TaskView>;
}

function TaskView({ resource, children, prepareTask }) {
  const [detail, inspect] = useState(null);
  const [task, open] = useState(null);
  const [message, notify] = useState('');
  function refresh(text) {
    inspect(null);
    open(null);
    notify(text);
    resource.reload();
  }
  return <>
    <Result resource={resource}>{data => children(data, open, inspect)}</Result>
    {detail && <TaskDetail id={detail} prepareTask={prepareTask} close={() => inspect(null)} refresh={refresh}/>}
    {task && <Reschedule task={task} close={() => open(null)} refresh={refresh}/>}
    <Toast message={message} onDismiss={notify}/>
  </>;
}

function Board({ query, prepareTask }) {
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  async function move(id, boardStatus) {
    if (busy) return;
    lock(true);
    fail('');
    try {
      await api('tasks/' + encodeURIComponent(id), 'PATCH', { boardStatus });
      resource.reload();
    } catch (e) { fail(e.message); }
    finally { lock(false); }
  }
  const [project, select] = useState('');
  const resource = useResource('tasks/board' + (project ? '?projectId=' + encodeURIComponent(project) : ''));
  return <TaskView prepareTask={prepareTask} resource={resource}>{({ columns, projects }, open, inspect) => <>
    {error && <p role="alert">{error}</p>}
    <select aria-label="项目" value={project} onChange={e => select(e.target.value)}>
      <option value="">全部项目</option>
      {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
    <div className="tm-columns board">{columns.map(col => <section key={col.key} onDragOver={e => e.preventDefault()} onDrop={e => {
        e.preventDefault();
        const id = e.dataTransfer.getData('application/x-tomorrow-task');
        if (columns.some(c => c.key !== col.key && c.items.some(t => t.id === id))) move(id, col.key);
      }}>
      <h2>{col.title}</h2><List inspect={inspect} board={{ key: col.key, columns, busy, move }} open={open} items={col.items} query={query}/>
    </section>)}</div>
  </>}</TaskView>;
}
