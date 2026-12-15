import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { lazy, Suspense, useState } from 'react';
import { Button, Card, Tabs, Toast } from '@/components/tomorrow/design';
import { api, useResource } from './api';
import { Empty, Result } from './Shared';

const PlannerForm = lazy(() => import('./PlannerForm'));
const Reviews = lazy(() => import('./Reviews'));
const sections = { events: '日程', habits: '习惯', goals: '目标', projects: '项目', reviews: '复盘统计' };

export default function Planner({ initial = 'events' }) {
  const [view, select] = useState(initial);
  return <Tabs label="计划" value={view} onChange={select}
    items={Object.entries(sections).map(([key, name]) => ({
      key, name, content: key === 'reviews'
        ? <Suspense fallback={<p role="status">加载统计…</p>}><Reviews/></Suspense>
        : <Collection key={key} kind={key} name={name}/>,
    }))}/>;
}

function detail(kind, item) {
  if (kind === 'events') {
    const format = value => new Date(value).toLocaleString('zh-CN', item.allDay
      ? { dateStyle: 'medium', timeZone: 'Asia/Shanghai' } : { dateStyle: 'medium', timeStyle: 'short' });
    return [format(item.start), item.end && format(item.end), item.allDay && '全天',
      item.recurring && '重复日程', item.location].filter(Boolean).join(' · ');
  }
  if (kind === 'habits') return (item.frequency === 'weekly' ? '每周' : '每天') + ' · 连续 ' + item.streak + ' 天';
  if (kind === 'projects') return (item.status === 'archived' ? '已归档' : '进行中') + ' · ' + item.taskCount + ' 项任务';
  return item.current + ' / ' + item.target + (item.unit || '') + (item.deadline ? ' · 截止 ' + item.deadline : '');
}

function Collection({ kind, name }) {
  const ask = useDialog();
  const resource = useResource(kind);
  const [editor, edit] = useState(null);
  const [message, notify] = useState('');
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  function saved(text) {
    edit(null);
    fail('');
    notify(text);
    resource.reload();
  }
  async function write(item, method, body, text, suffix = '') {
    if (busy) return;
    lock(true);
    fail('');
    try {
      await api(kind + '/' + encodeURIComponent(item.id) + suffix, method, body);
      saved(text);
    } catch (err) { fail(err.message); }
    finally { lock(false); }
  }
  async function remove(item) {
    const warning = { habits: '所有打卡记录也将删除。', projects: '任务将保留并移出项目。',
      events: item.recurring ? '将删除整个重复系列。' : '' };
    if (await ask('删除「' + (item.title || item.name) + '」？' + (warning[kind] || ''), { danger: true })) {
      write(item, 'DELETE', undefined, '已删除' + name);
    }
  }
  return <>
    <Button disabled={busy} tone="quiet" onClick={() => edit({})}>添加{name}</Button>
    {error && <p role="alert">{error}</p>}
    <Result resource={resource}>{({ items, today }) => items.length ? items.map(item =>
      <Card key={item.id} aria-label={item.title || item.name}>
        <h3>{item.title || item.name}</h3><p>{detail(kind, item)}</p>
        {kind === 'goals' && <progress aria-label={item.name} value={item.current} max={item.target}/>}
        <div className="tm-actions">
          {kind === 'habits' && <Button disabled={busy || !today} onClick={() => item.checkedToday
            ? write(item, 'DELETE', undefined, '已撤销打卡', '/checkin?day=' + encodeURIComponent(today))
            : write(item, 'POST', { day: today }, '打卡成功', '/checkin')}>
            {item.checkedToday ? '撤销打卡' : '今日打卡'}</Button>}
          {kind === 'projects' && <Button disabled={busy} onClick={() => write(item, 'PATCH',
            { status: item.status === 'archived' ? 'active' : 'archived' }, '项目状态已更新')}>
            {item.status === 'archived' ? '恢复项目' : '归档项目'}</Button>}
          <Button disabled={busy} tone="quiet" onClick={() => edit(item)}>编辑{name}</Button>
          <Button disabled={busy} tone="quiet" onClick={() => remove(item)}>删除{name}</Button>
        </div>
      </Card>
    ) : <Empty>暂无{name}</Empty>}</Result>
    {editor && <Suspense fallback={<p role="status">正在加载表单…</p>}>
      <PlannerForm kind={kind} name={name} item={editor} close={() => edit(null)}
        saved={result => saved((editor.id ? '已更新' : '已添加') + name + (result.conflict ? '，与其他日程时间冲突' : ''))}/>
    </Suspense>}
    <Toast message={message} onDismiss={notify}/>
  </>;
}
