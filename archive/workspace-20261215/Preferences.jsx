import { useEffect, useState } from 'react';
import { Button, Card } from '@/components/tomorrow/design';
import { api, useResource } from './api';
import { Result } from './Shared';

// These strings are the identifiers used by PREF_TEXT in the classic client.
const choices = [
  '简报简洁：不超过 3 句',
  '晚上 10 点后不推新卡（急事除外）',
  '明天的事明天 9 点再推',
  '没把握的事先问我再发',
];

export default function Preferences({ count }) {
  const resource = useResource('preferences');
  return <Card>
    <h2>简报与推送偏好</h2>
    <p className="subtle">与经典版同步。当前信息流会参考简洁偏好，其余选项仅记录意愿。</p>
    <Result resource={resource}>{data =>
      <Switches count={count} initial={data.items} reload={resource.reload}/>
    }</Result>
  </Card>;
}

function Switches({ initial, reload, count }) {
  const [items, setItems] = useState(initial);
  useEffect(() => { count?.(choices.filter(text => items.some(row => row.text === text)).length); }, [items, count]);
  const [saving, setSaving] = useState('');
  const [status, notify] = useState('');
  const [error, fail] = useState('');

  async function toggle(text, enabled) {
    if (saving || error) return;
    setSaving(text);
    notify('');
    try {
      // Refresh before writing so a stale page cannot remove a changed preference.
      const current = await api('preferences');
      const matches = current.items.filter(row => row.text === text);
      if (enabled) {
        for (const row of matches) {
          if (!row.id || row.id.startsWith('setting-')) throw Error('偏好记录异常，请刷新。');
          await api('preferences/' + encodeURIComponent(row.id), 'DELETE');
        }
      } else if (!matches.length) {
        await api('preferences', 'POST', { text });
      }
      const latest = await api('preferences');
      setItems(latest.items);
      if (latest.items.some(row => row.text === text) === enabled) {
        throw Error('偏好状态有变化，请刷新核对。');
      }
      notify(enabled ? '已关闭该偏好' : '已开启该偏好');
    } catch (err) {
      fail(err.status === 409 ? '偏好版本冲突，请刷新后核对。' : err.message);
    } finally { setSaving(''); }
  }

  return <>
    {choices.map(text => {
      const enabled = items.some(row => row.text === text);
      return <Button key={text} role="switch" aria-label={text} aria-checked={enabled}
        aria-disabled={!!saving || !!error} tone="quiet" className="tm-pref"
        onClick={() => toggle(text, enabled)}>
        <span>{text}</span><span>{saving === text ? '保存中' : enabled ? '已开启' : '已关闭'}</span>
      </Button>;
    })}
    <p role="status">{status}</p>
    {error && <><p role="alert">{error}</p><Button onClick={reload}>刷新偏好</Button></>}
  </>;
}
