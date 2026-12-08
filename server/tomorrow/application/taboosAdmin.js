// 禁忌管理应用服务（L4）：归纳禁忌读口、屏蔽规则与事件留痕；入口不再直连反馈存储/屏蔽判定。
export { defaultFeedbackStore } from '../feedback.js';
export { createSuppressionStore, recordTabooMoved } from '../readModels/taboosAdmin.js';
