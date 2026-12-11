// 缝合层客户端：演示会话引导 + Tomorrow 真实链路 API（规则模式）
let tokenPromise = null;
export function resetSession() { tokenPromise = null; }
export function ensureToken() {
  if (!tokenPromise) {
    // ③ 失败不缓存：获取失败/无 token 时清空缓存，下次调用可重新建立会话
    tokenPromise = fetch('/api/tomorrow/session', { method: 'POST', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j && j.token) return j.token;
        tokenPromise = null;
        return null;
      })
      .catch(() => { tokenPromise = null; return null; });
  }
  return tokenPromise;
}
export async function sha16(s) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  } catch (e) { return String(s.length) + 'x' + s.charCodeAt(0); }
}
async function call(path, opts = {}) {
  const tk = await ensureToken();
  if (!tk) return { ok: false, unavailable: true, error: '演示会话不可用（需 TOMORROW_DEMO_SESSION=1）' };
  const r = await fetch(path, { cache: 'no-store', ...opts, headers: { ...(opts.headers || {}), 'x-p5-session': tk } });
  if(r.status===401) resetSession();
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, ...j };
}
export function planPreview(text, operationId, memoryRefs = []) { return call('/api/tomorrow/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, operationId: operationId || undefined, memoryRefs }) }); }
export function planConfirm({ text, operationId, runId, decision, draftVersion }) { return call('/api/tomorrow/plan/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, operationId, runId, decision, draftVersion }) }); }
export function runGet(runId) { return call('/api/tomorrow/runs/' + encodeURIComponent(runId)); }
export function runCancel(runId) { return call('/api/tomorrow/runs/' + encodeURIComponent(runId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'cancel' }) }); }
export function runRetry(runId) { return call('/api/tomorrow/runs/' + encodeURIComponent(runId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'retry' }) }); }
export function runsRecent() { return call('/api/tomorrow/runs?limit=5'); }
// TM2 规则版流式：SSE 消费 run.started → run.chunk{index,text}×N → run.done；断连后 runGet(runId).stream 续接。
export async function runStream(runId, { onEvent, signal, draftVersion, afterChunk } = {}) {
  const tk = await ensureToken();
  if (!tk) return { ok: false, unavailable: true };
  const query = new URLSearchParams();
  if (draftVersion !== undefined) query.set('draftVersion', draftVersion);
  if (afterChunk !== undefined) query.set('afterChunk', afterChunk);
  const r = await fetch('/api/tomorrow/runs/' + encodeURIComponent(runId) + '/stream?' + query.toString(), { signal, headers: { 'x-p5-session': tk } });
  if (!r.ok) { const j = await r.json().catch(() => ({})); return { ...j, ok: false, status: r.status }; }
  if (!r.body) throw new Error('缺少流响应');
  const reader = r.body.getReader(), dec = new TextDecoder();
  let buf = '', completed = false;
  const dispatch = (block) => {
    let ev = 'message'; const lines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) ev = line.slice(6).trim();
      if (line.startsWith('data:')) lines.push(line.slice(5).replace(/^ /, ''));
    }
    if (!lines.length) return;
    const data = JSON.parse(lines.join('\n'));
    if (data.runId && data.runId !== runId) throw new Error('Run 不匹配');
    if (data.error || ev === 'run.error') throw new Error(data.error?.message || '流式整理失败');
    if (ev === 'run.done') completed = true;
    if (typeof onEvent === 'function') onEvent(ev, data);
  };
  try {
    while (true) {
      const {done,value} = await reader.read();
      buf += done ? dec.decode() : dec.decode(value,{stream:true});
      let match;
      while ((match = /\r?\n\r?\n/.exec(buf))) {
        dispatch(buf.slice(0,match.index)); buf = buf.slice(match.index + match[0].length);
      }
      if (done) break;
    }
    if (!completed) throw new Error('流中断，未收到完成事件');
    return {ok:true};
  } finally { try { await reader.cancel(); } finally { reader.releaseLock(); } }
}
// 批次B 任务呈现状态 / 反馈
export function taskState(taskId, state) { return call('/api/tomorrow/tasks/' + encodeURIComponent(taskId) + '/state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state }) }); }
export function feedbackRecord(body) { return call('/api/tomorrow/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
export function feedbackRevoke(id) { return call('/api/tomorrow/feedback/' + encodeURIComponent(id), { method: 'DELETE' }); }
export function taskStates() { return call('/api/tomorrow/task-states'); }
export function feedList() { return call('/api/tomorrow/feed'); }
export function tasksList() { return call('/api/tomorrow/tasks?limit=50'); }
export function disposition(taskId, action) { return call('/api/tomorrow/tasks/' + encodeURIComponent(taskId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) }); }
export function prefsList() { return call('/api/tomorrow/preferences'); }
export function prefSave({ id, text }) { return call('/api/tomorrow/preferences', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(id ? { id, text } : { text }) }); }
export function prefDelete(id) { return call('/api/tomorrow/preferences/' + encodeURIComponent(id), { method: 'DELETE' }); }

export function factsList(){return call('/api/tomorrow/memory?scope=global');}
export function factSave(body){return call('/api/tomorrow/memory'+(body.factId?'/'+encodeURIComponent(body.factId):''),{method:body.factId?'PATCH':'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});}
export function factDelete(factId,version){return call('/api/tomorrow/memory/'+encodeURIComponent(factId),{method:'DELETE',headers:{'content-type':'application/json'},body:JSON.stringify({factId,version})});}
// U9 记忆页【关于我自己】：它替你办成的事（任务完成 / 文件生成 / 提醒送达），只读。
export function memoryAboutMe(limit){return call('/api/tomorrow/memory/about-me'+(limit?'?limit='+encodeURIComponent(limit):''));}

export function taskGet(taskId) { return call('/api/tomorrow/tasks/' + encodeURIComponent(taskId)); }

// Existing read envelopes with the same session boundary as Tomorrow.
export function legacyRead(path) { return call(path); }

export async function legacyChat(text) {
  const token=await ensureToken();
  if(!token)return Response.json({object:'error',message:'演示会话不可用，未发送聊天请求'},{status:401});
  const response=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json','x-p5-session':token},body:JSON.stringify({text})});
  if(response.status===401)resetSession();
  return response;
}

export function runClarify(runId,{draftVersion,itemIndex,when,note,revisionId}) { return call('/api/tomorrow/runs/'+encodeURIComponent(runId),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'clarify',draftVersion,itemIndex,when,note,revisionId})}); }
export function runFreeze(runId) { return call('/api/tomorrow/runs/'+encodeURIComponent(runId),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'freeze'})}); }
