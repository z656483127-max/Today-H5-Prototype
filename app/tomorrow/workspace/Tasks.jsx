import { useState } from 'react';
import { Card, Input, Tabs } from '@/components/tomorrow/design';
import { useResource } from './api';
import { Empty, Result } from './Shared';

function List({ items, query }) {
  const matches = items.filter(t => t.title?.toLowerCase().includes(query.trim().toLowerCase()));
  return matches.length ? matches.map(t => <Card key={t.id}>
    <details><summary>{t.title}</summary>
      <p>{t.description || t.summary || '暂无补充说明'}</p>
      {t.dueAt && <p>截止于 {new Date(t.dueAt).toLocaleString('zh-CN')}</p>}
      {t.tags?.length > 0 && <p>{t.tags.join(' · ')}</p>}
      <a href={'/tomorrow.html?tab=tasks&taskId=' + encodeURIComponent(t.id)}>打开详情与改期 →</a>
    </details>
  </Card>) : <Empty>{query ? '没有匹配的任务。' : '暂无任务。'}</Empty>;
}

export default function Tasks() {
  const [query, search] = useState('');
  const [view, select] = useState('list');
  return <>
    <Input label="搜索任务" type="search" value={query} onChange={e => search(e.target.value)} />
    <Tabs label="任务视图" value={view} onChange={select} items={[
      { key: 'list', name: '最近 50 条', content: <Recent query={query}/> },
      { key: 'board', name: '项目看板', content: <Board query={query}/> },
    ]}/>
  </>;
}

function Recent({ query }) {
  return <Result resource={useResource('tasks?limit=50')}>{data => <List items={data.items} query={query}/>}</Result>;
}

function Board({ query }) {
  const [project, select] = useState('');
  const resource = useResource('tasks/board' + (project ? '?projectId=' + encodeURIComponent(project) : ''));
  return <Result resource={resource}>{({ columns, projects }) => <>
    <select aria-label="项目" value={project} onChange={e => select(e.target.value)}>
      <option value="">全部项目</option>
      {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
    <div className="tm-columns board">{columns.map(col => <section key={col.key}>
      <h2>{col.title}</h2><List items={col.items} query={query}/>
    </section>)}</div>
  </>}</Result>;
}
