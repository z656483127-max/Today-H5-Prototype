import { RequestState } from './Shared';
import { Button, Input, Modal, Select } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useState } from 'react';
import { api } from './api';

function local(value) {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export default function PlannerForm({ kind, name, item, close, saved }) {
  const ask = useDialog();
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const editing = !!item.id;
  const field = kind === 'events' ? 'title' : 'name';
  async function save(e) {
    e.preventDefault();
    if (busy) return;
    const data = {};
    for (const [key, raw] of new FormData(e.currentTarget)) {
      const time = key === 'start' || key === 'end';
      const number = key === 'target' || key === 'current';
      const value = number ? Number(raw) : raw.trim() || null;
      const initial = time ? local(item[key]) || null : item[key] ?? null;
      if (editing && value === initial) continue;
      if (!editing && value === null) continue;
      data[key] = time && value ? new Date(value).toISOString() : value;
    }
    if (data[field] === null || (!editing && !data[field])) return fail('请填写名称');
    if (data.target === 0) return fail('目标值必须大于零');
    if (!Object.keys(data).length) return fail('没有改动');
    if (item.recurring && !await ask('更改将应用于整个重复系列，继续吗？', { danger: true })) return;
    lock(true);
    fail('');
    try {
      const result = await api(editing ? kind + '/' + encodeURIComponent(item.id) : kind, editing ? 'PATCH' : 'POST', data);
      saved(result);
    } catch (err) { fail(err.message); }
    finally { lock(false); }
  }
  return <Modal title={(editing ? '编辑' : '添加') + name} onClose={() => !busy && close()}>
    <form className="tm-stack" onSubmit={save}>
      <Input label={name + '名称'} name={field} defaultValue={item[field]} required maxLength={kind === 'events' ? 200 : kind === 'projects' ? 60 : 40}/>
      {kind === 'events' && <>
        {item.allDay ? <p>全天日程的时间请在经典版调整。</p> : <>
          <Input label="开始时间" type="datetime-local" name="start" defaultValue={local(item.start)} required/>
          <Input label="结束时间" type="datetime-local" name="end" defaultValue={local(item.end)}/>
        </>}
        <Input label="地点" name="location" maxLength={120} defaultValue={item.location || ''}/>
      </>}
      {kind === 'habits' && <Select label="频率" name="frequency" defaultValue={item.frequency}>
        <option value="daily">每天</option><option value="weekly">每周</option>
      </Select>}
      {kind === 'goals' && <>
        <Input label="目标值" type="number" min="0" max="1000000000" step="any" name="target" defaultValue={item.target} required/>
        <Input label="已完成" type="number" min="0" max="1000000000" step="any" name="current" defaultValue={item.current ?? 0} required/>
        <Input label="单位" name="unit" maxLength={12} defaultValue={item.unit || ''}/>
        <Input label="截止日期" type="date" name="deadline" defaultValue={item.deadline || ''}/>
      </>}
      <RequestState busy={busy} error={error} fallback="保存中…"/>
      <Button type="submit" disabled={busy}>保存</Button>
    </form>
  </Modal>;
}
