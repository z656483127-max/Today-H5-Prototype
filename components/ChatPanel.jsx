'use client';
import { useEffect, useRef, useState } from 'react';
import MemoryReferencePicker from '@/components/tomorrow/MemoryReferencePicker';
import {legacyRead,legacyChat} from '@/lib/tomorrowClient';
import { actions, useDemo } from '@/lib/demo';
import { ensureToken, planPreview, planConfirm, sha16, runGet, runCancel, runRetry, runsRecent, runStream } from '@/lib/tomorrowClient';

// TM0-04：按实际模式显示（configured/enabled/gateOpen/requestMode），不用 hasKey 冒充 LIVE
function modelLabel(m) {
  if (!m) return '模式未知';
  if (m.requestMode === 'real') return '真实模型已启用（按调用记录）';
  return m.providerConfigured ? '规则/Mock 模式（真实模型未启用，有 key 不等于启用）' : '规则/Mock 模式（未配置模型 key）';
}
function modelBadge(m) {
  if (!m) return 'UNKNOWN';
  return m.requestMode === 'real' ? 'REAL' : 'MOCK';
}

const QUICK = ['今天天气怎么样？', '记住：我每天 9 点看一次日报', '帮我创建一个任务：下午 3 点给客户回电话', '每天 9 点给我一份日报'];

