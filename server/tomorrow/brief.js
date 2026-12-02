// Four-layer brief from persisted task results. Missing evidence stays explicit.
// H4：evidence 经 normalizeEvidence 归一（旧形状/异常数据补默认值），出处带 refs/url/occurredAt/freshUntil。
// H9：proposal 格（false=来自已保存成果，非模型建议；未来真模型简报为 true）+ evidenceRefs 证据 ID 级回指
//     （与 evidence 逐项对齐；quotes 为空回退 sourceText 时无条目级回指 → []）。
import { savedResultFacts } from './evidenceChain.js';
import { presentBrief } from './presentation/brief.js';

export function briefOf(task) {
  return presentBrief(savedResultFacts(task));
}
