'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { loadP5 } from '@/server/p5/pageLoad';

// P5 控制台（演示）：状态机 loading → ready / error（含重试）；
// 队列演示 = 受会话保护的自动模拟（非人工授权）；真实执行/观测/外部动作默认关闭
export default function P5ConsolePage() {
  const [phase, setPhase] = useState('loading');
  const [status, setStatus] = useState(null);
  const [dry, setDry] = useState(null);
  const [demo, setDemo] = useState(null);
  const [error, setError] = useState('');
  const [loop, setLoop] = useState({ text: '', token: '', correlationId: '', proposalId: '', result: '' });
  const seqRef = useRef({ n: 0 });
  const ctlRef = useRef({ active: true });

  const load = useCallback(async () => {
    const fetchJson = async (u) => {
      const r = await fetch(u, { cache: 'no-store' });
      return { ok: r.ok, status: r.status, body: r.ok ? await r.json() : null };
    };
    try {
      const mySeq = seqRef.current.n;
      const sr2 = await fetch('/api/p5/session-demo', { method: 'POST', cache: 'no-store' });
      if (seqRef.current.n !== mySeq || !ctlRef.current.active) return; // 竞态/卸载守卫
      if (sr2.ok) { const j2 = await sr2.json(); setLoop((l) => ({ ...l, token: (j2.data && j2.data.token) || '' })); }
    } catch (e) { /* 演示会话不可用 → 卡片显示提示 */ }
    await loadP5(fetchJson, seqRef.current, (s) => {
      if (s.kind === 'loading') setPhase('loading');
      if (s.kind === 'ready') { setPhase('ready'); setStatus(s.status); setDry(s.dry); setDemo(s.demo); setError(''); }
      if (s.kind === 'error') { setPhase('error'); setError(s.error); }
    }, ctlRef.current);
  }, []);

  useEffect(() => {
    ctlRef.current.active = true;
    load();
    return () => { ctlRef.current.active = false; };
  }, [load]);

  if (phase === 'error') {
    return (
      <div className="page"><div className="card">
        <div className="card-top"><span className="tag">加载失败</span></div>
        <div className="small" style={{ marginTop: 8 }}>{error}</div>
        <button className="pill" style={{ marginTop: 8 }} onClick={load}>重试</button>
      </div></div>
    );
  }
  if (phase === 'loading') {
    return <div className="page"><div className="card"><div className="small">加载中…</div></div></div>;
  }
  const p = status.p5 || {};
  return (
    <div className="page">
      <div className="page-head">
        <h1>P5 控制台（演示）</h1>
        <span className="footnote">离线合成 · 真实执行关闭 · 真实观测关闭 · 外部动作关闭</span>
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
        <div className="list-wrap" style={{ marginTop: 8 }}>
          {(dry.results || []).slice(0, 12).map((r, i) => r.abstained ? (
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
        <div className="footnote" style={{ marginTop: 8 }}>{dry.note || ''}</div>
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        <div className="card-top"><span className="tag accent">队列演示（内存 · 自动模拟）</span><button className="pill" onClick={load}>重新运行</button></div>
        {demo && demo.kind === 'session-required' ? (
          <div className="empty-box" style={{ marginTop: 8 }}><div className="empty-title">需服务端会话（{demo.status}）</div><div className="empty-desc">本接口为 OWN 最小会话边界（x-p5-session），不宣称已认证；演示仅作会话保护示范</div></div>
        ) : null}
        {demo && demo.kind === 'failed' ? (
          <div className="empty-box" style={{ marginTop: 8 }}><div className="empty-title">队列演示加载失败（HTTP {demo.status}）</div><div className="empty-desc">不会展示旧的成功状态；点“重新运行”重试</div></div>
        ) : null}
        {demo && demo.kind === 'ready' ? (
          <div className="list-wrap" style={{ marginTop: 8 }}>
            <div className="row-item"><div className="row-main"><div className="row-title">跟进路径（{demo.body.followPath.action}）</div><div className="small">create(pending) → approve → 入队 → enrich → confirm → complete</div></div><span className="tag">{demo.body.followPath.approval} · {demo.body.followPath.status}</span></div>
            <div className="row-item"><div className="row-main"><div className="row-title">取消路径（{demo.body.cancelPath.action}）</div><div className="small">create → approve → 入队 → enrich → cancel</div></div><span className="tag">{demo.body.cancelPath.status}</span></div>
          </div>
        ) : null}
        <div className="footnote" style={{ marginTop: 8 }}>{demo && demo.body ? demo.body.note : ''}</div>
        <div className="footnote" style={{ marginTop: 4 }}>自动模拟（非人工授权）；真实执行/外部动作关闭</div>
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        <div className="card-top"><span className="tag accent">闭环演示（OWN：输入→批准→任务→反馈）</span><span className="footnote">{loop.token ? '会话已就绪（演示会话）' : '需 P5_SESSION_ALLOW_INSECURE=1 才有演示会话'}</span></div>
        <div className="list-wrap" style={{ marginTop: 8 }}>
          <div className="row-item">
            <input className="input" placeholder="创建任务：核对演示报告" value={loop.text} onChange={(e) => setLoop({ ...loop, text: e.target.value })} style={{ flex: 1 }} />
            <button className="pill" disabled={!loop.token} onClick={async () => {
              const cid = 'c-' + Math.random().toString(36).slice(2, 10);
              try {
                const r = await fetch('/api/p5/loop/proposals', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-p5-session': loop.token }, body: JSON.stringify({ text: loop.text || '创建任务：核对演示报告', correlationId: cid }) });
                const j = await r.json();
                setLoop({ ...loop, correlationId: cid, proposalId: (j.data && j.data.id) || '', result: JSON.stringify(j).slice(0, 300) });
              } catch (e) { setLoop({ ...loop, result: String(e) }); }
            }}>创建</button>
          </div>
          {loop.proposalId ? (
            <div className="row-item">
              <span className="tag">{loop.proposalId}</span>
              {['approved', 'rejected'].map((d) => (
                <button key={d} className="pill" onClick={async () => {
                  try {
                    const r = await fetch('/api/p5/loop/decide', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-p5-session': loop.token }, body: JSON.stringify({ operationId: 'op-' + Math.random().toString(36).slice(2, 10), proposalId: loop.proposalId, decision: d, reason: 'demo' }) });
                    const j = await r.json();
                    setLoop({ ...loop, result: JSON.stringify(j).slice(0, 400) });
                  } catch (e) { setLoop({ ...loop, result: String(e) }); }
                }}>{d === 'approved' ? '批准' : '拒绝'}</button>
              ))}
              <button className="pill" onClick={async () => {
                try {
                  const r = await fetch('/api/p5/loop/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-p5-session': loop.token }, body: JSON.stringify({ feedbackId: 'fb-' + Math.random().toString(36).slice(2, 10), proposalId: loop.proposalId, kind: 'not_interested', note: '页面演示' }) });
                  const j = await r.json();
                  setLoop({ ...loop, result: JSON.stringify(j).slice(0, 400) });
                } catch (e) { setLoop({ ...loop, result: String(e) }); }
              }}>不感兴趣（反馈）</button>
              <button className="pill" onClick={async () => {
                try {
                  const r = await fetch('/api/p5/loop/trace?correlationId=' + encodeURIComponent(loop.correlationId), { headers: { 'x-p5-session': loop.token }, cache: 'no-store' });
                  const j = await r.json();
                  setLoop({ ...loop, result: JSON.stringify(j.data || j).slice(0, 600) });
                } catch (e) { setLoop({ ...loop, result: String(e) }); }
              }}>查看轨迹</button>
            </div>
          ) : null}
          {loop.result ? <div className="small" style={{ marginTop: 4 }}>{loop.result}</div> : null}
        </div>
        <div className="footnote" style={{ marginTop: 4 }}>模拟执行仅写 OWN 本地任务；真实模型/观测/外部动作关闭</div>
      </div>
    </div>
  );
}