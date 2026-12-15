import { useState } from 'react';
import { Select } from '@/components/tomorrow/design';
import { api } from './api';
import { RequestState } from './Shared';

const actions = {
  pending: ['complete','defer','reschedule','cancel'],
  deferred: ['restore','reschedule','cancel'],
  done: ['restore','remove'],
  cancelled: ['remove'],
};
const actionNames = { complete: '完成', defer: '延后', restore: '恢复', reschedule: '改时间', cancel: '取消', remove: '删除' };
const status = { running: '执行中', succeeded: '整理完成', failed: '执行失败', queued: '排队中', needs_reconciliation: '结果待核对', canceled: '已取消' };
const state = { pending: '待处置', done: '已完成', deferred: '延后', cancelled: '已取消' };
const push = { deferred_dnd: '已延后', suppressed: '已压下', quarantined: '待处理', not_run: '未推送', unknown: '未知' };
const priorities = { high: '高', med: '中', low: '低' };
const groups = [
  ['今天 / 逾期还能补', ['today','due','overdue']],
  ['接下来', ['upcoming','open','routine','snoozed']],
  ['问一句', ['confirm']],
  ['已过期 / 较早', ['review','dormant']],
];

const slots = { 5:'凌晨', 8:'早上', 10:'上午', 12:'中午', 14:'下午', 18:'傍晚', 19:'晚上', 22:'夜里' };
const dayMs = 86400000;
const beijing = 28800000;
function created(iso, now) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(+d)) return '';
  const minutes = (now - d) / 60000;
  return '建了 ' + (minutes < 1 ? '刚刚' : minutes < 60 ? Math.floor(minutes) + ' 分钟前' :
    minutes < 1440 ? Math.floor(minutes / 60) + ' 小时前' : (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日');
}

function relative(diff) {
  const m = Math.round(Math.abs(diff) / 60000);
  const h = Math.round((m % 1440) / 60);
  return (diff >= 0 ? '还有 ' : '已过 ') + (m < 1 ? '不到 1 分钟' : m < 60 ? m + ' 分钟' :
    m < 1440 ? Math.floor(m / 60) + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : '') :
    Math.floor(m / 1440) + ' 天' + (h ? ' ' + h + ' 小时' : ''));
}

