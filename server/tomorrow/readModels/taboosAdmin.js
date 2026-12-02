// 禁忌管理读取模型（L3）：聚合屏蔽规则（L2 判定）与禁忌事件留痕（L1，经 L2 转出）。
export { createSuppressionStore } from '../suppression.js';
export { recordTabooMoved } from '../judge/eventIngest.js';
