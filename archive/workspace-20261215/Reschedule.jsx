import { RequestState } from './Shared';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useState } from 'react';
import { Button, Input, Modal } from '@/components/tomorrow/design';
import { api } from './api';

function localTime(ms) {
  if (ms == null) return '';
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export default function Reschedule({ task, close, refresh }) {
  const ask = useDialog();
  const initial = localTime(task.dueAt);
  const [value, edit] = useState(initial);
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const clear = event.nativeEvent.submitter?.name === 'clear';
    const dueAt = clear ? null : new Date(value).getTime();
    if (clear) {
      if (!await ask('确定清除这项任务的截止时间？', { danger: true })) return;
    } else if (!value || localTime(dueAt) !== value || value === initial) {
      fail('请选择新的有效时间。');
      return;
    }
    lock(true);
    fail('');
    try {
      await api('tasks/' + encodeURIComponent(task.id), 'POST', {
        action: 'reschedule', dueAt, expectedVersion: task.version,
      });
      refresh(clear ? '已清除截止时间' : '已更新截止时间');
    } catch (err) {
      if (err.status === 409 || err.status === 404) {
        refresh('任务已变更或不可用，正在刷新，请重新核对。');
        return;
      }
      fail(err.message);
      lock(false);
    }
  }

  return <Modal title="改时间" onClose={() => !busy && close()}>
    <form className="tm-stack" onSubmit={submit}>
      <strong>{task.title}</strong>
      <Input type="datetime-local" label="截止时间（设备本地时间）" value={value}
        disabled={busy} onChange={event => { edit(event.target.value); fail(''); }} />
      <RequestState busy={busy} error={error} fallback="保存中…"/>
      <Button type="submit" disabled={busy || !value || value === initial}>{busy ? '保存中…' : '保存'}</Button>
      {task.dueAt != null && <Button type="submit" name="clear" tone="quiet" disabled={busy}>清除截止时间</Button>}
    </form>
  </Modal>;
}