export default function ChatPanel() {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [memoryRefs, setMemoryRefs] = useState([]);
  const [streaming, setStreaming] = useState(false);
  const [model, setModel] = useState(null); // TM0-04：实际模式，不再用 hasKey 显示 LIVE
  const [demo] = useDemo();
  const [recoverRun, setRecoverRun] = useState(null); // TM2：刷新后未完成 Run 的恢复入口
  const listRef = useRef(null);
  const activeStream = useRef(null);
  const sending = useRef(false);
  useEffect(() => () => activeStream.current?.abort(), []);
  const showStream = async (runId, id) => {
    activeStream.current?.abort();
    const controller = new AbortController(); activeStream.current = controller;
    const parts = new Map(); let completed = false;
    setStreaming(true);
    try {
      const result = await runStream(runId, { signal: controller.signal, onEvent: (ev, data) => {
        if (controller.signal.aborted) return;
        if (ev === 'run.chunk' && Number.isInteger(data.index)) parts.set(data.index, data.text);
        if (ev === 'run.done' && !data.error) completed = true;
        setMessages(ms => ms.map(m => m.id === id ? { ...m, streamText: [...parts].sort((a,b)=>a[0]-b[0]).map(x=>x[1]).join('\n'), streamNote: completed ? '规则整理展示完成' : '正在展示规则整理…' } : m));
      }});
      if (!result.ok || !completed) throw new Error('流中断');
    } catch (e) {
      if (controller.signal.aborted) return;
      const recovered = await runGet(runId).catch(() => null);
      if (controller.signal.aborted) return;
      setMessages(ms => ms.map(m => m.id === id ? { ...m, ...(recovered?.status === 409 ? {status:'context_stale',draft:{...m.draft,memoryContext:[]},note:'参考记忆已变化，请重新整理。'} : {}), streamText: recovered?.stream?.text || m.streamText, streamNote: recovered?.ok ? '流连接中断，已读回保存的预览；可继续确认' : '流连接中断；预览已保留，可刷新恢复' } : m));
    } finally { if (activeStream.current === controller) setStreaming(false); }
  };

  useEffect(() => {
    legacyRead('/api/state').then((j) => setModel(j.ok ? j.model || null : null)).catch(() => setModel(null));
    const onFill = (e) => { setInput(e.detail || ''); document.querySelector('.composer textarea')?.focus(); };
    window.addEventListener('chat:fill', onFill);
    return () => window.removeEventListener('chat:fill', onFill);
  }, []);

  useEffect(() => { if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight; }, [messages]);

  const intent = (text) => {
    if (/记住[：:]?(.+)/.test(text)) actions.addMemory(text.replace(/^.*?记住[：:]?/, '').trim());
    if (/任务[：:]?(.+)/.test(text)) actions.addTask(text.replace(/^.*?任务[：:]?/, '').trim());
    const m = text.match(/每天\s*(\d{1,2})\s*点.*?(日报|简报)/);
    if (m) actions.addRoutine('每天 ' + m[1].padStart(2,'0') + ':00 日报', '每天 ' + m[1].padStart(2,'0') + ':00');
  };

  const send = async (textArg) => {
    const text = (textArg ?? input).trim();
    if (!text || streaming || sending.current) return;
    sending.current = true;
    setStreaming(true);
    setInput('');
    setMessages((m) => [...m, { id: 'u'+Date.now(), role: 'user', text }]);
    // 缝合：优先走 Tomorrow 计划链（规则整理→预览→人工确认）。
    // ① 回退必须显式标注：说明未走规则链、不产生行动清单；只有「会话不可用」的纯演示模式才写旧 demo 状态。
    let fallbackNote = null;
    let legacyOnly = false;
    try {
      const tk = await ensureToken();
      if (tk) {
        const pinnedRefs = [...memoryRefs].sort((a,b)=>a.factId.localeCompare(b.factId));
        const opId = 'plan-' + (await sha16(text + (pinnedRefs.length ? '|memory:' + JSON.stringify(pinnedRefs) : '')));
        const pv = await planPreview(text, opId, pinnedRefs);
        if (pv.ok && pv.draft) {
          const id = 'p' + Date.now();
          setMessages((m) => [...m, { id, role: 'plan', text: '', rawText: text, draft: pv.draft, status: 'preview', operationId: opId, memoryRefs:pinnedRefs, runId: pv.runId, questions: pv.questions || [] }]);
          try { await showStream(pv.runId, id); } finally { sending.current = false; }
          return;
        }
        if (pinnedRefs.length || [403,409,503].includes(pv.status)) {
          setMessages(m=>[...m,{id:'context-'+Date.now(),role:'assistant',text:'整理未完成：'+(pv.message||pv.error||'参考记忆不可用')+'。请刷新参考记忆后重新发送。'}]);
          sending.current=false; setStreaming(false); return;
        }
        fallbackNote = '［模式提示］规则整理未识别出行动事项，已回退演示聊天；本消息不产生行动清单。';
      } else {
        legacyOnly = true;
        fallbackNote = '［模式提示］演示会话不可用，已回退演示聊天；本消息不产生行动清单（可重试建立会话）。';
      }
    } catch (e) {
      if (memoryRefs.length) {setMessages(m=>[...m,{id:'context-'+Date.now(),role:'assistant',text:'参考记忆整理请求失败，请重试；未创建任务。'}]);sending.current=false;setStreaming(false);return;}
      fallbackNote = '［模式提示］规则整理请求异常，已回退演示聊天；本消息不产生行动清单。';
    }
    setStreaming(true);
    const aid = 'a'+Date.now();
    setMessages((m) => [...m, { id: aid, role: 'assistant', text: (fallbackNote ? fallbackNote + '\n' : ''), tools: [] }]);
    // ① 续修：缝合模式下不再写旧 demo 状态（记忆/任务/例程只经显式入口写入），避免回退聊天污染演示数据
    // if (legacyOnly) intent(text); // 旧行为已停用
    try {
      const res = await legacyChat(text);
      if(!res.ok){const problem=await res.json().catch(()=>({}));throw new Error(problem.message||'聊天请求失败（'+res.status+'）');}
      if (!res.body) throw new Error('no stream');
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        const chunks = buf.split('\n\n'); buf = chunks.pop() || '';
        for (const c of chunks) {
          const ev = (c.match(/event: (.+)/) || [])[1];
          const data = JSON.parse((c.match(/data: (.+)/) || [])[1] || '{}');
          if (ev === 'message.delta') setMessages((m) => m.map((x) => x.id===aid ? { ...x, text: x.text + (data.delta||'') } : x));
          else if (ev === 'tool.started') {
            setMessages((m) => m.map((x) => x.id===aid ? { ...x, tools: [...(x.tools||[]), data.tool] } : x));
            // 高风险工具演示：弹审批卡
            if (data.risk === 'high' || /mail|send|delete/.test(data.tool || '')) {
              setMessages((m) => [...m, { id: 'ap'+Date.now(), role: 'approval', tool: data.tool }]);
            }
          }
          else if (ev === 'turn.failed') throw new Error(data.message || '聊天流处理失败');
          else if (ev === 'turn.started') setModel(data.model || null);
          else if (ev === 'tool.refused') {
            setMessages((m) => m.map((x) => x.id===aid ? { ...x, text: (x.text || '') + '\n[演示] 该动作需统一审批，legacy 路径已封闭（未执行）：' + data.tool } : x));
          }
        }
      }
      if (/天气/.test(text)) actions.addCardTpl('weather');
    } catch (e) {
      setMessages((m) => m.map((x) => x.id===aid ? { ...x, text: '请求失败：' + e.message } : x));
    } finally { sending.current = false; setStreaming(false); }
  };

  const confirmPlan = async (msg, decision) => {
    setMessages((m) => m.map((x) => x.id === msg.id ? { ...x, status: 'sending' } : x));
    try {
      const r = await planConfirm({ text: msg.rawText, operationId: msg.operationId, runId: msg.runId, decision });
      // ② 只有请求成功才报「已拒绝」；失败必须报失败并可重试
      const status = r.ok ? (decision === 'rejected' ? 'rejected' : 'saved') : r.status === 409 ? 'context_stale' : 'failed';
      const note = !r.ok
        ? (r.unavailable ? '演示会话不可用：请稍后重试（未创建任务，也未拒绝）。' : '失败（' + (r.status || '?') + '）：' + (r.message || r.error || '未知') + '，可重试。')
        : decision === 'rejected' ? '已拒绝：未创建任务。' : '已保存并执行：' + (r.taskId || '');
      setMessages((m) => m.map((x) => x.id === msg.id ? { ...x, status, draft: !r.ok && r.status === 409 ? {...x.draft,memoryContext:[]} : x.draft, taskId: r.taskId || null, note } : x));
      window.dispatchEvent(new CustomEvent('tomorrow:updated'));
    } catch (e) {
      setMessages((m) => m.map((x) => x.id === msg.id ? { ...x, status: 'failed', note: '网络错误：' + String(e) } : x));
    }
  };

  useEffect(()=>{
    const invalidate=()=>setMessages(ms=>ms.map(m=>m.role==='plan'&&m.draft?.memoryContext?.length ? {...m,draft:{...m.draft,memoryContext:[]},status:m.status==='saved'?m.status:'context_stale',note:m.status==='saved'?m.note:'参考记忆已变化，请重新整理。'}:m));
    window.addEventListener('tomorrow:memory-updated',invalidate);
    return()=>window.removeEventListener('tomorrow:memory-updated',invalidate);
  },[]);

  const retryPlan = async (msg) => {
    if (!msg.runId) return;
    const r = await runRetry(msg.runId);
    if (r.ok) {
      const pv = await planPreview(msg.rawText, msg.operationId, msg.memoryRefs || []);
      if (pv.ok && pv.draft) {
        setMessages((m) => m.map((x) => x.id === msg.id ? { ...x, status: 'preview', draft: pv.draft, questions: pv.questions || [], runId: pv.runId, note: null } : x));
      }
    }
  };

  // TM2 刷新恢复：页面加载后读回最近一次未完成 Run，给「继续确认 / 取消」入口
  useEffect(() => {
    (async () => {
      try {
        const tk = await ensureToken();
        if (!tk) return;
        const r = await runsRecent();
        if (!r.ok) return;
        const open = (r.items || []).find((x) => ['previewing', 'failed', 'executing'].includes(x.status));
        if (open) setRecoverRun(open);
      } catch (e) {}
    })();
  }, []);

  const continueRecover = async () => {
    if (!recoverRun) return;
    const r = await runGet(recoverRun.id);
    if (r.ok && r.draft) {
      const opId = recoverRun.operationId;
      setMessages((m) => [...m, { id: 'p' + Date.now(), role: 'plan', text: '', rawText: recoverRun.text, draft: r.draft, status: 'preview', operationId: opId, memoryRefs:r.run.memoryRefs || [], runId: recoverRun.id, questions: [] }]);
      setRecoverRun(null);
    } else {setMessages(ms=>[...ms,{id:'recover-'+Date.now(),role:'assistant',text:r.message||'恢复失败，请重新整理。'}]);}
  };
  const cancelRecover = async () => {
    if (!recoverRun) return;
    await runCancel(recoverRun.id);
    setRecoverRun(null);
  };

  const approve = (id, msg, ok) => {
    actions.approve(ok);
    setMessages((m) => m.map((x) => x.id===id ? { ...x, resolved: ok ? '已允许（仅本次）' : '已拒绝' } : x));
  };

  return (
    <section className="chat panel">
      <div className="chat-head">
        <div className="avatar">🫧</div>
        <div>
          <div className="chat-title">{demo.agent?.name || 'Today'}</div>
          <div className="chat-sub">{modelLabel(model)}</div>
        </div>
        <span className={`badge ${model && model.requestMode === 'real' ? '' : 'mock'}`}>{modelBadge(model)}</span>
      </div>
      <div className="msgs" ref={listRef}>
        {recoverRun ? (
          <div className="approval" style={{ display: 'block' }}>
            <div className="approval-title">上次整理未完成（Run 状态：{recoverRun.status}）</div>
            <div className="small">{recoverRun.text.slice(0, 60)}{recoverRun.text.length > 60 ? '…' : ''}</div>
            <div className="approval-actions">
              <button className="pill primary" onClick={continueRecover}>继续确认</button>
              <button className="pill" onClick={cancelRecover}>取消</button>
            </div>
          </div>
        ) : null}
        {messages.length === 0 ? (
          <div className="chat-guide">
            <div className="guide-title">你好，我是 {demo.agent?.name || 'Today'}</div>
            <div className="hint">会记得你、帮你做事的个人助理。试试下面这些：</div>
            <div className="quick">
              {QUICK.map((q) => <button key={q} className="pill" onClick={() => send(q)} disabled={streaming}>{q}</button>)}
            </div>
          </div>
        ) : null}
        {messages.map((m) => {
          if (m.role === 'plan') {
            return (

          <div className="approval" key={m.id} style={{ display: 'block' }}>
            <div className="approval-title">📋 整理预览（规则模式 · 未保存）</div>
            <div className="row-title">{m.draft.title}</div>
            {m.streamNote && <div className="small" aria-live="polite"><div>{m.streamNote}</div><div style={{whiteSpace:'pre-wrap'}}>{m.streamText}</div></div>}
            <ul className="small" style={{ margin: '6px 0', paddingLeft: 18 }}>
              {(m.draft.items || []).map((it, i) => (
                <li key={i}>{it.what}{it.when ? '（' + it.when + '）' : '（时间待确认）'}{it.confirmNeeded ? ' · 待确认' : ''}</li>
              ))}
            </ul>
            {m.draft.memoryContext?.length > 0 && <div className="small"><strong>本次参考的用户声明（未经核实）</strong>{m.draft.memoryContext.map(f=><p key={f.factId}>{f.text} · {f.factId} · v{f.version} · 来源：{f.source||'UNKNOWN'}</p>)}</div>}
            {(m.draft.uncertainties || []).length > 0 && <div className="small">待确认：{(m.draft.uncertainties || []).join('；')}</div>}
            <div className="small" style={{ marginTop: 4 }}>依据：{(m.draft.evidence && m.draft.evidence.sourceText) || m.rawText}</div>
            {(m.questions || []).length > 0 && m.status === 'preview' && (
              <div className="small" style={{ marginTop: 4 }}>可补问：{(m.questions || []).join('；')}</div>
            )}
            {m.status === 'preview' ? (
              <div className="approval-actions">
                <div className="small" style={{ marginBottom: 6 }}>确认后由本地 worker 保存行动清单（规则模式，不接模型/外部动作）。</div>
                <button className="pill primary" disabled={streaming} onClick={() => confirmPlan(m, 'approved')}>确认保存</button>
                <button className="pill" disabled={streaming} onClick={() => confirmPlan(m, 'rejected')}>拒绝</button>
              </div>
            ) : m.status === 'context_stale' ? (
              <div role="alert" className="small">{m.note}<button className="pill" onClick={()=>setInput(m.rawText)}>重新填写这条事项</button></div>
            ) : m.status === 'failed' ? (
              <div className="approval-actions">
                <div className="tag" style={{ marginRight: 6 }}>{m.note}</div>
                <button className="pill" onClick={() => retryPlan(m)}>重试</button>
              </div>
            ) : (
              <div className="tag" style={{ marginTop: 6 }}>{m.status === 'sending' ? '处理中…' : m.note}</div>
            )}
          </div>
            );
          }
          if (m.role === 'approval') {
            return (
          <div className="approval" key={m.id}>
            <div className="approval-title">⚠️ 需要你确认</div>
            <div className="small">AI 想执行：<b>{m.tool}</b>（会改动外部数据）</div>
            {m.resolved ? <div className="tag">{m.resolved}</div> : (
              <div className="approval-actions">
                <div className="small" style={{ marginBottom: 6 }}>演示审批：本原型不产生真实执行（统一审批在 TM3 接入）。</div>
                <button className="pill primary" onClick={() => approve(m.id, m, true)}>模拟允许</button>
                <button className="pill" onClick={() => approve(m.id, m, true)}>模拟仅本次</button>
                <button className="pill" onClick={() => approve(m.id, m, false)}>模拟拒绝</button>
              </div>
            )}
          </div>
            );
          }
          return (
          <div className={`msg ${m.role}`} key={m.id}>
            <div className="bubble">{m.text || (streaming ? '…' : '')}</div>
            {m.tools?.length ? <div className="tools">{m.tools.map((t,i) => <span className="tool-chip" key={i}>⚙ {t}</span>)}</div> : null}
          </div>
          );
        })}
      </div>
      <MemoryReferencePicker value={memoryRefs} onChange={setMemoryRefs} disabled={streaming}/>
      <div className="composer">
        <textarea value={input} placeholder="和 Today 聊天（Enter 发送）" onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <button className="send" onClick={() => send()} disabled={streaming || !input.trim()}>↑</button>
      </div>
    </section>
  );
}
