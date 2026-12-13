import dynamic from 'next/dynamic';
import Reschedule from './Reschedule';
import { useState } from 'react';
import { Button, Card, Input, Tabs, Toast } from '@/components/tomorrow/design';
import { useResource } from './api';
import { Empty, Result } from './Shared';

const AgentTasks = dynamic(() => import('./AgentTasks'), { loading: () => <p role="status">正在加载后台任务…</p> });

function List({ items, query, open }) {
  const matches = items.filter(t => t.title?.toLowerCase().includes(query.trim().toLowerCase()));
  return matches.length ? matches.map(t => <Card key={t.id}>
    <details><summary>{t.title}</summary>
      <p>{t.description || t.summary || '暂无补充说明'}</p>
      {t.dueAt != null && <p>截止于 {new Date(t.dueAt).toLocaleString('zh-CN')}</p>}
      {t.tags?.length > 0 && <p>{t.tags.join(' · ')}</p>}
      {['pending', 'deferred'].includes(t.disposition ?? 'pending') &&
        Number.isInteger(t.version) && t.version > 0 &&
        <div><Button tone="quiet" onClick={() => open(t)}>改时间</Button></div>}
      <a href={'/tomorrow.html?tab=tasks&taskId=' + encodeURIComponent(t.id)}>经典版详情 →</a>
    </details>
  </Card>) : <Empty>{query ? '没有匹配的任务。' : '暂无任务。'}</Empty>;
}

export default function Tasks({ prepareTask }) {
  const [query, search] = useState('');
  const [view, select] = useState('list');
  return <>
    {view !== 'agent' && <Input label="搜索任务" type="search" value={query} onChange={e => search(e.target.value)} />}
    <Tabs label="任务视图" value={view} onChange={select} items={[
      { key: 'list', name: '最近 50 条', content: <Recent query={query}/> },
      { key: 'board', name: '项目看板', content: <Board query={query}/> },
      { key: 'agent', name: '后台任务', content: <AgentTasks prepareTask={prepareTask}/> },
    ]}/>
  </>;
}

function Recent({ query }) {
  const resource = useResource('tasks?limit=50');
  return <TaskView resource={resource}>{(data, open) =>
    <List items={data.items} query={query} open={open}/>}</TaskView>;
}

function TaskView({ resource, children }) {
  const [task, open] = useState(null);
  const [message, notify] = useState('');
  function refresh(text) {
    open(null);
    notify(text);
    resource.reload();
  }
  return <>
    <Result resource={resource}>{data => children(data, open)}</Result>
    {task && <Reschedule task={task} close={() => open(null)} refresh={refresh}/>}
    <Toast message={message} onDismiss={notify}/>
  </>;
}

function Board({ query }) {
  const [project, select] = useState('');
  const resource = useResource('tasks/board' + (project ? '?projectId=' + encodeURIComponent(project) : ''));
  return <TaskView resource={resource}>{({ columns, projects }, open) => <>
    <select aria-label="项目" value={project} onChange={e => select(e.target.value)}>
      <option value="">全部项目</option>
      {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
    <div className="tm-columns board">{columns.map(col => <section key={col.key}>
      <h2>{col.title}</h2><List open={open} items={col.items} query={query}/>
    </section>)}</div>
  </>}</TaskView>;
}
