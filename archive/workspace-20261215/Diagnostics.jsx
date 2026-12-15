import { useEffect, useState } from 'react';
import { Button, Card } from '@/components/tomorrow/design';
import { useResource } from './api';
import { Result } from './Shared';
import { reporter } from './metrics';

const labels = { load: '工作台启动', lcp: '最大内容绘制', input: '首次输入延迟', failure: '异常次数' };

function DiagnosticsBody() {
  const dynamics = useResource('dynamics');
  const [on, setOn] = useState(reporter.enabled);
  const [values, update] = useState({});
  useEffect(() => {
    function read() {
      try {
        update(Object.fromEntries(Object.keys(labels).map(k => [k, sessionStorage.getItem('tm.metric.' + k)])));
      } catch { /* sessions without storage */ }
    }
    read();
    window.addEventListener('tomorrow:metric', read);
    return () => window.removeEventListener('tomorrow:metric', read);
  }, []);
  return <div className="tm-stack">
    <h3>本标签页</h3>
    {Object.entries(labels).map(([key, label]) => <p key={key}>{label} · {values[key] == null
      ? '暂无' : values[key] + (key === 'failure' ? ' 次' : ' ms')}</p>)}
    {reporter.configured ? <>
      <Button role="switch" aria-checked={on} onClick={() => {
        reporter.toggle(!on);
        setOn(reporter.enabled());
      }}>本标签页上报性能和异常计数</Button>
      <p className="subtle">仅发送指标名、数值、固定工作台路径和时间。关闭后清空待发送数据。</p>
    </> : <p className="subtle">仅本地统计，未配置远程上报。</p>}
    <h3>系统回路</h3>
    <Result resource={dynamics}>{({ loops, summary }) => <>
      {loops.map(loop => <p key={loop.id}>{loop.name} · {loop.enabled ? "已启用" : "未启用"} · {loop.active} 个订阅</p>)}
      <p>信任信号 {summary.trustSignals} · 学习信号 {summary.learningSignals} · 打扰刹车 {summary.brakeSignals}</p>
      <p className="subtle">以上是交互信号累计次数，不代表个人评分。</p>
      <Button tone="quiet" onClick={dynamics.reload}>刷新回路数据</Button>
    </>}</Result>
  </div>;
}

export default function Diagnostics() {
  const [open, set] = useState(false);
  return <Card><details onToggle={e => set(e.currentTarget.open)}>
    <summary>运行监控</summary>
    {open && <DiagnosticsBody/>}
  </details></Card>;
}
