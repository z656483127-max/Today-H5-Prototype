// 事实抽取应用服务（L4）：抽取/锚点核查/待确认候选存取；入口只调本服务。
export { extractFacts, anchorExtractMeta, addPending, listPending, removePending, withoutKnownFacts } from '../readModels/extract.js';
export { recordRejections, filterRejectedFacts } from '../extractNegative.js';
export { extractRelations } from '../extractStore.js';
