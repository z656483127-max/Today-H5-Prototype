import { Button, Card, Select } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useChatFiles } from './useChatFiles';
import History from './History';
import { useDictation } from './useDictation';
import { useReader } from './useReader';
import { Fragment, useEffect, useRef, useState } from 'react';
import { consume } from './stream';
import { api, useResource } from './api';

import dynamic from 'next/dynamic';
import { ArrowDown, ArrowUp, AudioLines, Camera, ClipboardCheck, Mic, Paperclip, Phone, Plus, Square, X } from 'lucide-react';
import ChatBubble from './ChatBubble';
import Avatar from './Avatar';
import './chat-classic.css';

const VoiceSession = dynamic(() => import('./VoiceSession'), { loading: () => <p role="status">正在准备语音对话…</p> });
const ChatPickers = dynamic(() => import('./ChatPickers'), { loading: () => <p role="status">正在加载…</p> });
const shortcuts = [
  ['今天还有什么安排？'],
  ['帮我记一件事'],
  ['帮我回消息', '帮我回一条消息'],
  ['生成可视化页', '帮我生成一张可视化页'],
];
const question = '对了，我该怎么称呼你？在这儿随口告诉我就行，不说也没关系，咱们先聊别的也行。';

function Answer({ text }) {
  const marker = /【文件】([^｜\n]{1,80})｜(\/api\/generate\/v1\/artifacts\/[\w-]{8,128}(?:\?dl=1)?)/g;
  const parts = text.split(marker);
  return parts.map((part, i) => i % 3 === 0 ? part : i % 3 === 1 ?
    <a key={i} download={part} href={parts[i + 1]}>下载 {part}</a> : null);
}

