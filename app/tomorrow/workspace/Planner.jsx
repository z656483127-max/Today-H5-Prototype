import { lazy, Suspense, useState } from 'react';
import { Button, Card, Tabs, Toast } from '@/components/tomorrow/design';
import { useResource } from './api';
import { Empty, Result } from './Shared';

const PlannerForm = lazy(() => import('./PlannerForm'));
const sections = { events: '日程', habits: '习惯', goals: '目标' };

export default function Planner() {
  const [view, select] = useState('events');
  return <Tabs label="计划" value={view} onChange={select}
    items={Object.entries(sections).map(([key, name]) => ({
      key, name, content: <Collection kind={key} name={name}/>,
    }))}/>;
}

function detail(kind, item) {
  if (kind === 'events') return [
    new Date(item.start).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: item.allDay ? undefined : 'short' }),
    item.location,
  ].filter(Boolean).join(' · ');
  if (kind === 'habits') return (item.checkedToday ? '今日已打卡' : '今日未打卡') + ' · 连续 ' + item.streak + ' 天';
  return item.current + ' / ' + item.target + (item.unit || '');
}

function Collection({ kind, name }) {
  const resource = useResource(kind);
  const [open, toggle] = useState(false);
  const [message, notify] = useState('');
  return <>
    <Button tone="quiet" onClick={() => toggle(true)}>添加{name}</Button>
    <Result resource={resource}>{({ items }) => items.length ? items.map(item =>
      <Card key={item.id}><h3>{item.title || item.name}</h3><p>{detail(kind, item)}</p></Card>
    ) : <Empty>暂无{name}</Empty>}</Result>
    {open && <Suspense fallback={<p role="status">正在加载表单…</p>}>
      <PlannerForm kind={kind} name={name} close={() => toggle(false)} saved={() => {
        toggle(false);
        notify('已添加' + name);
        resource.reload();
      }}/>
    </Suspense>}
    <Toast message={message} onDismiss={notify}/>
  </>;
}