// Day and time-slot tasks contain internal hour cutoffs. Never display those as exact deadlines.
export function dueText({ dueAt, duePrecision, createdAt }) {
  const now = Date.now();
  if (!Number.isFinite(dueAt) || !dueAt) return ['时间待确认', created(createdAt, now)];
  const d = new Date(dueAt + beijing);
  const day = (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日';
  const days = Math.floor(+d / dayMs) - Math.floor((now + beijing) / dayMs);
  const rel = days === 0 ? '今天' : days === 1 ? '明天' : days === -1 ? '昨天' :
    (days > 0 ? '还有 ' : '已过 ') + Math.abs(days) + ' 天';
  if (duePrecision === 'day') return [day + ' · 全天', rel];
  if (duePrecision === 'slot') return [day + ' · ' + (slots[d.getUTCHours()] || '时段'), rel];
  if (duePrecision === 'week') {
    const weekday = new Date(now + beijing).getUTCDay() || 7;
    return [(days > 7 - weekday ? '下周' : '本周') + '（截止 ' + day + '）', rel];
  }
  return [day + ' ' + d.toISOString().slice(11,16), relative(dueAt - now)];
}

export function titleOf(task) {
  const items = task.result?.items;
  return (items?.length === 1 && items[0].what?.trim()) || task.name || task.title || task.result?.title || task.id;
}

function subtitleOf(task) {
  const items = task.result?.items;
  if (!items?.length) return (task.description || task.summary || '').slice(0,60);
  if (items.length === 1 && items[0].when) return items[0].when;
  return items.slice(0,3).map(item => item.what + (item.when ? '（' + item.when + '）' : '')).join('；') +
    (items.length > 3 ? ' 等 ' + items.length + ' 项' : '');
}

function Priority({ value }) {
  return priorities[value] && <span className="tk-tag" data-kind={value}>{priorities[value]}</span>;
}

export function Badges({ task }) {
  const disposition = task.disposition || 'pending';
  const label = disposition === 'deferred' && task.salience ?
    (task.salience.phase === 'snoozed' ? '晚点再说' : '延后过') : state[disposition];
  return <span className="tk-tags">
    <Priority value={task.priority}/>
    <span className="tk-tag" data-kind={task.status}>{status[task.status] || '排队中'}</span>
    <span className="tk-tag" data-kind={disposition}>{label}</span>
    {push[task.deliveryState] && <span className="tk-tag">推送 · {push[task.deliveryState]}</span>}
  </span>;
}

function Timing({ task }) {
  const key = 'task:' + task.id;
  const [poor, expand] = useState(false);
  const [result, set] = useState({});
  function recorded() {
    try { return JSON.parse(localStorage.getItem('tm-tf-done') || '[]'); } catch { return []; }
  }
  const [already] = useState(() => recorded()?.includes?.(key));
  if (already || !task.dueAt || task.dueAt > Date.now() || Date.now() - task.dueAt > dayMs ||
    ['done','cancelled'].includes(task.disposition)) return null;
  async function submit(reason) {
    if (result.busy) return;
    set({ busy: true });
    const verdict = reason ? 'poor' : 'well';
    try {
      const receipt = await api('timing/feedback', 'POST', { targetKind:'task', targetId:task.id, verdict, reason,
        deliveredAt:new Date(task.dueAt).toISOString() });
      if (!receipt.ok || receipt.item?.targetId !== task.id || receipt.item.verdict !== verdict) throw Error('没记上，稍后再试');
      try { localStorage.setItem('tm-tf-done', JSON.stringify([...recorded(),key].slice(-200))); } catch {}
      set({ notice: reason ? '记下了。同一个时段说过两次不合适，我就先不在那个时段主动找你（到点的提醒照常）。' : '好，记下了。' });
    } catch (e) { set({ error:e.message }); }
  }
  return <div className="tk-timing">
    <RequestState {...result} fallback="记下中…"/>
    {!result.busy && !result.notice && (poor ? <>
      <span>哪里不合适？</span>
      <button onClick={() => submit('too_early')}>太早了</button>
      <button onClick={() => submit('too_late')}>太晚了</button>
      <button onClick={() => submit('bad_moment')}>这会儿不方便</button>
    </> : <>
      <span>这个时候提醒你，合适吗？</span>
      <button onClick={() => submit()}>合适</button><button onClick={() => expand(true)}>不合适</button>
    </>)}
  </div>;
}

function TaskCard({ task, inspect, run, busy }) {
  const title = titleOf(task);
  const [due, rel] = dueText(task);
  const subtitle = subtitleOf(task);
  const quick = actions[task.disposition || 'pending'] || [];
  return <article className="tk-card" aria-label={title}>
    <button className="tk-open" aria-label={'查看任务：' + title} onClick={() => inspect(task.id)}>
      <span className="tk-title"><strong>{title}</strong><span>{rel}</span>
        {task.salience?.label && <span className="tk-tag" data-kind="pending">{task.salience.label}</span>}</span>
      <span className="tk-sub">到期 {due}{subtitle && ' · ' + subtitle}</span>
      <Badges task={task}/>
      {task.status === 'failed' && <span className="tk-sub">失败原因：{task.error?.message || '未知'}</span>}
    </button>
    <div className="tk-quick">
      {quick.map(action => <button key={action} disabled={busy || !Number.isInteger(task.version) || task.version < 1}
        onClick={() => run(task,action)}>{actionNames[action]}</button>)}
      <button onClick={() => inspect(task.id)}>查看</button>
    </div>
    <Timing task={task}/>
  </article>;
}

export function List({ items, query, project, ...rest }) {
  const muted = items.filter(t => t.disposition === 'muted').length;
  const visible = items.filter(t => t.disposition !== 'muted' && (!project || t.projectId === project) && matches(t, query));
  const buckets = groups.map(() => []);
  for (const task of visible) {
    const index = groups.findIndex(([,phases]) => phases.includes(task.salience?.phase));
    buckets.at(index).push(task);
  }
  return <>
    {buckets.map((rows, i) => {
      if (!rows.length) return null;
      const title = groups[i][0];
      const cards = <div className="tk-cards">{rows.map(t => <TaskCard key={t.id} task={t} {...rest}/>)}</div>;
      return i === groups.length - 1 && !query ? <details key={title} className="tk-group">
        <summary>{title} · {rows.length} 条</summary>{cards}
      </details> : <section key={title} className="tk-group"><h2>{title}</h2>{cards}</section>;
    })}
    {!visible.length && <p role="status" className="tk-empty">{query ? '没有匹配的任务。' :
      '现在没有待处理的任务。在对话里交代一件事，我会建成任务留在这里。'}</p>}
    {!!muted && <p className="tk-empty">{muted} 项已不再提，不出现在这里；在记忆页「不再提」里能恢复。</p>}
  </>;
}

function matches(task, query) {
  return [task.title, titleOf(task)].some(text => text?.toLowerCase().includes(query.trim().toLowerCase()));
}

export function ProjectDot({ color }) {
  return /^#[a-f\d]{3,8}$/i.test(color) && <svg width="8" height="8" aria-hidden="true"><circle cx="4" cy="4" r="4" fill={color}/></svg>;
}

export function Board({ columns, projects, busy, inspect, move, query, run }) {
  const [over, highlight] = useState('');
  if (!columns.length) return <p role="status" className="tk-empty">看板还没有列数据。</p>;
  return <div className="tk-board">{columns.map((col, index) => {
    const items = col.items.filter(t => matches(t, query));
    return <section key={col.key} data-over={over === col.key}
      onDragOver={e => { e.preventDefault(); highlight(col.key); }}
      onDragLeave={() => highlight('')}
      onDrop={e => {
        e.preventDefault();
        highlight('');
        const id = e.dataTransfer.getData('application/x-tomorrow-task');
        if (columns.some(c => c.key !== col.key && c.items.some(t => t.id === id))) move(id, col.key);
      }}>
      <h2>{col.title} · {items.length}</h2>
      {!items.length && <p className="tk-sub">{query ? '没有匹配的任务。' : '这一列还没有任务'}</p>}
      {items.map(t => {
        const project = projects.find(p => p.id === t.projectId);
        const title = t.title || t.name || t.id;
        return <article key={t.id} draggable={!busy} className="tk-board-card" aria-label={title}
          onDragStart={e => e.dataTransfer.setData('application/x-tomorrow-task', t.id)}>
          <button className="tk-open" aria-label={'任务：' + title + '，可拖到其它列，Alt+左右方向键也可移动'}
            onClick={() => inspect(t.id)} onKeyDown={e => {
              if (!e.altKey || !['ArrowLeft','ArrowRight'].includes(e.key)) return;
              e.preventDefault();
              const next = columns[index + (e.key === 'ArrowRight' ? 1 : -1)];
              if (next) move(t.id, next.key);
            }}>
            <span className="tk-title"><strong>{title}</strong><Priority value={t.priority}/></span>
            {!!t.tags?.length && <span className="tk-tags">{t.tags.slice(0,3).map(tag => <span key={tag} className="tk-tag">{tag}</span>)}</span>}
            {project && <span className="tk-sub"><ProjectDot color={project.color}/> {project.name}</span>}
            {t.dueAt != null && <span className="tk-sub">{dueText(t)[1]}</span>}
            {!!t.dependsOn?.length && <span className="tk-sub">依赖 {t.dependsOn.length} 项</span>}
          </button>
          <details>
            <summary>操作</summary>
            <Select label="移动到" disabled={busy} value={col.key} onChange={e => move(t.id,e.target.value)}>
              {columns.map(c => <option key={c.key} value={c.key}>{c.title}</option>)}
            </Select>
            {actions[t.disposition || 'pending']?.includes('reschedule') && Number.isInteger(t.version) && t.version > 0 &&
              <button disabled={busy} onClick={() => run(t,'reschedule')}>改时间</button>}
          </details>
        </article>;
      })}
    </section>;
  })}</div>;
}
