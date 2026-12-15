import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { Button, Input, Tabs, Toast } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { api, useResource } from './api';
import { RequestState, Result } from './Shared';
import { Board, List, ProjectDot, titleOf } from './TaskCards';
import MenuButton from './MenuButton';
import Reschedule from './Reschedule';
import TaskRoutines from './TaskRoutines';
import './tasks-classic.css';

const Plan = dynamic(() => import('./Plan'));
const TaskDetail = dynamic(() => import('./TaskDetail'));
const AgentTasks = dynamic(() => import('./AgentTasks'), { loading: () => <p role="status">正在加载后台任务…</p> });
const tools = { search: '搜索任务', plan: '整理计划', agent: '后台任务' };
const completed = { complete:'已标记完成', defer:'已延后', restore:'已恢复到待处置', cancel:'已取消任务', remove:'已删除任务' };

function preferredView() {
  try { return localStorage.getItem('tm-task-view') === 'board' ? 'board' : 'list'; }
  catch { return 'list'; }
}

export default function Tasks({ prepareTask, openMenu, tool, onHandled }) {
  const [view, select] = useState(preferredView);
  const [project, filter] = useState('');
  const [query, search] = useState('');
  const [panel, show] = useState('');
  const [started, start] = useState(false);
  const [detail, inspect] = useState(null);
  const [task, open] = useState(null);
  const [message, notify] = useState('');
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const ask = useDialog();
  const projectList = useResource('projects');
  const resource = useResource(view === 'board' ?
    'tasks/board' + (project ? '?projectId=' + encodeURIComponent(project) : '') : 'tasks?limit=50');
  const projects = (projectList.data?.items || resource.data?.projects || []).filter(p => p.status !== 'archived');

  function chooseTool(name) {
    if (name === 'plan') start(true);
    show(name);
  }
  useEffect(() => {
    if (tools[tool]) {
      chooseTool(tool);
      onHandled();
    }
  }, [tool, onHandled]);

  function switchView(next) {
    select(next);
    fail('');
    try { localStorage.setItem('tm-task-view', next); } catch {}
  }
  function refresh(text) {
    inspect(null);
    open(null);
    notify(text);
    resource.reload();
  }
  async function write(id, method, body, text) {
    if (busy) return;
    lock(true);
    fail('');
    try {
      await api('tasks/' + encodeURIComponent(id), method, body);
      refresh(text);
    } catch (e) {
      if (e.status === 409 || e.status === 404) refresh('任务已变更或不可用，正在刷新，请重新核对。');
      else fail(e.message);
    } finally { lock(false); }
  }
  async function run(t, action) {
    if (action === 'reschedule') return open({ ...t, title:titleOf(t) });
    if (action === 'cancel' && !await ask('取消后无法恢复，确认取消任务？', { danger:true })) return;
    if (action === 'remove') {
      if (await ask('永久删除「' + titleOf(t) + '」？', { danger:true })) write(t.id, 'DELETE', undefined, completed.remove);
    } else write(t.id, 'POST', { action, expectedVersion:t.version }, completed[action]);
  }
  const shared = { inspect, busy, run, query:panel === 'search' ? query : '' };
  const list = <Result resource={resource}>{data => view === 'list' ?
    <List items={data.items} project={project} {...shared}/> :
    <Board columns={data.columns} projects={projects} {...shared}
      move={(id, boardStatus) => write(id, 'PATCH', { boardStatus }, '已移动任务')}/>
  }</Result>;

  return <section className="tk-page" aria-label="任务">
    <header className="tk-heading">
      <MenuButton openMenu={openMenu}/>
      <button aria-label="任务工具" aria-expanded={!!panel} onClick={() => show(panel ? '' : 'tools')}>任务</button>
    </header>
    {panel && <div className="tm-actions">
      {Object.entries(tools).map(([name,label]) =>
        <Button key={name} tone={panel === name ? 'primary' : 'quiet'} aria-pressed={panel === name}
          onClick={() => chooseTool(panel === name ? 'tools' : name)}>{label}</Button>)}
    </div>}
    {started && <div hidden={panel !== 'plan'}><Plan refresh={() => {
      resource.reload(); search(''); filter(''); switchView('list');
    }}/></div>}
    {panel === 'search' && <Input label="搜索任务" type="search" value={query} onChange={e => search(e.target.value)}/>}
    {panel === 'agent' && <AgentTasks prepareTask={prepareTask}/>}
    <RequestState busy={busy} error={error} retry={() => { fail(''); resource.reload(); }} fallback="正在更新任务…"/>
    <div className="tk-views" hidden={panel === 'agent'}>
      <Tabs label="任务视图" value={view} onChange={switchView} items={[
        { key:'list', name:'列表', content:list },
        { key:'board', name:'看板', content:list },
      ]}/>
      <div className="tk-projects" role="group" aria-label="按项目筛选">
        {[{id:'',name:'全部项目'}, ...projects].map(p => <button key={p.id} aria-pressed={project === p.id}
          onClick={() => filter(p.id)}><ProjectDot color={p.color}/>{p.name}</button>)}
        {projectList.error && <button onClick={projectList.reload}>重新加载项目</button>}
      </div>
      <TaskRoutines/>
    </div>
    {detail && <TaskDetail id={detail} prepareTask={prepareTask} close={() => inspect(null)}
      reschedule={t => { inspect(null); run(t,'reschedule'); }} refresh={refresh}/>}
    {task && <Reschedule task={task} close={() => open(null)} refresh={refresh}/>}
    <Toast message={message} onDismiss={notify}/>
  </section>;
}
