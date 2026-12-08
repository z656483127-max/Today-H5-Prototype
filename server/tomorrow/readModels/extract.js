// 事实抽取读取模型（L3）：聚合抽取规则（L2）、锚点核查（L2）与待确认候选存储（L3）。
export { extractFacts } from '../memoryExtract.js';
export { anchorExtractMeta } from '../anchorCheck.js';
export { addPending, listPending, removePending } from '../extractStore.js';
export { withoutKnownFacts } from '../memory/extractConfirmation.js'; // 候选入队前去掉记忆里已有的（NOOP）
