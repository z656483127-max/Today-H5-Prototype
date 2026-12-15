import { useState } from 'react';
import { Button, Input, Select } from '@/components/tomorrow/design';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { api } from './api';
import { RequestState } from './Shared';
import { useVerified } from './useVerified';

const week = [...'日一二三四五六'];
const zone = { timeZone: 'Asia/Shanghai' };
const dateOf = date => date.toLocaleDateString('sv-SE', zone);

function nextTime(iso) {
  const date = new Date(iso);
  const day = dateOf(date);
  const dayName = day === dateOf(new Date()) ? '今天' : day === dateOf(new Date(Date.now() + 86400000)) ?
    '明天' : date.toLocaleDateString('zh-CN', { ...zone, month: 'long', day: 'numeric', weekday: 'short' });
  return dayName + ' ' + date.toLocaleTimeString('zh-CN', { ...zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

function scheduleOf(repeat, at, date) {
  if (repeat === 'once') return { type: 'once', at, date };
  if (repeat === 'daily') return { type: 'daily', at };
  return { type: 'weekly', at, days: repeat === 'work' ? [1,2,3,4,5] : repeat === 'weekend' ? [0,6] : [Number(repeat.slice(1))] };
}

function matches(a, b) {
  return a.type === b.type && a.at === b.at && (a.type !== 'once' || a.date === b.date) &&
    (a.type !== 'weekly' || [...a.days].sort().join() === b.days.join());
}

export default function TaskRoutines() {
  const state = useVerified('routines');
  const items = state.data?.items;
  const [repeat, setRepeat] = useState('daily');
  const [duplicate, warn] = useState(false);
  const ask = useDialog();
  function add(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const title = data.get('title').trim();
    if (!title) return form.elements.namedItem('title').focus();
    const schedule = scheduleOf(repeat, data.get('at'), data.get('date'));
    if (items.some(r => title === r.title && matches(r.schedule, schedule))) return warn(true);
    state.run(signal => api('routines', 'POST', { title, schedule }, signal), (list, receipt) => {
      if (!list.items.some(r => r.id === receipt.routine.id && title === r.title && matches(r.schedule, schedule))) {
        throw Error('暂时没有读到新增提醒。');
      }
      form.reset();
      setRepeat('daily');
      return '已添加，到点提醒你';
    });
  }
  async function change(r, remove) {
    if (remove && !await ask('删除这个定时任务？', { danger: true })) return;
    warn(false);
    const body = remove ? undefined : { enabled: !r.enabled };
    state.run(signal => api('routines/' + encodeURIComponent(r.id), remove ? 'DELETE' : 'PATCH', body, signal),
      (list, receipt) => {
        const row = list.items.find(item => item.id === r.id);
        if (remove ? row || !receipt.removed : row?.enabled !== body.enabled) throw Error('提醒状态未同步。');
        return remove ? '已删除' : '已更新';
      });
  }

  return <details className="tk-routines">
    <summary><strong>定时任务</strong><span>{state.error ? '暂时没取到' : !items ? '读取中…' :
      items.length ? items.length + ' 个' : '每天 / 每周固定提醒'}</span></summary>
    <RequestState {...state} fallback={items ? '正在核对提醒…' : '正在读取提醒…'}/>
    {items && <>
      {items.map(r => <div className="tk-routine" key={r.id}>
        <span>{r.title}<small>{r.scheduleText?.replace(/^每周 一、二、三、四、五/, '工作日').replace(/^每周 (日、六|六、日)/, '周末')}
          {!r.enabled ? ' · 已暂停' : r.nextRunAt && ' · 下次 ' + nextTime(r.nextRunAt)}</small></span>
        <Button tone="quiet" disabled={state.locked} onClick={() => change(r, false)}>{r.enabled ? '暂停' : '开启'}</Button>
        <Button tone="quiet" disabled={state.locked} onClick={() => change(r, true)}>删除</Button>
      </div>)}
      <form onSubmit={add} onChange={() => warn(false)}>
        <fieldset disabled={state.locked}>
          <Input label="提醒内容" name="title" placeholder="比如：吃维生素" maxLength={40} required/>
          <Select label="重复" name="repeat" value={repeat} onChange={e => setRepeat(e.target.value)}>
            <option value="daily">每天</option><option value="work">工作日</option><option value="weekend">周末</option>
            {week.map((day, i) => <option key={day} value={'w' + i}>每周{day}</option>)}
            <option value="once">只提醒一次</option>
          </Select>
          {repeat === 'once' && <Input label="日期" name="date" type="date" defaultValue={dateOf(new Date())} required/>}
          <Input label="时间（北京时间）" name="at" type="time" defaultValue="09:00" required/>
          <Button type="submit">添加</Button>
        </fieldset>
        {duplicate && <p role="alert">已经有一个一样的了</p>}
      </form>
    </>}
  </details>;
}
