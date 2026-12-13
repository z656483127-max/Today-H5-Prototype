import { useState } from 'react';
import { Button, Card, Fieldset, Input } from '@/components/tomorrow/design';
import { api } from './api';
import { RequestState } from './Shared';
import { useVerified } from './useVerified';

function Questions({ row, model }) {
  const questions = row.ask.questions;
  function submit(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const answers = questions.map(({ type, qid }) => {
      const value = form.get(qid);
      return { qid, optionIds: ['select','multi'].includes(type) ? form.getAll(qid) : [],
        other: form.get(qid + '-other')?.trim() || null,
        text: type === 'text' ? value.trim() : null,
        time: type === 'time' && value ? new Date(value).toISOString() : null };
    });
    model.run(signal => api('asks/' + encodeURIComponent(row.askId) + '/answer', 'POST',
      { answers, skipped: false, messageId: null }, signal), ({ items }, receipt) => {
      const saved = items.find(item => item.askId === row.askId);
      if (!receipt.ok || saved?.status !== 'answered') throw Error('未读到已回答的记录。');
      return '已回答 · ' + questions[0].title;
    });
  }
  return <Card><form className="tm-stack" onSubmit={submit}>
    {questions.map(q => <Fieldset key={q.qid} disabled={model.locked} legend={q.title}>
      {q.type === 'text' || q.type === 'time'
        ? <Input name={q.qid} label={q.type === 'time' ? '当地时间' : '你的回答'} required
            type={q.type === 'time' ? 'datetime-local' : 'text'} maxLength={500}/>
        : <>
          {q.options.map(o => <label key={o.id}><input name={q.qid} value={o.id}
            type={q.type === 'select' ? 'radio' : 'checkbox'}/> {o.label}</label>)}
          {q.allowOther && <Input name={q.qid + '-other'} label="其他" maxLength={500}/>}
        </>}
    </Fieldset>)}
    <Button type="submit" disabled={model.locked}>提交回答</Button>
  </form></Card>;
}

export default function CheckIn({ prepareTask }) {
  const inbox = useVerified('proactive/inbox?peek=1');
  const asks = useVerified('asks?conversationId=main');
  const [hidden, hide] = useState([]);
  const cards = inbox.data?.items.filter(item => !hidden.includes(item.id)) || [];
  const rows = asks.data?.items.filter(row => row.status === 'pending') || [];
  const visible = cards.length || rows.length;
  function reply(item) {
    inbox.run(signal => api('proactive/ask', 'POST', {}, signal), ({ items }, evaluation) => {
      if (!evaluation.ok || !items.some(i => i.id === item.id)) throw Error('提示已过期，请重新查看。');
      prepareTask({ id: 'main', proactive: true, text: '展开说说：' + item.text });
    });
  }
  if (!visible && !inbox.busy && !asks.busy && !inbox.error && (!asks.error || asks.disabled) && !asks.notice) return null;
  return <section className="tm-stack" aria-label="该说的话">
    {!!visible && <h2>该说的话</h2>}
    <RequestState {...inbox} fallback="正在核对提示…"/>
    {cards.map(item => <Card key={item.id}>
      <h3>{item.title || '我注意到'}</h3>
      <p className="tm-pre">{item.text}</p>
      <p className="subtle">{new Date(item.createdAt).toLocaleString('zh-CN')} · 回应会打开主对话草稿，忽略仅本次有效。</p>
      <div className="tm-actions">
        <Button disabled={inbox.locked} onClick={() => reply(item)}>回应</Button>
        <Button disabled={inbox.locked} tone="quiet" onClick={() => hide(old => [...old, item.id])}>忽略</Button>
      </div>
    </Card>)}
    {!asks.disabled && <RequestState {...asks} fallback="正在核对主对话问答…"/>}
    {rows.map(row => <Questions key={row.askId} row={row} model={asks}/>)}
  </section>;
}
