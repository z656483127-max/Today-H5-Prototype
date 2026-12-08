// 关系域应用服务（L4）：关系图读写、解除关联与事件留痕；HTTP 入口只调本服务。
export { createRelationStore, cascadeDelete, recordRelationSaved } from '../readModels/relations.js';
