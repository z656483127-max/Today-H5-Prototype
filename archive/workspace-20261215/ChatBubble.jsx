import { useEffect, useRef, useState } from 'react';
import { Copy, Reply, RotateCcw, Share, Star } from 'lucide-react';
import { Button, Fieldset, Modal } from '@/components/tomorrow/design';
import reactions from '@/lib/contracts/messageReactions.cjs';
import { api } from './api';
import { RequestState } from './Shared';
import './chat-bubble.css';

const reasons = {
  wrong_judgment: '判断不对', wrong_timing: '时机不对', fact_error: '内容有误',
  too_verbose: '太啰嗦', too_intrusive: '太打扰', other: '其他',
};
const axes = [
  ['helpfulness', '有用度', { yes: '有用', partial: '一半', no: '没用' }],
  ['factualAccuracy', '准确性', { correct: '准确', incorrect: '不准确' }],
  ['timing', '时机', { right_time: '合适', too_early: '太早', too_late: '太晚' }],
];

function ReasonSheet({ submit, close, busy, error }) {
  const [selected, mark] = useState([]);
  const [choices, choose] = useState({});
  return <Modal title="这条回复哪里不对？" onClose={close} busy={busy}>
    <form className="cb-review" onSubmit={event => {
      event.preventDefault();
      submit({ reasons: selected, comment: event.currentTarget.elements.comment.value.trim(), ...choices });
    }}>
      <p className="subtle">选几个最贴切的。反馈会记进反馈流，用来调整之后的判断和打扰分寸。</p>
      <Fieldset disabled={busy}>
        <div className="cb-chips" role="group" aria-label="反馈原因">
          {Object.entries(reasons).map(([code, label]) =>
            <Button key={code} aria-pressed={selected.includes(code)}
              onClick={() => mark(old => old.includes(code) ? old.filter(c => c !== code) : [...old, code])}>{label}</Button>)}
        </div>
        {axes.map(([axis, label, options]) => <div className="cb-chips" key={axis} role="group" aria-label={label}>
          <span>{label}</span>
          {Object.entries(options).map(([value, name]) => <Button key={value} aria-pressed={choices[axis] === value}
            onClick={() => choose(old => {
              const next = { ...old };
              if (next[axis] === value) delete next[axis];
              else next[axis] = value;
              return next;
            })}>{name}</Button>)}
        </div>)}
        <textarea rows={2} name="comment" maxLength={200} placeholder="再说一句（可不填）" aria-label="补充说明"/>
        <RequestState busy={busy} error={error} fallback="正在提交反馈…"/>
        <div className="tm-actions">
          <Button tone="quiet" onClick={close}>取消</Button>
          <Button type="submit">提交反馈</Button>
        </div>
      </Fieldset>
    </form>
  </Modal>;
}

function Thumb({ down, pressed, busy, click }) {
  return <button type="button" aria-label={down ? '不对' : '有帮助'} aria-pressed={pressed} disabled={busy}
    className="cb-vote" onClick={click}>
    <svg viewBox="0 0 24 24" width="18" height="18" fill={pressed ? 'currentColor' : 'none'} stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 10v12M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>
    </svg>
  </button>;
}

// A message may contain a download link. Keep the keyboard menu trigger outside
// the bubble, and do not intercept touch or native context menus on links.
function useLongPress(open) {
  const press = useRef(null);
  function clear() {
    clearTimeout(press.current?.timer);
    press.current = null;
  }
  useEffect(() => clear, []);
  return {
    onPointerDown(e) {
      clear();
      if (e.button || !e.isPrimary || e.target.closest('a,button')) return;
      press.current = { x: e.clientX, y: e.clientY, timer: setTimeout(open, 480) };
    },
    onPointerMove(e) {
      const start = press.current;
      if (start && (Math.abs(start.x - e.clientX) > 10 || Math.abs(start.y - e.clientY) > 10)) clear();
    },
    onPointerUp: clear, onPointerLeave: clear, onPointerCancel: clear,
    onContextMenu(e) {
      if (e.target.closest('a,button')) return;
      clear();
      e.preventDefault();
      open();
    },
  };
}

