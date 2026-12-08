// 9 trace 查询（L4 应用服务）：operationId → 三层台账流水链（receipts → task_attempts → task_events）。
// 数据全部来自既有台账（008_receipts / 013_task_attempts / task_events），零新增存储、零迁移。
// owner 分区：authn 模式以 actor 过滤（不跨 owner 泄漏）；demo 单 owner 按 store 契约 owner_id IS NULL。
import { storeForOwner } from '../authn/ownerStore.js';
import { authnEnabled } from '../authn/index.js';

export function traceOperation(actor, operationId) {
  if (typeof operationId !== 'string' || !operationId.trim() || operationId.trim().length > 128) return null;
  const ownerId = authnEnabled() ? actor : null;
  return storeForOwner(actor).tasks.traceByOperation(operationId.trim(), ownerId);
}
