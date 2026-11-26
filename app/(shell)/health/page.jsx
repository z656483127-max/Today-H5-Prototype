'use client';
import Link from 'next/link';
import { HEALTH_SOURCES, HEALTH_TODAY } from '@/lib/fake';
import { actions, useDemo } from '@/lib/demo';

function Mini({ item }) {
  if (item.kind === 'bar') {
    const max = Math.max(...item.data);
    return (
      <div className="mini-bars">
        {item.data.map((v, i) => <div key={i} style={{ height: Math.round((v / max) * 34) + 'px' }} />)}
      </div>
    );
  }
  const max = Math.max(...item.data);
  const pts = item.data.map((v, i) => (i / (item.data.length - 1)) * 100 + ',' + (34 - Math.round((v / max) * 30))).join(' ');
  return (
    <svg className="mini-line" viewBox="0 0 100 36" preserveAspectRatio="none">
      <polyline points={pts} fill="none" stroke="#9fb6d6" strokeWidth="1.5" />
    </svg>
  );
}

export default function HealthPage() {
  const [d] = useDemo();
  const imported = d.healthImported;
  return (
    <div className="page">
      <div className="page-head"><h1>健康</h1><Link href="/settings/model" className="footnote">设置</Link></div>

      <div className="health-hero">
        <h2>让健康状况一目了然</h2>
        <p className="footnote">连接健康数据，在一处查看睡眠、恢复、活动等信息。</p>
        <div className="src-row">
          {HEALTH_SOURCES.map((s) => (
            <div key={s.id} className={`src-card ${s.status}`} onClick={() => s.status === 'connect' && actions.importHealth()}>
              <div className="src-icon">{s.icon}</div>
              <div className="src-name">{s.name}</div>
              <div className="src-desc">{s.desc}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="muted-label">今天</div>
      <div className="grid cols-2">
        {HEALTH_TODAY.map((m) => (
          <div className="card metric" key={m.key}>
            <div className="metric-head">
              <span>{m.icon} {m.label}</span>
              <span className="footnote">{imported ? '···' : '···'}</span>
            </div>
            <div className="metric-value">{imported ? '—' : '--'}</div>
            <Mini item={m} />
          </div>
        ))}
      </div>

      <div className="muted-label" style={{ marginTop: 16 }}>健康记录</div>
      <div className="card">
        {imported ? (
          <>
            <div className="tag">本周</div>
            <h3>本周健康小结</h3>
            <div className="card-body">本周睡眠较上周多 24 分钟，静息心率下降 2 bpm；周三晚入睡偏晚，建议周三早些收尾。</div>
          </>
        ) : (
          <div className="empty-inline">连接 Apple Health 后，这里会出现你的健康记录</div>
        )}
      </div>

      {!imported ? <div style={{ marginTop: 12 }}><button className="pill primary" onClick={() => actions.importHealth()}>导入健康数据</button></div> : null}
    </div>
  );
}
