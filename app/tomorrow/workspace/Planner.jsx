import { useState } from 'react';
import { Button, Card, Input, Modal, Tabs, Toast } from '@/components/tomorrow/design';
import { api, useResource } from './api';
import { Empty, Result } from './Shared';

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
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const [message, notify] = useState('');
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    const data = Object.fromEntries(new FormData(e.currentTarget));
    lock(true);
    fail('');
    try {
      if (kind === 'events') data.start = new Date(data.start).toISOString();
      if (kind === 'goals') data.target = Number(data.target);
      await api(kind, 'POST', data);
      toggle(false);
      notify('已添加' + name);
      resource.reload();
    } catch (err) { fail(err.message); }
    finally { lock(false); }
  }
  return <>
    <Button tone="quiet" onClick={() => { fail(''); toggle(true); }}>添加{name}</Button>
    <Result resource={resource}>{({ items }) => items.length ? items.map(item =>
      <Card key={item.id}><h3>{item.title || item.name}</h3><p>{detail(kind, item)}</p></Card>
    ) : <Empty>暂无{name}</Empty>}</Result>
    {open && <Modal title={'添加' + name} onClose={() => !busy && toggle(false)}>
      <form className="tm-stack" onSubmit={save}>
        <Input label={name + '名称'} name={kind === 'events' ? 'title' : 'name'} required maxLength={40}/>
        {kind === 'events' && <Input label="开始时间" type="datetime-local" name="start" required/>}
        {kind === 'habits' && <select aria-label="频率" name="frequency">
          <option value="daily">每天</option><option value="weekly">每周</option>
        </select>}
        {kind === 'goals' && <Input label="目标值" type="number" min="1" name="target" required/>}
        {error && <p role="alert">{error}</p>}
        <Button type="submit" disabled={busy}>保存</Button>
      </form>
    </Modal>}
    <Toast message={message} onDismiss={notify}/>
  </>;
}