export default function Chat({ request, dismiss, visible, voice, assistantName, openMenu, go, chatAction, onHandled, onThreads, settings, apply }) {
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

  const receipts = useRef(new Map());
  const [greetingKey, setGreetingKey] = useState('');
  useEffect(() => { setGreetingKey(crypto.randomUUID()); }, []);
  const [more, showMore] = useState(false);
  const [panel, choose] = useState('');
  const [quote, replyTo] = useState('');
  const [detached, detach] = useState(false);
  const [calling, call] = useState(false);
  const scroller = useRef(null);
  const input = useRef(null);
  const plus = useRef(null);
  const tools = useRef(null);
  const upload = useRef(null);
  const [search, filter] = useState('');
  const turns = Object.hasOwn(history, id) ? history[id] : [];
  const main = history.main?.at(-1);
  const preview = (main?.answer || main?.text || question).slice(0, 65);
  const greetings = ['你好，我是 ' + assistantName + '。你不用一直打开我——你不在的时候，我也在替你留意，急的才来找你。', question];
  const lockThread = keepThread || !!quote;
  const current = threads.find(t => t.id === id);
  const chatReady = !blocked && !!privacy.data;
  useEffect(() => { onThreads?.(threads, id, preview); }, [id, remote.data, created, preview]);

  function fill(text) {
    choose('');
    edit(old => old ? old + '\n' + text : text);
    showMore(false);
    input.current?.focus();
  }

  function startCall() {
    if (!chatReady) return;
    reader.stop();
    showMore(false);
    call(true);
  }

  function endCall(toKeyboard) {
    active.current?.abort();
    call(false);
    if (toKeyboard) requestAnimationFrame(() => input.current?.focus());
  }

  const handled = useRef(null);
  useEffect(() => {
    if (!visible) {
      if (calling) endCall(false);
      showMore(false);
      browse(false);
      choose('');
      return;
    }
    if (!chatAction || handled.current === chatAction) return;
    const { name, id: target } = chatAction;
    if (name === 'side' && target && !remote.data && !remote.error) return;
    if (name === 'voice' && !privacy.data && !privacy.error) return;
    handled.current = chatAction;
    onHandled?.();
    fail('');
    if (name === 'main' || name === 'side') {
      const next = name === 'main' ? 'main' : target;
      if (next === id) return;
      if (lockThread) return fail('请先处理当前草稿、附件或进行中的对话。');
      if (!next) create();
      else if (threads.some(t => t.id === next)) switchTo(next);
      else fail('暂未找到该旁聊，请刷新后重试。');
    } else if (name === 'history') {
      reader.stop();
      browse(true);
    } else if (name === 'voice') startCall();
    else {
      showMore(true);
      filter('');
      requestAnimationFrame(() => {
        if (name === 'attach') upload.current?.focus();
        else tools.current?.querySelector('input[type="search"]')?.focus();
      });
    }
  }, [visible, chatAction, remote.data, remote.error, privacy.data, privacy.error]);

  useEffect(() => {
    if (visible && request?.daily && !lockThread && request.id === 'main') {
      switchTo('main');
      fill(request.text);
      dismiss();
    }
  }, [request, visible]);

  function bottom() {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    detach(false);
  }
  useEffect(() => {
    if (!visible) return;
    if (request || turns.length) bottom();
    else if (scroller.current) scroller.current.scrollTop = 0;
    detach(false);
  }, [visible, id, request, turns.length]);
  useEffect(() => {
    if (visible && !detached && turns.length) bottom();
  }, [history, visible]);
  useEffect(() => {
    if (!more) return;
    const outside = e => {
      if (!tools.current?.contains(e.target) && !plus.current?.contains(e.target) &&
        !e.target.closest('dialog')) showMore(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [more]);

  function quoteMessage(text) {
    replyTo(text);
    input.current?.focus();
  }

  async function send(value, utteranceId, signal) {
    const spoken = !!utteranceId;
    const text = value.trim() || (!spoken && attachments.files.length ? '帮我看看这份文件' : '');
    if (!text || !chatReady || active.current) {
      if (spoken) throw Error('请等待当前操作完成。');
      return;
    }
    reader.stop();
    const turnId = utteranceId || crypto.randomUUID();
    const controller = new AbortController();
    active.current = controller;
    const names = spoken ? [] : attachments.files.map(f => f.name);
    const turn = { text, quote: spoken ? '' : quote, names, turnId };
    // A voice session retains its first callback across multiple utterances.
    const show = (answer, done = false) => save(old => {
      const list = Object.hasOwn(old, id) ? old[id] : [];
      const before = list.at(-1)?.turnId === turnId ? list.slice(0, -1) : list;
      return { ...old, [id]: [...before, { ...turn, answer, done }] };
    });
    if (!spoken) {
      edit('');
      replyTo('');
      input.current?.blur();
    }
    showMore(false);
    lock(true);
    fail('');
    notify('');
    show('');
    let frame = 0;
    let pending = '';
    function schedule(answer) {
      pending = answer;
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        if (!controller.signal.aborted && !signal?.aborted) show(pending);
      });
    }
    try {
      const response = await fetch('/api/chat', {
        method: 'POST', signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        body: JSON.stringify({ text: turn.quote ? '引用「' + turn.quote + '」\n' + text : text, conversationId: id, turnId, noMemory,
          channel: spoken ? 'voice' : undefined,
          attachments: names.length ? attachments.files.map(f => f.fileId) : undefined,
          noTools: !/后台任务|ppt|文档|改一下正文|表格|报告|幻灯片|pdf|可视化|周报|日报|汇报|纪要|问我|问几个/i.test(text) }),
      });
      if (response.status === 401) location.assign('/user-login.html?next=/tomorrow/workspace');
      const answer = await consume(response, turnId, schedule);
      if (!spoken) attachments.clear();
      show(answer, true);
      if (!spoken && answer) complete({ id, turnId, answer });
      return answer;
    } catch (e) {
      if (frame) show(pending);
      if (spoken) throw e;
      edit(text);
      replyTo(turn.quote);
      fail(controller.signal.aborted ? '已停止接收' : e.message);
    } finally {
      cancelAnimationFrame(frame);
      active.current = null;
      lock(false);
    }
  }

  const shared = { conversationId: id, receipts: receipts.current, onQuote: quoteMessage };
  const startMic = () => {
    if (!voice?.asr) { notify('请在「我的」中开启语音输入。浏览器可能联网识别音频。'); return; }
    if (listening) return dictation.cancel();
    reader.stop();
    dictation.start();
  };

  return <section className="tm-chat" aria-label="对话窗口">
    <header className="tm-chat-head">
      <button type="button" className="tc-icon tc-menu" aria-label="打开菜单" onClick={openMenu}>
        <svg width="21" height="21" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 8.5h16M4 15.5h16"/></svg>
      </button>
      <button type="button" className="tc-avatar" aria-label={assistantName + ' 的形象，点一下进入形象页调大小'} onClick={() => go('mine', 'appearance')}>
        <Avatar size={46.4} state={listening ? 'listening' : reader.playing ? 'speaking' : busy ? 'thinking' : 'idle'}/>
      </button>
      {id !== 'main' && <button type="button" className="tc-side-title" onClick={() => showMore(true)}>{current?.title}</button>}
      <button type="button" className="tc-icon tc-phone" aria-label="开始语音对话" disabled={!chatReady} onClick={startCall}><Phone size={21} strokeWidth={1.8}/></button>
    </header>
    {visible && calling && <VoiceSession assistantName={assistantName} conversationId={id} noMemory={noMemory}
      onClose={endCall} onSend={send} read={voice?.read !== false} theme={settings?.data?.theme} settings={settings} apply={apply}/>}
    {visible && browsing && <History assistantName={assistantName} key={id} conversation={id} Answer={Answer}
      turns={turns} close={() => browse(false)}/>}
    {visible && panel && <ChatPickers tasks={panel === 'tasks'} close={() => choose('')} fill={fill}/>}
    <div className="tm-chat-log" role="log" aria-label="当前对话" aria-busy={busy} ref={scroller} tabIndex={0}
      onScroll={e => {
        const el = e.currentTarget;
        detach(el.scrollHeight - el.scrollTop - el.clientHeight > 64);
      }}>
      {id === 'main' ? greetings.map((text, i) =>
        <ChatBubble key={'hello' + i} {...shared} id={'greeting-' + greetingKey + '-' + i} text={text}>{text}</ChatBubble>
      ) : <p className="subtle">旁聊 · 和主对话分开记，专门聊一件事；主对话那边不受影响。</p>}
      <div className="tc-shortcuts" role="group" aria-label="快捷提问">
        {shortcuts.map(([label, value]) => <button type="button" key={label}
          disabled={lockThread || !privacy.data} onClick={() => send(value || label)}>{label}</button>)}
        <button type="button" disabled={blocked} onClick={() => choose('skills')}>我还能做什么</button>
      </div>
      {turns.map(turn => <Fragment key={turn.turnId}>
        <ChatBubble {...shared} user id={'user-' + turn.turnId} text={turn.text}>
          {turn.quote && <blockquote>{turn.quote}</blockquote>}{turn.text}
          {turn.names?.length > 0 && <p>附件 · {turn.names.join('、')}</p>}
        </ChatBubble>
        <ChatBubble {...shared} id={'assistant-' + turn.turnId} text={turn.answer}
          streaming={!turn.done && busy && turns.at(-1) === turn}
          onRetry={!lockThread && !turn.names.length ? () => send(turn.text) : undefined}>
          {turn.answer ? <Answer text={turn.answer}/> : turn.done ? '本次没有文字回复。' :
            busy && turns.at(-1) === turn ? '正在回复…' : '回复已中断。'}
        </ChatBubble>
        {voice?.tts === true && turn.done && turn.answer && <Button disabled={listening} tone="quiet" onClick={() => reader.read(turn.turnId, turn.answer)}>
          {reader.playing === turn.turnId ? '停止朗读' : '朗读回复'}
        </Button>}
      </Fragment>)}
    {request && <Card>
      <strong>{request.daily ? '每日卡片' : request.proactive ? '回应提示' : request.ack ? '回应任务' : '后台任务请求'}</strong>
      <p>{request.text}</p>
      {!request.daily && !request.proactive && !request.ack && <p className="subtle">发送后，请回到任务页查看实际进度。</p>}
      {draft && <p>请先处理当前草稿。</p>}
      {!threads.some(t => t.id === request.id) && <p>暂未找到原会话，请确认会话仍可用。</p>}
      <div className="tm-actions">
        <Button disabled={lockThread || !threads.some(t => t.id === request.id)} onClick={() => {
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
    </div>
    <form className="tc-composer" onSubmit={e => { e.preventDefault(); send(draft); }} onKeyDown={e => {
      if (more && e.key === 'Escape') { showMore(false); plus.current?.focus(); }
    }}>
      {detached && turns.length > 0 && <button type="button" className="tc-jump" onClick={bottom}><ArrowDown size={16}/> 回到底部</button>}
      <div className="tc-extras">
        {remote.error && <p role="alert">{remote.error} <Button onClick={remote.reload}>重试</Button></p>}
        {reader.notice && <p role="status">{reader.notice}</p>}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
        {privacy.error && <p role="alert">无法确认记忆设置，发送已暂停。<Button onClick={privacy.reload}>重试读取</Button></p>}
        {noMemory && <p className="subtle">本会话不记忆 · 仍保留聊天记录。明确要求记住的内容仍可能保存。</p>}
        {attachments.pending && <p role="status">正在处理附件…</p>}
        {attachments.files.map(file => <div key={file.fileId}>{file.name} {file.truncated && '（内容已截断）'}
          <Button tone="quiet" disabled={blocked} onClick={() => attachments.remove(file.fileId)}>撤回附件</Button></div>)}
        {quote && <div className="tc-quote">回复 <b>{quote}</b>
          <button type="button" className="tc-icon" onClick={() => replyTo('')} aria-label="取消引用"><X size={15}/></button>
        </div>}
        {voice?.asr && dictation.notice && <p role="status">{dictation.notice}</p>}
      </div>
      {more && <div className="tc-tools" ref={tools} role="group" aria-label="更多操作">
        <div className="tc-tools-row">
          <button type="button" onClick={() => upload.current.click()} disabled={blocked || attachments.files.length >= 3}>
            <Paperclip/>附件
          </button>
          <label><Camera/>拍照<input aria-label="拍照" type="file" accept="image/*" capture="environment"
            disabled={blocked || attachments.files.length >= 3} onChange={e => { attachments.upload(e.target.files[0]); e.target.value = ''; }}/></label>
          <button type="button" disabled={blocked} onClick={() => choose('tasks')}><ClipboardCheck/>从任务里选</button>
        </div>
        <p className="subtle">添加附件（{attachments.files.length}/3） · 每份最多 5 MiB。选择即上传，图片和扫描件可能使用在线文字识别。</p>
        <input type="file" aria-label="上传附件" ref={upload} disabled={blocked || attachments.files.length >= 3}
          onChange={e => { attachments.upload(e.target.files[0]); e.target.value = ''; }}/>
        <div className="tm-actions">
          <Button disabled={lockThread} tone="quiet" onClick={create}>新旁聊</Button>
          <Button tone="quiet" disabled={busy || listening} onClick={() => { reader.stop(); browse(true); }}>历史消息</Button>
        </div>
        <label><input type="checkbox" checked={noMemory} disabled={blocked || !privacy.data} onChange={togglePrivacy}/> 本会话不记忆</label>
        <input type="search" aria-label="搜索会话" value={search} placeholder="搜索对话" onChange={e => filter(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }}/>
        <Select label="会话" disabled={lockThread} value={id} onChange={e => { switchTo(e.target.value); fail(''); filter(''); }}>
          {threads.filter(t => t.id === id || (t.title || '').includes(search.trim())).map(t => <option value={t.id} key={t.id}>{t.title}</option>)}
        </Select>
        {id !== 'main' && <div className="tm-actions">
          <Button tone="quiet" disabled={lockThread} onClick={() => manage(false)}>改名旁聊</Button>
          <Button tone="quiet" disabled={lockThread} onClick={() => manage(true)}>删除旁聊</Button>
        </div>}
      </div>}
      <div className="tc-pill">
        <button type="button" ref={plus} className="tc-icon" aria-label="更多" aria-expanded={more}
          onClick={() => { showMore(!more); filter(''); }}><Plus size={22} strokeWidth={1.8}/></button>
        <textarea aria-label="输入消息" ref={input} disabled={busy || listening} rows={1} autoComplete="off"
          placeholder={'发消息给 ' + assistantName} value={draft} onChange={e => edit(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              e.target.form.requestSubmit();
            }
          }}/>
        <button type="button" className="tc-icon" disabled={busy}
          aria-label={voice?.asr ? listening ? '取消听写' : '开始听写' : '语音输入（听写）'}
          title="浏览器可能联网识别音频。听写只添加到草稿。" aria-pressed={listening} onClick={startMic}>
          <Mic size={21} strokeWidth={1.8}/>
        </button>
        <button type="button" className="tc-icon" aria-label="语音对话（实时会话）" disabled={!chatReady} onClick={startCall}>
          <AudioLines size={21} strokeWidth={1.9}/>
        </button>
        {busy ? <button type="button" className="tc-icon tc-send" aria-label="停止接收" disabled={!active.current}
          onClick={() => active.current?.abort()}><Square size={15} fill="currentColor"/></button> :
          <button type="submit" className="tc-icon tc-send" disabled={!chatReady || (!draft.trim() && !attachments.files.length)}
            aria-label="发送"><ArrowUp size={19}/></button>}
      </div>
    </form>
  </section>;
}
