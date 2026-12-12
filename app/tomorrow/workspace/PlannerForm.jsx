import { useState } from 'react';
import { Button, Input, Modal } from '@/components/tomorrow/design';
import { api } from './api';

export default function PlannerForm({ kind, name, close, saved }) {
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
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
      saved();
    } catch (err) { fail(err.message); }
    finally { lock(false); }
  }
  return <Modal title={'添加' + name} onClose={() => !busy && close()}>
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
    </Modal>;
}
