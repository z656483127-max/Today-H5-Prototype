// 关系域读取模型（L3）：聚合关系图存储、事件记录与事件采集留痕。
// 事件采集属 L1，经判定层（judge/eventIngest）相邻转出。
// HTTP 入口只允许依赖应用服务（L4），不得直连本层。
export { createRelationStore } from '../relationGraph.js';
export { cascadeDelete } from '../events/record.js';
export { recordRelationSaved } from '../judge/eventIngest.js';
