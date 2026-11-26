'use client';
import { useEffect, useState } from 'react';

// P5 控制台（演示）：默认关闭（P5_ENABLED）；全部纯函数/内存，无写入、无外部动作
export default function P5ConsolePage() {
  const [status, setStatus] = useState(null);
  const [dry, setDry] = useState(null);
  const [demo, setDemo] = useState(null);
  const [err, setErr] = useState('');

  async function load() {
    try {
      const fetchJson = async (u) => {
        const r = await fetch(u, { cache: 'no-store' });
        if (!r.ok) throw new Error(u + ' HTTP ' + r.status);
        return r.json();
      };
      const [s, d, q] = await Promise.all([
        fetchJson('/api/p5/status'),
        fetchJson('/api/p5/dry-run'),
        fetchJson('/api/p5/queue-demo'),
      ]);
      setStatus(s); setDry(d); setDemo(q); setErr('');
    } catch (e) { setErr(String(e)); }
  }
  useEffect(() => { load(); }, []);

  if (err) return <div className="page"><div className="card"><div className="small">加载失败：{err}</div></div></div>;
  if (!status) return <div className="page"><div className="card"><div className="small">加载中…</div></div></div>;
  const p = status.p5 || {};
  return (
    <div className="page">
      <div className="page-head">
        <h1>P5 控制台（演示）</h1>
        <span className="footnote">离线合成 · 真实执行关闭 · 真实观测关闭</span>
      </div>

      <div className="card">
        <div className="card-top"><span className="tag accent">开关状态</span><span className="footnote">schema {p.schemaVersion}</span></div>
        <div className="list-wrap" style={{ marginTop: 8 }}>
          {[['P5 功能', p.enabled ? '已启用（仅演示）' : '默认关闭'],
            ['LLM 打标', p.llmImplemented ? (p.llm ? '已启用' : '默认关闭') : '未实现（规则基线，env 仅预留）'],
            ['模式', p.mode],
            ['真实执行', p.realExecution ? '开启' : '关闭'],
            ['真实观测', p.realObservation ? '开启' : '关闭']].map(([k, v]) => (
            <div className="row-item" key={k}><div className="row-main"><div className="row-title">{k}</div></div><span className="tag">{v}</span></div>
          ))}
        </div>
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        <div className="card-top"><span className="tag accent">Dry-run：事件 → 打标 → 路由 → proposal</span><span className="footnote">{dry ? dry.count + ' 条 · 弃权 ' + dry.abstained + ' · 失败 ' + dry.failed : ''}</span></div>
        {dry ? (
          <div className="list-wrap" style={{ marginTop: 8 }}>
            {dry.results.slice(0, 12).map((r, i) => r.abstained ? (
              <div className="row-item" key={i}><div className="row-main"><div className="row-title">{r.eventId}</div><div className="small">弃权：{r.reason}</div></div><span className="tag">abstain</span></div>
            ) : (
              <div className="row-item" key={i}>
                <div className="row-main">
                  <div className="row-title">{r.eventId} · {r.domain}/{r.intent}/{r.urgency}</div>
                  <div className="small">{r.reason}</div>
                </div>
                <span className="tag">{r.action}/{r.route}{r.approvalRequired ? ' · 需确认' : ''}</span>
              </div>
            ))}
          </div>
        ) : null}
        <div className="footnote" style={{ marginTop: 8 }}>{dry ? dry.note : ''}</div>
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        <div className="card-top"><span className="tag accent">队列演示（内存库）</span><button className="pill" onClick={load}>重新运行</button></div>
        {demo ? (
          <div className="list-wrap" style={{ marginTop: 8 }}>
            <div className="row-item"><div className="row-main"><div className="row-title">跟进路径（{demo.followPath.action}）</div><div className="small">enqueue → enrich → confirm → complete</div></div><span className="tag">{demo.followPath.status}</span></div>
            <div className="row-item"><div className="row-main"><div className="row-title">取消路径（{demo.cancelPath.action}）</div><div className="small">enqueue → enrich → cancel</div></div><span className="tag">{demo.cancelPath.status}</span></div>
          </div>
        ) : null}
        <div className="footnote" style={{ marginTop: 8 }}>{demo ? demo.note : ''} · 自动 approved 仅演示，不代表真实人工确认/授权</div>
      </div>
    </div>
  );
}