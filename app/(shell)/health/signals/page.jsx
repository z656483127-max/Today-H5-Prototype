import Link from 'next/link';
export default function HealthSignals() {
  return (<div className="page"><div className="page-head"><Link href="/health" className="footnote">← 返回健康</Link></div>
    <div className="card"><div className="tag">信号</div><h3>健康信号</h3><div className="card-body">当指标出现异常变化时（如睡眠不足、静息心率升高），会在这里提示并给出建议。</div></div></div>);
}
