// TM2 流式协议（规则版，非真实模型）：
// 事件序列 run.started → run.chunk × N（按规则把 draft 逐项/逐段切分）→ run.done。
// 保证：分片确定、按序、拼接即全文、无丢片；可被 for await...of 消费。
// 取消：每个 chunk 前检查 isCancelled(runId)，命中即停止产出（不发 run.done）。
// 断连读回：进程内累积登记 accumulatedOf() 供 GET /runs/[runId] 读回；
//           进程重启后由 readbackRun 按规则确定性重放（同 run 内容恒定，可续接不从头）。
import { generateChecklist } from './rules.js';

// 进程内累积登记：runId -> { runId, text, chunks, done, status }
const live = new Map();
// 取消登记：cancelRun 写入；retryRun 清除
const cancelled = new Set();

export function accumulateStart(runId) {
  live.set(runId, { runId, text: '', chunks: 0, done: false, status: 'streaming' });
}
export function accumulateChunk(runId, part) {
  const s = live.get(runId);
  if (!s) return;
  s.text = s.text ? s.text + '\n' + part : part;
  s.chunks += 1;
}
export function accumulateDone(runId) {
  const s = live.get(runId);
  if (s) {
    s.done = true;
    s.status = 'done';
  }
}
export function accumulatedOf(runId) {
  return live.get(runId) || null;
}
export function resetAccumulated(runId) {
  live.delete(runId);
}

export function markCancelled(runId) {
  cancelled.add(runId);
}
export function isCancelled(runId) {
  return cancelled.has(runId);
}
export function clearCancelled(runId) {
  cancelled.delete(runId);
}

// 分片规则（确定）：标题 → 每事项一条 → 依据 → 待确认。
export function chunkPlanOf(run, draft) {
  const parts = [];
  if (draft && draft.title) parts.push('清单：' + draft.title);
  const items = (draft && draft.items) || [];
  items.forEach((it, i) => {
    const when = it.when ? '（' + it.when + '）' : '';
    const note = it.note ? ' · ' + it.note : '';
    parts.push('第' + (i + 1) + '项：' + it.what + when + note);
  });
  const quotes = draft && draft.evidence && draft.evidence.quotes;
  if (Array.isArray(quotes) && quotes.length) parts.push('依据：' + quotes.join('；'));
  for (const u of (draft && draft.uncertainties) || []) parts.push('待确认：' + u);
  return parts;
}

// 完整文本 = 分片按序拼接（与累积登记一致）
export function fullTextOf(run, draft) {
  return chunkPlanOf(run, draft).join('\n');
}

// 规则版流式生成器：started → chunk×N → done。
// 取消（isCancelled(runId) 或 signal.aborted）→ 停止产出，不发 done。
export async function* streamRun(run, { draft = null, delayMs = 0, signal = null } = {}) {
  const runId = run.id;
  if (isCancelled(runId) || (signal && signal.aborted)) return; // 已取消：0 事件
  const gen = draft || (() => {
    const g = generateChecklist(run.text);
    return g.ok ? g.draft : null;
  })();
  const parts = gen ? chunkPlanOf(run, gen) : [];
  accumulateStart(runId);
  yield { type: 'run.started', runId, status: run.status || 'previewing', mode: 'rule', total: parts.length };
  let i = 0;
  for (const part of parts) {
    if (signal && signal.aborted) break;
    if (isCancelled(runId)) break; // 取消：停止产出，不发 run.done
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    accumulateChunk(runId, part);
    i += 1;
    yield { type: 'run.chunk', runId, index: i, text: part };
  }
  if (!isCancelled(runId) && !(signal && signal.aborted)) {
    accumulateDone(runId);
    yield { type: 'run.done', runId, chunks: i, text: accumulatedOf(runId) ? accumulatedOf(runId).text : parts.join('\n') };
  }
}

// SSE 序列化：event: <type>\ndata: <json>\n\n
export function sseEncode(ev) {
  const { type, ...rest } = ev;
  return `event: ${type}\ndata: ${JSON.stringify(rest)}\n\n`;
}
