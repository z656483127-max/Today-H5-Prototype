import { useEffect, useRef, useState } from 'react';
import { Button, Card } from '@/components/tomorrow/design';
import { api, useResource } from './api';
import { RequestState, Result } from './Shared';
import { useVerified } from './useVerified';
import Focus from './Focus';
import Planner from './Planner';
import { Archive } from './DailyCards';

const quick = ['今天还有什么安排？', '帮我整理今天的任务。', '今天有什么重要的事？', '帮我记一件事。'];

function Scene() {
  const model = useVerified('scene');
  function select(scene) {
    model.run(signal => api('scene', 'POST', { scene }, signal), fresh => {
      if (fresh.scene !== scene) throw Error('情境已变化，请重新核对。');
      return '已切换为' + fresh.label;
    });
  }
  return <Card>
    <p>此刻在哪 · 选一个，我按你现在的状况来</p>
    <RequestState {...model}/>
    {model.data && <div className="tm-actions" role="group" aria-label="此刻情境">
      {model.data.scenes.map(({ key, label }) => <Button key={key} disabled={model.locked}
        tone={model.data.scene === key ? 'primary' : 'quiet'} aria-pressed={model.data.scene === key}
        onClick={() => select(key)}>{label}</Button>)}
    </div>}
  </Card>;
}

function Briefs() {
  const resource = useResource('briefs?timeZone=Asia%2FShanghai');
  return <Card>
    <h2>今日简报</h2>
    <Result resource={resource}>{({ morning, evening, health }) =>
      morning || evening || health ? <>
        {morning && <p>早报 · {morning}</p>}
        {evening && <p>晚报 · {evening}</p>}
        {health && <p>健康 · {health}</p>}
      </> : <p>今天还没有简报。</p>}</Result>
  </Card>;
}

function Live({ tasks, visible, go }) {
  const [time, update] = useState(() => new Date());
  const [snapshot, set] = useState(null);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    let reading = false;
    async function refresh() {
      if (document.hidden || reading) return;
      reading = true;
      const records = await Promise.allSettled(['calendar', 'memory?scope=global'].map(
        path => api(path, 'GET', undefined, controller.signal)
      ));
      if (!controller.signal.aborted) set({ calendar: records[0].value?.items, facts: records[1].value?.items });
      reading = false;
    }
    function tick() { if (!document.hidden) update(new Date()); }
    function resume() { tick(); refresh(); }
    resume();
    const clock = setInterval(tick, 30000);
    const data = setInterval(() => {
      if (!document.hidden) {
        refresh();
        tasks.reload();
      }
    }, 60000);
    document.addEventListener('visibilitychange', resume);
    return () => {
      controller.abort();
      clearInterval(data);
      clearInterval(clock);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [visible]);
  const sameDay = timestamp => timestamp && new Date(timestamp).toDateString() === time.toDateString();
  const items = tasks.data?.items;
  const pending = items?.filter(t => t.disposition === 'pending');
  const next = [
    ...(pending || []).map(t => ({ title: t.title, at: Number(t.dueAt) })),
    ...(snapshot?.calendar || []).filter(t => !t.expired).map(t => ({ title: t.title, at: Date.parse(t.startAt || t.when) })),
  ].filter(t => t.at >= +time - 1800000).sort((a, b) => a.at - b.at)[0];
  const stats = [
    ['今天完成', items?.filter(t => t.disposition === 'done' && sameDay(t.completedAt)).length],
    ['新增记忆', snapshot?.facts?.filter(t => sameDay(t.createdAt || t.updatedAt)).length],
    ['待处置', pending?.length],
  ];
  return <section aria-label="实时组件">
    <Card>
      <strong>现在 / 接下来</strong>
      <p><b className="td-clock">{time.toTimeString().slice(0, 5)}</b>　{time.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' })}</p>
      <p>{next ? next.title + ' · ' + new Date(next.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) :
        !snapshot || tasks.error || !snapshot.calendar || !pending ? '接下来暂时没取到' : '接下来没有日程或到期的任务'}</p>
      <p className="subtle">{next ? (next.at > +time ? '还有 ' : '已开始 ') + Math.round(Math.abs(next.at - time) / 60000) + ' 分钟' :
        snapshot && (!snapshot.calendar || tasks.error) ? '实时数据暂时读不到，正在自动重试' : '30 秒自动刷新'}</p>
    </Card>
    <Card>
      <div className="tm-actions"><strong>今日进展</strong><Button tone="quiet" onClick={() => go('tasks')}>任务页 ›</Button></div>
      <div className="td-stats">{stats.map(([label, value]) =>
        <div key={label}><strong>{value ?? '—'}</strong>{label}</div>)}</div>
      <p className="subtle">{snapshot && (!snapshot.facts || tasks.error) ? '部分计数没读到，正在自动重试' : '60 秒拉一次计数'}</p>
    </Card>
  </section>;
}

export default function TodayMore({ tasks, visible, go, prepareTask, tool, onHandled }) {
  const [archive, toggle] = useState(false);
  const [target, set] = useState(null);
  const planner = useRef(null);
  const focus = useRef(null);
  function draft(text) { prepareTask({ id: 'main', daily: true, text }); }
  useEffect(() => {
    if (visible && tool) {
      set({ name: tool });
      onHandled?.();
    }
  }, [tool, visible]);
  useEffect(() => {
    if (!target) return;
    const section = target.name === 'stats' ? planner : focus;
    section.current.querySelector('[role=tab][aria-selected=true]')?.focus();
    section.current.scrollIntoView({ block: 'start' });
  }, [target]);
  return <>
    <div ref={planner}>
      <h2>习惯与目标</h2>
      <Planner key={target?.name === 'stats' ? 'stats' : 'regular'} initial={target?.name === 'stats' ? 'reviews' : 'events'}/>
    </div>
    <div className="tm-actions" aria-label="快捷入口">{quick.map(text =>
      <Button key={text} tone="quiet" onClick={() => draft(text)}>{text}</Button>)}</div>
    <Live tasks={tasks} visible={visible} go={go}/>
    <details><summary>发现与资料</summary>
      <div className="tm-actions">
        <Button tone="quiet" onClick={() => set({ name: 'insight' })}>照见</Button>
        <Button tone="quiet" onClick={() => go('mine', 'relations')}>关系</Button>
        <Button tone="quiet" onClick={() => go('memory')}>去记忆页</Button>
      </div>
    </details>
    <Briefs/>
    <Scene/>
    <div ref={focus}>
      <h2>今日关注</h2>
      <Focus key={target?.name === 'insight' ? 'insight' : 'feed'} initial={target?.name === 'insight' ? 'board' : 'feed'}/>
    </div>
    <h2>接下来</h2>
    <Result resource={tasks}>{({ items }) => {
      const pending = items.filter(t => t.disposition === 'pending').slice(0, 4);
      return pending.length ? pending.map(t => <Card key={t.id}>
        <a href={'/tomorrow.html?tab=tasks&taskId=' + encodeURIComponent(t.id)}>{t.title}</a>
        <p>{t.summary}</p>
      </Card>) : <p>最近没有待办。</p>;
    }}</Result>
    <Button tone="quiet" aria-expanded={archive} onClick={() => toggle(!archive)}>往期简报</Button>
    {archive && <Archive onAction={action => {
      if (action?.action === 'chat.composer.fill' && typeof action.payload?.text === 'string') draft(action.payload.text);
    }}/>}
    <p><a href="/tomorrow.html?tab=today">在经典版查看计划 →</a></p>
  </>;
}
