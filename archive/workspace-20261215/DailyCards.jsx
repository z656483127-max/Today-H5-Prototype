import { useEffect, useRef, useState } from 'react';
import { Button, Card } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { api, useResource } from './api';
import { RequestState, Result, Empty } from './Shared';
import { useVerified } from './useVerified';
import DailyWidget from './DailyWidget';

const slots = { morning: '早间', evening: '晚间' };
export function Archive({ onAction }) {
  const [cursor, change] = useState(null);
  const resource = useResource('tck/batches?limit=5' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
  return <Result resource={resource}>{data => <>
    {!data.items.length && <Empty>暂无往期简报。</Empty>}
    {data.items.map(batch => <details key={batch.dayKey + batch.slot}>
      <summary>{batch.dayKey} {slots[batch.slot]} · {batch.count} 张</summary>
      {batch.cards.map(c => <Card key={c.hash}>
        <strong>{c.title}</strong>
        {c.hidden ? <p>已隐藏</p> : <DailyWidget hash={c.hash} onAction={onAction}/>}
      </Card>)}
    </details>)}
    {data.hasMore && data.nextCursor && <Button onClick={() => change(data.nextCursor)}>更早简报</Button>}
    {cursor && <Button onClick={() => change(null)}>返回最近一期</Button>}
  </>}</Result>;
}

export default function DailyCards({ prepareTask, tasks }) {
  const model = useVerified('tck/today');
  const { data, locked } = model;
  const ask = useDialog();
  const [expanded, expand] = useState([]);
  const [generating, begin] = useState(false);
  const [hint, tell] = useState('');
  const [seenError, warn] = useState('');
  const failed = useRef(new Set());
  const generation = useRef(null);

  async function seen(hash) {
    try {
      const result = await api('tck/seen', 'POST', { hashes: [hash] });
      if (!Number.isInteger(result.marked)) throw Error();
      const current = await api('tck/today');
      if (!current.items.some(card => card.hash === hash)) return;
      failed.current.delete(hash);
    } catch { failed.current.add(hash); }
    warn(failed.current.size ? '已读记录暂未确认。' : '');
  }
  function generate(auto = false) {
    if (locked || generation.current) return;
    tell('');
    model.run(async signal => {
      const job = new AbortController();
      generation.current = job;
      begin(true);
      const timeout = setTimeout(() => job.abort('timeout'), 120000);
      try {
        return await api('tck/generate', 'POST', auto ? { auto: true } : {}, AbortSignal.any([signal, job.signal]));
      } catch (e) {
        if (job.signal.aborted) throw Error((job.signal.reason === 'timeout' ? '生成超时' : '已停止等待') +
          '，后台可能仍在生成，请先刷新卡片。');
        throw e;
      } finally {
        generation.current = null;
        clearTimeout(timeout);
        begin(false);
      }
    }, (fresh, r) => {
      if (!r.items?.length || !r.items.every(c => fresh.items.some(i => i.hash === c.hash))) throw Error('没有读到新卡片。');
      return auto ? '' : '已生成并核实 ' + r.items.length + ' 张卡片' + (r.quota ? ' · 今日已用 ' + r.quota.used + '/' + r.quota.limit : '');
    });
  }
  function onAction(action) {
    if (action?.action === 'chat.composer.fill' && typeof action.payload?.text === 'string') {
      prepareTask({ id: 'main', daily: true, text: action.payload.text });
    } else tell('请到任务详情核对并打开来源。');
  }
  async function feedback(item, action) {
    if (action === 'done' && !await ask('标为已处理？关联待办也可能被标为完成。')) return;
    if (action === 'restore' && item.action === 'done' && !await ask('找回卡片？关联任务也可能恢复待办。')) return;
    const body = action === 'unpin' ? { action, pinId: item.id } : { action, hash: item.hash };
    model.run(signal => api('tck/feedback', 'POST', body, signal), (fresh, r) => {
      const hidden = fresh.hidden?.some(h => h.hash === item.hash && h.action === action);
      const visible = fresh.items.some(c => c.hash === item.hash);
      if (action === 'pin' || action === 'unpin') {
        const ids = r.items.map(pin => pin.id);
        if (!fresh.pins || fresh.pins.length !== ids.length || fresh.pins.some(p => !ids.includes(p.id))) throw Error('常驻主题已变更。');
        return '常驻主题已更新。';
      }
      if (r.action !== action || r.hash !== item.hash || (['done','dismiss'].includes(action) ? !hidden : !visible)) {
        throw Error('卡片状态有变化，请核对最新列表。');
      }
      if (r.taskSync?.length) tasks.reload();
      if (r.taskSync?.some(t => !t.ok)) return '卡片已更新，关联任务未全部同步，请到任务页核对。';
      return action === 'restore' ? '已找回卡片。' : action === 'useful' ? '服务端已接收有用反馈。' : '已隐藏卡片。';
    });
  }
  // Share the classic per-browser day/slot key. A failed storage write must never
  // result in an unbounded generation loop. Keep paused and dismissed cards quiet.
  useEffect(() => {
    if (!data?.dayKey || !data.currentSlot || locked || data.paused || model.error || model.notice ||
        data.slot === data.currentSlot || data.hidden?.length || data.resolved?.length) return;
    const key = 'tck.autogen.' + data.dayKey + '.' + data.currentSlot;
    try {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, '1');
    } catch { return; }
    generate(true);
  }, [data, locked]);
  if (model.disabled) return null;
  return <section className="td-cards" aria-label="每日卡片">
    <RequestState {...model} fallback={generating ? '正在生成简报，请稍候…' : '正在核对卡片…'}/>
    {hint && <p role="status">{hint}</p>}
    {generating && <Button tone="quiet" onClick={() => generation.current?.abort('stop')}>停止等待</Button>}
    {data && <>
      {data.paused && <p>简报已暂停，手动生成可恢复。</p>}
      <div className="td-refresh">
        <button type="button" aria-label="生成今日卡片" disabled={locked} onClick={() => generate()}
          title={data.updatedAt ? '更新于 ' + new Date(data.updatedAt).toLocaleString('zh-CN') : '生成今日卡片'}>刷新</button>
      </div>
      <RequestState error={seenError} retry={() => failed.current.forEach(seen)}/>
      {data.pins?.map(pin => <Button key={pin.id} disabled={locked} tone="quiet"
        onClick={() => feedback(pin,'unpin')}>取消常驻 · {pin.title}</Button>)}
      {!data.items.length && !data.hidden?.length && !data.resolved?.length && !locked &&
        <Empty>今天还没有可显示的卡片。</Empty>}
      {data.items.map(item => {
        const check = tasks.data?.items.some(t => t.salience?.phase === 'confirm' && item.meta?.factIds?.includes('task:' + t.id));
        const show = expanded.includes(item.hash);
        return <article key={item.hash + item.createdAt} aria-label={item.title} className="td-card">
          <DailyWidget hash={item.hash} title={item.title} seen={seen} onAction={onAction}/>
          <div className="td-actions">
            <button disabled={locked} onClick={() => feedback(item, 'dismiss')}>{check ? '不要了' : '不想看'}</button>
            {(check || show) && <button disabled={locked} onClick={() => feedback(item, 'done')}>{check ? '办了' : '已处理'}</button>}
            <button disabled={locked} onClick={() => feedback(item, 'useful')}>有用</button>
            {show && <button disabled={locked} onClick={() => feedback(item, 'pin')}>每天给我看这个</button>}
            <button aria-label="更多操作" aria-expanded={show}
              onClick={() => expand(list => show ? list.filter(h => h !== item.hash) : [...list, item.hash])}>…</button>
          </div>
          {show && <div className="subtle">
            {item.meta?.why && <p>{item.meta.why}</p>}
            <p>{data.dayKey} {slots[data.slot]}</p>
            <Button tone="quiet" disabled={locked} onClick={model.retry}>刷新卡片</Button>
          </div>}
        </article>;
      })}
      {!!data.hidden?.length && <details><summary>已隐藏 {data.hidden.length} 张</summary>
        {data.hidden.map(item => <Button key={item.hash} tone="quiet" disabled={locked}
          onClick={() => feedback(item,'restore')}>找回 · {item.title}</Button>)}</details>}
      {!!data.resolved?.length && <p>已办完 · {data.resolved.map(c => c.title).join('、')}</p>}
    </>}
  </section>;
}
