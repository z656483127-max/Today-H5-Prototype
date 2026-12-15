import { useEffect, useRef, useState } from 'react';
import { Button, Modal } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { api } from './api';
import { RequestState } from './Shared';
import { useVerified } from './useVerified';

function label(day) {
  const [, month, date] = day.split('-');
  return Number(month) + '月' + Number(date) + '日';
}

function title(entry) {
  if (entry.title && !/(记录|日记)$/.test(entry.title)) return entry.title;
  const first = entry.text.split(/[。！？\n]/)[0] || entry.text;
  return first.length > 22 ? first.slice(0, 22) + '…' : first;
}

function Entries({ all = false, onDelete, more }) {
  const model = useVerified('diaries?limit=' + (all ? 60 : 7));
  const { data, locked, error } = model;
  const ask = useDialog();
  const retries = useRef(0);
  useEffect(() => {
    if (!data?.updating || all || locked || error || retries.current >= 3) return;
    const timer = setTimeout(() => {
      retries.current++;
      model.retry();
    }, 8000);
    return () => clearTimeout(timer);
  }, [data, all, locked, error]);
  async function remove(day) {
    if (!await ask('删掉' + label(day) + '的记录？那天说过的原话还在，以后那天又说了新的事才会重新写。', { danger: true })) return;
    model.run(signal => api('diaries/' + encodeURIComponent(day), 'DELETE', undefined, signal), (fresh, receipt) => {
      if (!receipt.ok || receipt.day !== day || fresh.items.some(item => item.day === day && item.state === 'fresh')) {
        throw Error('记录仍在，请重新核对。');
      }
      onDelete?.();
      return '已删除这一天的记录。';
    });
  }
  const entries = data?.items.filter(entry => entry.state === 'fresh' && entry.text);
  return <>
    <RequestState {...model} fallback="正在读取记录…"/>
    {entries?.length === 0 && <div role="status" className="td-sheet">
      {data.updating && data.items.length ? '正在整理你今天说过的话…' : '和我聊聊，日子会慢慢被记录下来。'}
    </div>}
    {entries?.slice(0, all ? 60 : 3).map(entry =>
      <details className="td-sheet" key={entry.day}>
        <summary><span>{label(entry.day)}</span>{title(entry)}</summary>
        <p className="tm-pre">{entry.text}</p>
        {!!entry.events?.length && <ul>{entry.events.filter(Boolean).slice(0, 8).map((line, i) => <li key={i}>{line}</li>)}</ul>}
        <Button tone="quiet" disabled={locked} onClick={() => remove(entry.day)}>删掉这一天的记录</Button>
      </details>)}
    {!all && entries?.length > 3 && <Button tone="quiet" onClick={more}>看全部记录</Button>}
  </>;
}

export default function Diary() {
  const [all, show] = useState(false);
  const [revision, update] = useState(0);
  return <section className="td-diary" aria-label="今天的记录">
    <h2>每天的记录</h2>
    <Entries key={revision} more={() => show(true)}/>
    {all && <Modal title="每天的记录" onClose={() => show(false)}>
      <Entries all onDelete={() => update(n => n + 1)}/>
    </Modal>}
  </section>;
}
