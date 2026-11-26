import Link from 'next/link';
export default function HealthReports() {
  return (<div className="page"><div className="page-head"><Link href="/health" className="footnote">← 返回健康</Link></div>
    <div className="card"><div className="tag">周报</div><h3>健康周报</h3><div className="card-body">连接健康数据后，每周一生成上周的健康小结（睡眠、恢复、活动、趋势变化）。</div></div></div>);
}
