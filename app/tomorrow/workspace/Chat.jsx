import History from './History';
import { useDictation } from './useDictation';
import { useReader } from './useReader';
import { useEffect, useRef, useState } from 'react';
import { Button, Card } from '@/components/tomorrow/design';
import { consume } from './stream';
import { api, useResource } from './api';

function Answer({ text }) {
  const marker = /【文件】([^｜\n]{1,80})｜(\/api\/generate\/v1\/artifacts\/[\w-]{8,128}(?:\?dl=1)?)/g;
  const parts = text.split(marker);
  return parts.map((part, i) => i % 3 === 0 ? part : i % 3 === 1 ?
    <a key={i} download={part} href={parts[i + 1]}>下载 {part}</a> : null);
}

export default function Chat({ request, dismiss, visible, voice, assistantName }) {
  const [browsing, browse] = useState(false);
  const remote = useResource('conversations');
  const [created, set] = useState([]);
  const threads = [{ id: 'main', title: '主对话' }, ...created,
    ...(remote.data?.items || []).filter(t => t.id !== 'main' && !created.some(c => c.id === t.id))];
  const [id, switchTo] = useState('main');
  const [history, save] = useState(() => Object.create(null));
  const [error, fail] = useState('');
  const [busy, lock] = useState(false);
  const [draft, edit] = useState('');
  const dictation = useDictation(visible && voice?.asr === true, text => edit(value => value + text));
  const { listening } = dictation;
  const reader = useReader(visible, id, voice?.tts === true);
  const [completed, complete] = useState(null);
  useEffect(() => {
    if (!completed) return;
    complete(null);
    if (visible && completed.id === id && voice?.read === true) reader.read(completed.turnId, completed.answer);
  }, [completed, visible, id, voice, reader]);
  const active = useRef();
  useEffect(() => () => active.current?.abort(), []);

  async function create() {
    lock(true);
    fail('');
    try {
      const next = crypto.randomUUID();
      const title = '旁聊 ' + threads.length;
      await api('conversations', 'POST', { id: next, title });
      set([...created, { id: next, title }]);
      switchTo(next);
    } catch (e) { fail(e.message); }
    finally { lock(false); }
  }

  async function send(e) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || busy || listening) return;
    reader.stop();
    const turnId = crypto.randomUUID();
    const before = Object.hasOwn(history, id) ? history[id] : [];
    const controller = new AbortController();
    active.current = controller;
    const show = answer => save({ ...history, [id]: [...before, { text, answer, turnId }] });
    edit('');
    lock(true);
    fail('');
    show('');
    let frame = 0;
    let pending = '';
    function schedule(answer) {
      pending = answer;
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        if (!controller.signal.aborted) show(pending);
      });
    }
    try {
      const response = await fetch('/api/chat', {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        body: JSON.stringify({ text, conversationId: id, turnId, noTools: !/后台任务|ppt|文档|改一下正文|表格|报告|幻灯片|pdf/i.test(text) }),
      });
      if (response.status === 401) location.assign('/user-login.html?next=/tomorrow/workspace');
      const answer = await consume(response, turnId, schedule);
      if (answer) {
        save({ ...history, [id]: [...before, { text, answer, turnId, done: true }] });
        complete({ id, turnId, answer });
      }
    } catch (e) {
      if (frame) show(pending);
      edit(text);
      fail(controller.signal.aborted ? '已停止接收' : e.message);
    } finally {
      cancelAnimationFrame(frame);
      active.current = null;
      lock(false);
    }
  }

  return <>
    {remote.error && <p role="alert">{remote.error} <Button onClick={remote.reload}>重试</Button></p>}
    <div className="tm-actions">
      <select aria-label="会话" disabled={busy || listening || !!draft} value={id} onChange={e => { switchTo(e.target.value); fail(''); }}>
        {threads.map(t => <option value={t.id} key={t.id}>{t.title}</option>)}
      </select>
      <Button disabled={busy || listening || !!draft} tone="quiet" onClick={create}>新旁聊</Button>
      <Button tone="quiet" disabled={busy || listening} onClick={() => { reader.stop(); browse(true); }}>历史消息</Button>
    </div>
    {visible && browsing && <History assistantName={assistantName} key={id} conversation={id} Answer={Answer}
      turns={Object.hasOwn(history, id) ? history[id] : []} close={() => browse(false)}/>}
    <div role="log" aria-label="当前对话" aria-busy={busy}>{Object.hasOwn(history, id) && history[id].map(turn => <Card key={turn.turnId}>
      <strong>{turn.text}</strong><p style={{ whiteSpace: 'pre-wrap' }}><Answer text={turn.answer}/></p>
      {voice?.tts === true && turn.done && <Button disabled={listening} tone="quiet" onClick={() => reader.read(turn.turnId, turn.answer)}>
        {reader.playing === turn.turnId ? '停止朗读' : '朗读回复'}
      </Button>}
    </Card>)}</div>
    {reader.notice && <p role="status">{reader.notice}</p>}
    {error && <p role="alert">{error}</p>}
    {request && <Card>
      <strong>{request.ack ? '回应任务' : '后台任务请求'}</strong>
      <p>{request.text}</p>
      {!request.ack && <p className="subtle">发送后，请回到任务页查看实际进度。</p>}
      {draft && <p>请先处理当前草稿。</p>}
      {!threads.some(t => t.id === request.id) && <p>暂未找到原会话，请确认会话仍可用。</p>}
      <div className="tm-actions">
        <Button disabled={busy || listening || !!draft || !threads.some(t => t.id === request.id)} onClick={() => {
          switchTo(request.id);
          edit(request.text);
          fail('');
          dismiss();
          if (request.ack) api(request.endpoint, 'POST', { ...request.ack, outcome: 'filled' })
            .catch(() => fail('已填入草稿，但回执未保存。'));
        }}>填入{request.id === 'main' ? '主对话' : '原旁聊'}草稿</Button>
        <Button tone="quiet" onClick={dismiss}>取消请求</Button>
      </div>
    </Card>}
    <form className="tm-stack" onSubmit={send}>
      <textarea aria-label="输入消息" disabled={busy || listening} rows={3} placeholder={"发消息给 " + assistantName} value={draft} onChange={e => edit(e.target.value)}/>
      {voice?.asr === true && !busy && <>
        <p className="subtle">浏览器可能联网识别音频。听写只添加到草稿。</p>
        <Button tone="quiet" onClick={() => {
          if (listening) dictation.cancel();
          else { reader.stop(); dictation.start(); }
        }}>{listening ? '取消听写' : '开始听写'}</Button>
        {dictation.notice && <p role="status">{dictation.notice}</p>}
      </>}
      {busy ? <Button onClick={() => active.current?.abort()}>停止接收</Button> :
        <Button type="submit" disabled={listening || !draft.trim()}>发送</Button>}
    </form>
  </>;
}
