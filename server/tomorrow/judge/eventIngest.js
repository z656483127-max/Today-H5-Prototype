// 判定层（L2）对基础能力层（L1）的相邻依赖入口。
// 事件采集（events/ingest，L1）只能被相邻层直接依赖：读取模型（L3）经本模块
// 取得事件写入/留痕能力，避免 L3+ 跨级直连 L1。
export { recordTabooMoved, recordRelationSaved, recordMemorySaved } from '../events/ingest.js';
