import { useState } from 'react';
import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useVerified } from './useVerified';
import { api } from './api';
import { RequestState } from './Shared';

const percent = value => value == null ? '暂无' : Math.round(value * 100) + '%';

function Period({ kind, select }) {
  const model = useVerified(kind === 'week' ? 'stats/weekly' : 'stats/monthly');
  const ask = useDialog();
  const [draft, preview] = useState(null);
  const data = model.data;
  const label = kind === 'week' ? '本周' : '本月';
  const report = draft || data?.report;
  const { taskCompletion: task, habitCheckin: habit, scheduleCount, memoryAdded } = data?.scorecard || {};

  async function generate() {
    const force = !!report && !report.stale;
    if (force && !await ask('重新生成会替换已有报告，可能消耗模型额度。继续吗？', { danger: true })) return;
    model.run(signal => api('review', 'POST', { kind, force }, signal), (latest, receipt) => {
      if (receipt.persisted === false) {
        preview(receipt.report);
        return '报告未保存，离开前请复制内容。';
      }
      if (!latest.report?.text || latest.report.text !== receipt.report?.text) throw Error('未读到对应的复盘。');
      preview(null);
      return '已更新复盘。';
    });
  }
  return <section className="pc-card pc-review" aria-label="复盘统计">
    <header className="pc-line">
      <div><b>{label}复盘</b><span>{data?.period.label}</span></div>
      <div className="pc-toggle">
        {['week', 'month'].map(k => <button key={k} className="pc-btn" aria-pressed={k === kind}
          disabled={model.busy} onClick={() => select(k)}>{k === 'week' ? '本周' : '本月'}</button>)}
      </div>
    </header>
    <RequestState {...model} fallback={data ? '正在生成并核对复盘…' : '正在读取统计…'}/>
    {data && <>
      <div className="pc-tiles">
        <div className="pc-card"><b>{percent(task.rate)}</b><span>任务完成率</span><span>完成 {task.done} / 涉及 {task.total}</span></div>
        <div className="pc-card"><b>{habit.available === false ? '未接入' : percent(habit.rate)}</b>
          <span>习惯打卡率</span><span>{habit.available === false ? '习惯功能还没开' : '打卡 ' + habit.checked + ' / 应打 ' + habit.expected}</span></div>
        <div className="pc-card"><b>{scheduleCount.count} 条</b><span>日程</span><span/></div>
        <div className="pc-card"><b>{memoryAdded.count} 条</b><span>记忆新增</span><span/></div>
      </div>
      <p className="pc-caption">每天</p>
      <div className="pc-heat" role="group" aria-label="本期每天的活动热力图">
        {data.heatmap.map(row => {
          const info = row.day + '，完成 ' + row.tasksDone + '，打卡 ' + row.checkins + '，日程 ' + row.scheduleCount + '，记忆 ' + row.memoriesAdded;
          return <span key={row.day} role="img" aria-label={info} title={info} data-level={row.level}>{Number(row.day.slice(8,10))}</span>;
        })}
      </div>
      <p className="pc-caption">趋势</p>
      <div className="pc-trend">{data.trend.map(row => <div key={row.label} data-current={row.current}>
        <span>{row.label.slice(0,10)}</span>
        <progress aria-label={row.label + '任务完成率'} value={row.taskRate ?? 0} max="1"/>
        <span>{percent(row.taskRate)}</span>
      </div>)}</div>
      <div className="pc-line pc-report">复盘正文
        <button className="pc-btn" disabled={model.locked} onClick={generate}>{report && !report.stale ? '重新生成' : '生成'}{label}复盘</button>
      </div>
      {report && <>
        <p className="tm-pre">{report.text}</p>
        <p>{report.source === 'model' ? '模型生成' : '规则生成'}{report.generatedAt && ' · ' + report.generatedAt.slice(0,16).replace('T', ' ')}{report.stale && ' · 数据已更新，请重新生成'}</p>
      </>}
      {data.reportStorage === 'unavailable' && <p role="alert">暂时无法读取已保存的报告。</p>}
      <div className="pc-line pc-review-foot">数据只来自你自己的记录，生成失败时会显示规则版。
        {kind === 'week' && <button className="pc-btn" disabled={model.busy} onClick={() => select('month')}>写月报</button>}
      </div>
    </>}
  </section>;
}

export default function MineReview() {
  const [kind, select] = useState('week');
  return <Period key={kind} kind={kind} select={select}/>;
}
