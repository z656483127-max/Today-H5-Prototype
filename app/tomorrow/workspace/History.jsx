import { useEffect, useRef, useState } from 'react';
import { Button, Card, Modal } from '@/components/tomorrow/design';
import { api } from './api';

export default function History({ assistantName, conversation, turns, close, Answer }) {
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState('');
  const [attempt, retry] = useState(0);
  const [next, setNext] = useState(null);
  const [error, fail] = useState('');
  const [busy, lock] = useState(true);
  const list = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ conversationId: conversation, limit: '20' });
    if (cursor) params.set('cursor', cursor);
    lock(true);
    fail('');
    api('messages?' + params, 'GET', undefined, controller.signal).then(page => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(page.items)) throw Error('暂时无法读取历史消息');
      const rows = page.items.filter(row => row?.id && typeof row.text === 'string'
        && row.text && ['user', 'assistant'].includes(row.role)).reverse();
      setItems(old => [...new Map([...rows, ...old].map(row => [row.id, row])).values()]);
      setNext(page.nextCursor && page.nextCursor !== cursor ? page.nextCursor : null);
      lock(false);
    }).catch(err => {
      if (controller.signal.aborted) return;
      fail(err.message);
      lock(false);
    });
    return () => controller.abort();
  }, [conversation, cursor, attempt]);

  const local = new Set(turns.flatMap(t => t.done
    ? ['user-' + t.turnId, 'assistant-' + t.turnId] : []));
  const earlier = items.filter(row => !local.has(row.id));
  useEffect(() => {
    if (!busy && !cursor && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [busy, cursor]);

  return <Modal title="历史消息" onClose={close}>
    <p className="subtle">当前会话 · 已在对话中显示的完整回合会自动略过</p>
    {busy ? <p role="status">正在读取…</p> : error ? <>
      <p role="alert">{error}</p><Button onClick={() => retry(n => n + 1)}>重试</Button>
    </> : next ? <Button tone="quiet" onClick={() => {
      list.current.scrollTop = 0;
      setCursor(next);
    }}>加载更早消息</Button> : <p className="subtle">{earlier.length ? '已到最早消息' : '暂无历史消息'}</p>}
    <div ref={list} role="region" aria-busy={busy} aria-label="聊天记录" tabIndex={0}
      style={{ maxHeight: '50dvh', overflowY: 'auto', overflowAnchor: 'none' }}>
      {earlier.map(row => <Card key={row.id}>
        <strong>{row.role === 'user' ? '你' : assistantName}{row.private && ' · 不记忆'}</strong>
        <p style={{ whiteSpace: 'pre-wrap' }}>{row.role === 'assistant' ? <Answer text={row.text}/> : row.text}</p>
      </Card>)}
    </div>
  </Modal>;
}
