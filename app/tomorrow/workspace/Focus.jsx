import Discover from './Discover';
import { Button, Card, Fieldset, Select, Tabs } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import Incremental from './Incremental';
import { useState } from 'react';
import { api, useResource } from './api';
import { Empty, Result } from './Shared';

const labels = { rating: '评价', dismiss: '忽略', not_interested: '不感兴趣' };
const decisions = { give_now: '现在关注', give_brief: '简报', later: '稍后', skip: '暂不推送' };

const recommended = item => !item.suppressed && ['give_now', 'give_brief'].includes(item.decision);
const timingOptions = { well: '合适', too_early: '太早了', too_late: '太晚了', bad_moment: '现在不方便' };

async function feedbackRequest(path, method, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    return await api(path, method, body, controller.signal);
  } catch (error) {
    if (controller.signal.aborted) throw Error('请求超时，提交结果未知，请刷新核对。');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function Timing({ taskId }) {
  const [busy, lock] = useState(false);
  const [saved, select] = useState('');
  const [error, fail] = useState('');
  async function submit(value) {
    if (busy || saved === value) return;
    lock(true);
    fail('');
    const answer = value === 'well' ? { verdict: 'well' } : { verdict: 'poor', reason: value };
    try {
      const result = await feedbackRequest('timing/feedback', 'POST', { targetKind: 'card', targetId: taskId, ...answer });
      if (!result.ok || result.item?.targetId !== taskId || result.item.verdict !== answer.verdict ||
        (answer.reason && result.item.reason !== answer.reason)) throw Error('未确认时机反馈，请重试。');
      select(value);
    } catch (err) { fail(err.message); }
    finally { lock(false); }
  }
  return <Fieldset disabled={busy}>
    <legend>现在提醒你合适吗？</legend>
    <p className="subtle">会影响主动提醒时段，同一卡片以最后一次提交为准。</p>
    <div className="tm-actions">{Object.entries(timingOptions).map(([value, label]) =>
      <Button key={value} tone={saved === value ? 'primary' : 'quiet'} aria-pressed={saved === value}
        disabled={saved === value} onClick={() => submit(value)}>{label}</Button>)}</div>
    <p role="status">{busy ? '正在提交…' : error || (saved && '已记录时机反馈 · ' + timingOptions[saved])}</p>
  </Fieldset>;
}

function Feedback({ item, reasons, savedRows }) {
  const [rows, update] = useState(() => savedRows.get(item.id) || item.feedbackItems || []);
  function setRows(next) {
    savedRows.set(item.id, next);
    update(next);
  }
  const [reasonCode, choose] = useState('');
  const [busy, lock] = useState(false);
  const [message, notify] = useState('');
  async function change(kind, id, rating = 'up') {
    if (busy) return;
    lock(true);
    notify('');
    try {
      if (id) {
        // Older IDs may contain path separators or reserved segments.
        const result = /^[a-zA-Z0-9_-]+$/.test(id)
          ? await feedbackRequest('feedback/' + id, 'DELETE')
          : await feedbackRequest('feedback', 'DELETE', { id });
        if (!result.removed) throw Error('未确认撤回，请刷新核对。');
        setRows(rows.filter(row => row.id !== id));
        notify('已撤回反馈');
      } else {
        const extra = kind === 'rating' ? (rating === 'down' ? { rating, helpfulness: 'no' } : { rating }) : { reasonCode: reasonCode || undefined };
        const { feedback } = await feedbackRequest('feedback', 'POST', { taskId: item.id, kind, ...extra });
        if (!feedback?.feedbackId) throw Error('未收到反馈编号，请刷新核对。');
        setRows([...rows, { kind, id: feedback.feedbackId, helpfulness: extra.helpfulness, reasonLabel: reasons[extra.reasonCode] }]);
        choose('');
        notify('已记录反馈');
      }
    } catch (err) {
      notify(id && err.status === 404 ? '找不到这条反馈，请刷新信息流核对。' : err.message);
    }
    finally { lock(false); }
  }
  const has = kind => rows.some(row => row.kind === kind);
  return <div className="tm-stack">
    {rows.filter(row => row.id && Object.hasOwn(labels, row.kind)).map(row =>
      <div className="tm-actions" key={row.id}>
        <Button tone="quiet" disabled={busy} onClick={() => change(row.kind, row.id)}>撤回{labels[row.kind]}</Button>
        {row.kind === 'rating' && row.helpfulness === 'no' && <span>没帮助</span>}
        {row.reasonLabel && <span>{row.reasonLabel}</span>}
      </div>)}
    {!has('rating') && <div className="tm-actions">
      <Button disabled={busy} tone="quiet" onClick={() => change('rating')}>有用</Button>
      <Button disabled={busy} tone="quiet" onClick={() => change('rating', null, 'down')}>没帮助</Button>
    </div>}
    {(!has('dismiss') || !has('not_interested')) && <>
      {!!Object.keys(reasons).length && <Select label="忽略或不感兴趣的原因（可选）" value={reasonCode}
        disabled={busy} onChange={event => choose(event.target.value)}>
        <option value="">反馈原因（可选）</option>
        {Object.entries(reasons).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </Select>}
      <div className="tm-actions">{['dismiss', 'not_interested'].map(kind => !has(kind) &&
        <Button key={kind} disabled={busy} tone="quiet" onClick={() => change(kind)}>{labels[kind]}</Button>)}</div>
    </>}
    {message && <p role="status">{message}</p>}
  </div>;
}

function FeedCard({ item, reasons, savedRows }) {
  const { brief = {}, card } = item;
  const source = brief.source || card?.elements?.sources;
  const texts = [item.reason, ...(brief.evidence || []), source?.text].filter(s => typeof s === 'string' && s.trim());
  return <Card aria-label={item.title || card?.elements?.title || '今日动态'}>
    <p className="subtle">{item.suppressed ? '已减少推送' : decisions[item.decision]} {item.calendarLabel}</p>
    <h3>{item.title || card?.elements?.title || '今日动态'}</h3>
    <p>{brief.conclusion || card?.elements?.conclusion || item.summary}</p>
    {texts.length > 0 && <details><summary>查看依据</summary>
      {[...new Set(texts)].map((text, i) => <p key={i}>{text}</p>)}
    </details>}
    {brief.uncertainties?.filter(s => typeof s === 'string').map((s, i) => <p key={i}>待确认 · {s}</p>)}
    {/^https?:\/\//i.test(source?.url) && <a href={source.url} rel="noreferrer" target="_blank">阅读原文 ↗</a>}
    {item.id && <details>
      <summary>反馈与撤回</summary>
      <Feedback item={item} reasons={reasons} savedRows={savedRows}/>
      {recommended(item) && <Timing taskId={item.id}/>}
    </details>}
  </Card>;
}

function Feed() {
  const resource = useResource('feed?view=today');
  const [now, filter] = useState(false);
  // Retain confirmed changes while filters unmount cards. A reload starts a new snapshot.
  const [savedRows, resetRows] = useState(() => new Map());
  return <>
    <div className="tm-actions">
      <Button tone="quiet" aria-pressed={now} onClick={() => filter(!now)}>{now ? '显示全部' : '只看当前推荐'}</Button>
      <Button tone="quiet" onClick={() => { resetRows(new Map()); resource.reload(); }}>刷新信息流</Button>
    </div>
    <Result resource={resource}>{({ items, cardFeedbackReasons = {} }) => {
      const list = now ? items.filter(recommended) : items;
      return list.length ? <Incremental items={list}>{(item, i) =>
        <FeedCard key={item.id || i} item={item} reasons={cardFeedbackReasons} savedRows={savedRows}/>
      }</Incremental> : <Empty>暂时没有新动态。</Empty>;
    }}</Result>
  </>;
}

function Board() {
  const ask = useDialog();
  const resource = useResource('insight-board');
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  async function respond(recordId, outcome) {
    if (busy || (outcome === '不是' && !await ask('确认这条洞察不符合你的情况？确认后将永久归档。', { danger: true }))) return;
    lock(true);
    fail('');
    try {
      await api('insight-board', 'POST', { recordId, outcome });
      resource.reload();
    } catch (err) { fail(err.message); }
    finally { lock(false); }
  }
  return <>
    {error && <p role="alert">{error}</p>}
    <Result resource={resource}>{({ grid, outcomes }) => {
      const records = grid.flatMap(cell => cell.records).filter(row => row.outcome !== '不是');
      return records.length ? records.map(row => <Card key={row.id}>
        <h3>{row.type} · {row.layer}</h3>
        <p>{row.content}</p>
        {row.sourceQuote && <details><summary>查看原话</summary><p>{row.sourceQuote}</p></details>}
        <p className="subtle">{row.outcome ? '已回应 · ' + row.outcome : '尚未回应'}</p>
        <div className="tm-actions">{outcomes.map(value =>
          <Button key={value} tone={row.outcome === value ? 'primary' : 'quiet'} aria-pressed={row.outcome === value}
            disabled={busy || !row.id || row.outcome === value} onClick={() => respond(row.id, value)}>{value}</Button>)}</div>
      </Card>) : <Empty>暂无洞察记录。</Empty>;
    }}</Result>
  </>;
}

export default function Focus({ initial = 'feed' }) {
  const [view, select] = useState(initial);
  return <Tabs label="今日关注" value={view} onChange={select} items={[
    { key: 'feed', name: '信息流', content: <Feed/> },
    { key: 'board', name: '洞察板', content: <><Board/><Discover/></> },
  ]}/>;
}
