import { extractFacts } from '../memoryExtract.js';
import { addPending, extractRelations } from '../extractStore.js';
import { candidatePipelineEnabled } from '../candidatePipeline.js';

// The answer is already durable. Bound the independent candidate receipt even
// when an extraction provider ignores cancellation.
async function admitChatMemory({ text, actor, conversationId, turnId, observedAt, signal }) {
  const extractionSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  let onAbort;
  const interrupted = new Promise((resolve) => {
    onAbort = () => resolve({
      ok: false, code: signal.aborted ? 'extract.cancelled' : 'extract.timeout',
      reasonCode: signal.aborted ? 'client_aborted' : 'extract_timeout', message: '回复已保存，记忆抽取未完成，请重试',
    });
    if (extractionSignal.aborted) onAbort();
    else extractionSignal.addEventListener('abort', onAbort, { once: true });
  });

  try {
    const extracted = await Promise.race([
      extractFacts({ actor, text, turn: { requestId: turnId }, signal: extractionSignal }), interrupted,
    ]);
    if (!extracted?.ok) return extracted || { ok: false, code: 'extract.failed', message: '记忆抽取未完成' };
    if (extractionSignal.aborted) {
      return { ok: false, code: 'extract.cancelled', reasonCode: 'client_aborted', message: '记忆抽取已取消' };
    }
    const { mode, llmImplemented, note, fallbackCode, fallbackReason } = extracted;
    const metadata = { mode, llmImplemented, note, fallbackCode, fallbackReason };
    if (!Array.isArray(extracted.facts) || !extracted.facts.length) {
      return { ok: true, added: 0, candidateAdmissions: [], ...metadata };
    }
    const saved = addPending(actor, extracted.facts, { originText: text, originId: JSON.stringify([conversationId, turnId]), observedAt });
    // 关系自动抽取（P1 修复 2026-12-03：此前只在手动 POST /extract 触发，对话链路没接）：
    // 对话里出现「我爸/王总/客户」→ 落关系图；失败不影响记忆候选。
    let relationAdds = 0;
    try { relationAdds = ((await extractRelations(actor, text)) || {}).added || 0; } catch (_) { relationAdds = 0; }
    return { ...saved, relationAdds, ...metadata };
  } catch {
    return { ok: false, code: 'extract.failed', reasonCode: 'extract_failed', message: '回复已保存，记忆候选未保存，请重试' };
  } finally {
    extractionSignal.removeEventListener('abort', onAbort);
  }
}

// Candidate admissions carry a stable origin and may be retried after replay.
export function storeCompletedTurnMemory({ actor, text, conversationId, turnId, observedAt, signal, replay }) {
  if (candidatePipelineEnabled()) {
    return admitChatMemory({ actor, text, conversationId, turnId, observedAt, signal });
  }
  if (!replay) {
    // The legacy queue runs in the background and only receives new answers.
    // 关系抽取（legacy 分支，fire-and-forget；与候选管线并行）
    try { extractRelations(actor, text).catch(() => {}); } catch (_) {}
    extractFacts({ actor, text }).then((extracted) => {
      if (extracted?.ok === false) console.warn('[chat] memory extraction unavailable:', extracted.code);
      if (extracted?.ok && Array.isArray(extracted.facts) && extracted.facts.length) {
        const saved = addPending(actor, extracted.facts, { originText: text });
        if (!saved.ok) console.warn('[chat] extract queue unavailable:', saved.code);
      }
    }).catch(() => {});
  }
  return null;
}
