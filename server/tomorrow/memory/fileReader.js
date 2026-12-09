// 文件读进记忆·抽取核心（cc 2026-12-09，L3；编排/存储在 application/memoryFiles.js 的 memory.file 作业里）。
// 逐段交给记忆管家抽取（与对话同一提示词与原文锚点校验）→ 去掉已知的 → 按直写口径分两堆：
//   写明的（stated、锚点对得上、不是问句/禁忌/概括、不涉及助手/回复/链接）→ commit；其余 → pending（待确认）。
import { extractFactsWithModel } from '../memoryExtract.js';
import { createStructuredExtractRequest } from '../chat/admission.js';
import { roleComplete } from '../judge/roleModel.js';
import { withoutKnownFacts } from './extractConfirmation.js';
import { fileCommitEligible } from './autoCommit.js';

export const defaultFileRequest = () => createStructuredExtractRequest({ transport: (opts) => roleComplete('memory_steward', process.env, { task: 'extract' })(opts) });

// gone()：文件读到一半被删了 → 不再接着调模型（交叉验证抓到：删了还在烧调用）
export async function extractFileChunks(actor, chunks, { request = defaultFileRequest(), signal, gone = null } = {}) {
  const commit = [];
  const pending = [];
  for (const chunk of Array.isArray(chunks) ? chunks : []) {
    if (signal && signal.aborted) return { ok: false, code: 'cancelled', commit, pending };
    if (gone && gone()) return { ok: false, code: 'deleted', commit, pending };
    const r = await extractFactsWithModel({ text: chunk, signal, maxItems: 8 }, request);
    if (!r.ok) return { ok: false, code: r.code || 'extract_failed', commit, pending };
    for (const f of withoutKnownFacts(actor, r.facts).facts) (fileCommitEligible(f, chunk) ? commit : pending).push(f);
  }
  return { ok: true, commit, pending };
}