export default function ChatBubble({ children, text, id, user, streaming, onQuote, onRetry, conversationId = 'main', receipts }) {
  const key = conversationId + ':' + id;
  const [records, setRecords] = useState(() => receipts?.get(key) || {});
  const [panel, show] = useState(null);
  const [status, setStatus] = useState({});
  const { busy, error } = status;
  const { rating, reaction } = records;
  const close = () => { show(null); setStatus({}); };
  const menu = () => { if (!busy) { setStatus({}); show('menu'); } };
  const handlers = useLongPress(menu);

  function remember(kind, value) {
    const next = { ...records, [kind]: value };
    receipts?.set(key, next);
    setRecords(next);
  }

  async function run(action) {
    if (busy) return;
    setStatus({ busy: true });
    try {
      const notice = await action();
      show(null);
      setStatus({ notice });
    } catch (e) {
      if (e.name === 'AbortError') close();
      else setStatus({ error: e.message || '操作失败，请重试。' });
    }
  }

  function feedback(kind, value, fields = {}) {
    run(async () => {
      // Only one reaction per message. Wait for the old record's withdrawal
      // before replacing it, and keep the UI accurate if the second write fails.
      const previous = records[kind];
      if (previous) {
        const result = await api('feedback', 'DELETE', { id: previous.feedbackId });
        if (!result.removed) throw Error('未能确认撤回，请重试。');
        remember(kind, null);
        if (previous.value === value) return '已撤回反馈';
      }
      const { feedback: receipt } = await api('feedback', 'POST', {
        kind, msgId: id, target: user ? 'user_msg' : 'chat_reply', conversationId, by: 'user',
        ...(kind === 'rating' ? { rating: value, ...fields } : { reactionCode: value }),
      });
      if (!receipt?.feedbackId || receipt.msgId !== id || receipt.kind !== kind) throw Error('服务端未确认反馈，请核对。');
      remember(kind, { value, feedbackId: receipt.feedbackId });
    });
  }

  function review() {
    if (rating?.value === 'down') return feedback('rating', 'down');
    setStatus({});
    show('review');
  }

  async function bookmark() {
    const { item } = await api('x9', 'POST', { kind: 'library', text });
    if (!item?.id) throw Error('暂时没有收到收藏编号。');
    const { library } = await api('x9');
    if (!library?.some(row => row.id === item.id)) throw Error('未能核实收藏，请到资源库查看。');
    remember('bookmark', item.id);
    return '已存到资源库';
  }

  async function copy() {
    if (!navigator.clipboard) throw Error('当前浏览器不支持自动复制，请手动选择文字。');
    await navigator.clipboard.writeText(text);
    return '已复制';
  }

  return <div className="cb-message" data-user={!!user} data-mid={id}>
    <div className="cb-bubble" {...(streaming ? {} : handlers)}>{children}</div>
    {!streaming && <>
      <button type="button" className="cb-open" aria-haspopup="dialog" onClick={menu}>消息操作</button>
      {reaction && <button className="cb-badge" type="button" aria-label="查看这条消息的反应" onClick={menu}>
        {reactions.resolve(reaction.value)?.emoji}
      </button>}
      {!user && <div className="cb-votes">
        <Thumb busy={busy} pressed={rating?.value === 'up'} click={() => feedback('rating', 'up')}/>
        <Thumb down busy={busy} pressed={rating?.value === 'down'} click={review}/>
        {rating && <span>已记下 · 已同步</span>}
      </div>}
      {!panel && <RequestState {...status} fallback="正在保存…"/>}
      {panel === 'review' && <ReasonSheet submit={details => feedback('rating', 'down', details)}
        busy={busy} error={error} close={close}/>}
      {panel === 'menu' && <Modal title="消息操作" onClose={close} busy={busy}>
        <Fieldset disabled={busy}>
          <div className="cb-emotes" role="group" aria-label="表情反应">
            {reactions.entries.map(({ code, emoji, label }) =>
              <button key={code} type="button" aria-label={label} aria-pressed={reaction?.value === code}
                onClick={() => feedback('reaction', code)}>{emoji}</button>)}
          </div>
          <div className="cb-menu">
            {text && onQuote && <Button onClick={() => { close(); onQuote(text); }}><Reply/>回复</Button>}
            <Button disabled={!text} onClick={() => run(copy)}><Copy/>复制</Button>
            <Button disabled={!text} onClick={() => run(() => navigator.share ? navigator.share({ text, title: 'Tomorrow 消息' }) : copy())}>
              <Share/>分享
            </Button>
            <Button disabled={!!records.bookmark || !text || text.length > 500} onClick={() => run(bookmark)}>
              <Star/>{records.bookmark ? '已收藏' : text?.length > 500 ? '收藏限 500 字' : '收藏'}
            </Button>
            {onRetry && <Button onClick={() => { close(); onRetry(); }}><RotateCcw/>重新回答</Button>}
          </div>
          <RequestState busy={busy} error={error} fallback="正在处理…"/>
        </Fieldset>
      </Modal>}
    </>}
  </div>;
}
