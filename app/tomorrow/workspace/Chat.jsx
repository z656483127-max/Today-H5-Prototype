import { Button, Card, Select } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useChatFiles } from './useChatFiles';
import History from './History';
import { useDictation } from './useDictation';
import { useReader } from './useReader';
import { useEffect, useRef, useState } from 'react';
import { consume } from './stream';
import { api, useResource } from './api';

function Answer({ text }) {
  const marker = /【文件】([^｜\n]{1,80})｜(\/api\/generate\/v1\/artifacts\/[\w-]{8,128}(?:\?dl=1)?)/g;
  const parts = text.split(marker);
  return parts.map((part, i) => i % 3 === 0 ? part : i % 3 === 1 ?
    <a key={i} download={part} href={parts[i + 1]}>下载 {part}</a> : null);
}

export default function Chat({ request, dismiss, visible, voice, assistantName }) {
  const ask = useDialog();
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
  const attachments = useChatFiles(fail);
  const privacy = useResource('conversations/nomemory');
  const noMemory = privacy.data?.items?.includes(id) === true;
  const blocked = busy || listening || attachments.pending;
  const keepThread = blocked || !!draft || !!attachments.files.length;
  const [notice, notify] = useState('');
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

  async function manage(remove) {
    if (id === 'main' || keepThread) return;
    const current = threads.find(t => t.id === id);
    if (!current) return;
    const title = remove ? '' : await ask('旁聊名称', { input: { value: current.title, limit: 100 } });
    if (remove && !await ask('从列表删除「' + current.title + '」？历史消息仍保留，有消息的会话可能重新出现。', { danger: true })) return;
    if (!remove && (!title || title === current.title)) return;
    lock(true);
    fail('');
    notify('');
    try {
      if (remove) {
        await api('conversations?id=' + encodeURIComponent(id), 'DELETE');
        switchTo('main');
        set(prev => prev.filter(t => t.id !== id));
        remote.reload();
        const list = await api('conversations');
        notify(list.items.some(t => t.id === id) ? '历史消息仍在，该会话仍显示在列表。' : '会话已从列表移除，历史消息仍保留。');
      } else {
        const { item } = await api('conversations', 'POST', { id, title });
        set(prev => [item, ...prev.filter(t => t.id !== id)]);
        remote.reload();
      }
    } catch (e) { fail(e.message); }
    finally { lock(false); }
  }

  async function togglePrivacy() {
    lock(true);
    fail('');
    try {
      await api('conversations/nomemory', 'POST', { conversationId: id, on: !noMemory });
      privacy.reload();
    } catch (e) { fail(e.message); privacy.reload(); }
    finally { lock(false); }
  }

  async function send(e) {
    e.preventDefault();
    const text = draft.trim();
    if (!text || blocked || !privacy.data) return;
    reader.stop();
    const turnId = crypto.randomUUID();
    const before = Object.hasOwn(history, id) ? history[id] : [];
    const controller = new AbortController();
    active.current = controller;
    const names = attachments.files.map(f => f.name);
    const show = answer => save({ ...history, [id]: [...before, { text, answer, names, turnId }] });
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
        body: JSON.stringify({ text, conversationId: id, turnId, noMemory,
          attachments: names.length ? attachments.files.map(f => f.fileId) : undefined,
          noTools: !/后台任务|ppt|文档|改一下正文|表格|报告|幻灯片|pdf/i.test(text) }),
      });
      if (response.status === 401) location.assign('/user-login.html?next=/tomorrow/workspace');
      const answer = await consume(response, turnId, schedule);
      attachments.clear();
      if (answer) {
        save({ ...history, [id]: [...before, { text, answer, names, turnId, done: true }] });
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
      <Select label="会话" disabled={keepThread} value={id} onChange={e => { switchTo(e.target.value); fail(''); }}>
        {threads.map(t => <option value={t.id} key={t.id}>{t.title}</option>)}
      </Select>
      <Button disabled={keepThread} tone="quiet" onClick={create}>新旁聊</Button>
      {id !== 'main' && <>
        <Button tone="quiet" disabled={keepThread} onClick={() => manage(false)}>改名旁聊</Button>
        <Button tone="quiet" disabled={keepThread} onClick={() => manage(true)}>删除旁聊</Button>
      </>}
      <Button tone="quiet" disabled={busy || listening} onClick={() => { reader.stop(); browse(true); }}>历史消息</Button>
    </div>
    {notice && <p role="status">{notice}</p>}
    {visible && browsing && <History assistantName={assistantName} key={id} conversation={id} Answer={Answer}
      turns={Object.hasOwn(history, id) ? history[id] : []} close={() => browse(false)}/>}
    <div role="log" aria-label="当前对话" aria-busy={busy}>{Object.hasOwn(history, id) && history[id].map(turn => <Card key={turn.turnId}>
      <strong>{turn.text}</strong>
      {turn.names?.length > 0 && <p>附件 · {turn.names.join('、')}</p>}<p className="tm-pre"><Answer text={turn.answer}/></p>
      {voice?.tts === true && turn.done && <Button disabled={listening} tone="quiet" onClick={() => reader.read(turn.turnId, turn.answer)}>
        {reader.playing === turn.turnId ? '停止朗读' : '朗读回复'}
      </Button>}
    </Card>)}</div>
    {reader.notice && <p role="status">{reader.notice}</p>}
    {error && <p role="alert">{error}</p>}
    {request && <Card>
      <strong>{request.daily ? '每日卡片' : request.proactive ? '回应提示' : request.ack ? '回应任务' : '后台任务请求'}</strong>
      <p>{request.text}</p>
      {!request.daily && !request.proactive && !request.ack && <p className="subtle">发送后，请回到任务页查看实际进度。</p>}
      {draft && <p>请先处理当前草稿。</p>}
      {!threads.some(t => t.id === request.id) && <p>暂未找到原会话，请确认会话仍可用。</p>}
      <div className="tm-actions">
        <Button disabled={keepThread || !threads.some(t => t.id === request.id)} onClick={() => {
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
      {privacy.error ? <p role="alert">无法确认记忆设置，发送已暂停。<Button onClick={privacy.reload}>重试读取</Button></p> :
        <label><input type="checkbox" checked={noMemory} disabled={blocked || !privacy.data} onChange={togglePrivacy}/> 本会话不记忆</label>}
      {noMemory && <p className="subtle">仍保留聊天记录。明确要求记住的内容仍可能保存。</p>}
      <details><summary>添加附件（{attachments.files.length}/3）</summary>
        <p className="subtle">每份最多 5 MiB。选择即上传，图片和扫描件可能使用在线文字识别。</p>
        <input type="file" aria-label="上传附件" className="tm-input-wide" disabled={blocked || attachments.files.length >= 3}
          onChange={e => { attachments.upload(e.target.files[0]); e.target.value = ''; }}/>
      </details>
      {attachments.pending && <p role="status">正在处理附件…</p>}
      {attachments.files.map(file => <div key={file.fileId}>{file.name} {file.truncated && '（内容已截断）'}
        <Button tone="quiet" disabled={blocked} onClick={() => attachments.remove(file.fileId)}>撤回附件</Button></div>)}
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
        <Button type="submit" disabled={blocked || !privacy.data || !draft.trim()}>发送</Button>}
    </form>
  </>;
}
