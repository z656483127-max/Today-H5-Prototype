// 事实抽取读取模型（L3）：聚合抽取规则（L2）、锚点核查（L2）与待确认候选存储（L3）。
export { extractFacts } from '../memoryExtract.js';
export { anchorExtractMeta } from '../anchorCheck.js';
export { addPending, listPending, removePending, clearPending } from '../extractStore.js';
