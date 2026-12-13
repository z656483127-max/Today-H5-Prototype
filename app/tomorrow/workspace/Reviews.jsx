import { useDialog } from '@/components/tomorrow/design/Dialogs';
import { useState } from 'react';
import { Button, Card, Tabs } from '@/components/tomorrow/design';
import { api, useResource } from './api';
import { Result } from './Shared';

const percent = rate => rate == null ? '暂无' : Math.round(rate * 100) + '%';

function Period({ kind }) {
  const ask = useDialog();
  const stats = useResource(kind === 'week' ? 'stats/weekly' : 'stats/monthly');
  const [result, show] = useState(null);
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  async function generate(force) {
    if (busy) return;
    if (force && !await ask('重新生成会替换已有报告，可能消耗模型额度。继续吗？', { danger: true })) return;
    lock(true);
    fail('');
    try { show(await api('review', 'POST', force ? { kind, force: true } : { kind })); }
    catch (err) { fail(err.message); }
    finally { lock(false); }
  }
  return <Result resource={stats}>{data => {
    const { taskCompletion: tasks, habitCheckin: habits, scheduleCount, memoryAdded } = data.scorecard;
    const report = result?.report || data.report;
    return <>
      <Card>
        <h3>{data.period.label}</h3>
        <p>任务完成 {tasks.done}/{tasks.total} · {percent(tasks.rate)}</p>
        <p>习惯打卡 {habits.available === false ? '暂无数据' : habits.checked + '/' + habits.expected + ' · ' + percent(habits.rate)}</p>
        <p>日程 {scheduleCount.count} 项 · 新增记忆 {memoryAdded.count} 条</p>
        <details><summary>任务完成率趋势</summary>
          {data.trend.map(row => <p key={row.label}>{row.label} · {percent(row.taskRate)}</p>)}
        </details>
        <details><summary>每日明细</summary>
          {data.heatmap.map(row => <p key={row.day}>{row.day} · 完成 {row.tasksDone} · 打卡 {row.checkins} · 日程 {row.scheduleCount} · 记忆 {row.memoriesAdded}</p>)}
        </details>
      </Card>
      <Card>
        <h3>复盘报告</h3>
        {report && <>
          <p className="subtle">{report.source === 'model' ? '模型生成' : '规则生成'}{report.stale && ' · 数据已变化'}</p>
          <p style={{ whiteSpace: 'pre-wrap' }}>{report.text}</p>
        </>}
        {result?.persisted === false && <p role="alert">报告未保存，离开前请复制内容。</p>}
        {data.reportStorage === 'unavailable' && !result && <p role="alert">暂时无法读取已保存的报告。</p>}
        {error && <p role="alert">{error}</p>}
        <Button disabled={busy} onClick={() => generate(!!report && !report.stale)}>
          {busy ? '生成中…' : report?.stale ? '更新复盘' : report ? '重新生成复盘' : '生成复盘'}
        </Button>
      </Card>
    </>;
  }}</Result>;
}

export default function Reviews() {
  const [period, select] = useState('week');
  return <Tabs label="统计周期" value={period} onChange={select} items={[
    { key: 'week', name: '本周', content: <Period key="week" kind="week"/> },
    { key: 'month', name: '本月', content: <Period key="month" kind="month"/> },
  ]}/>;
}
