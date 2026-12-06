// TM3 前置：任务处置状态机（回流自验证仓 D2，commit ac662f0）。
// complete/defer/restore/cancel 为 OWN 用户处置值（disposition 轴：pending/done/deferred/cancelled，仅用户写）；
// 与 Task 执行状态轴（5 态：queued/running/succeeded/failed/needs_reconciliation，仅 worker 写）分离，
// 两轴互不覆盖（F6）。awaiting_confirm 属 run 草案轴（runs 表），不在本处置机内，本机也无其写入点。
// cancel 是唯一跨轴动作（DSH 任务单 ③，2026-12-06）：处置写 cancelled 的同时把执行轴落到 canceled——
// 这既是取消的语义本身（queued/running 不再被 worker 认领/回写），也是 isOpenTask 的闭口判据（CLOSED_TASK）。
// cancel 终态不可 restore：执行轴无法得知取消前的状态，恢复会产生「看不见也不执行」的僵尸任务。
export const DISPOSITIONS = { complete: 'done', defer: 'deferred', restore: 'pending', cancel: 'cancelled' };
export const DISPOSITION_VALUES = ['pending', 'done', 'deferred', 'cancelled'];

// 纯转换（可独立测试）。返回 {ok,status,unchanged} 或 {error:'illegal_action'|'illegal_transition'}
export function nextStatus(current, action) {
  const target = DISPOSITIONS[action];
  if (!target) return { error: 'illegal_action' };
  const cur = DISPOSITION_VALUES.includes(current) ? current : null;
  if (!cur) return { error: 'illegal_transition' }; // 未知状态一律 409
  if (cur === target) return { ok: true, status: target, unchanged: true }; // 同状态幂等，不写库
  if (action === 'cancel') {
    // pending/deferred（未办完）可取消；done 不可直接取消（先恢复）；cancelled 幂等已在上行命中
    return (cur === 'pending' || cur === 'deferred') ? { ok: true, status: 'cancelled' } : { error: 'illegal_transition' };
  }
  if (action === 'restore') {
    return (cur === 'done' || cur === 'deferred') ? { ok: true, status: 'pending' } : { error: 'illegal_transition' };
  }
  return cur === 'pending' ? { ok: true, status: target } : { error: 'illegal_transition' };
}

// 服务函数：读-判-写。404 缺任务；400 非法 action；409 非法转换；500 存储失败（不返回成功）
export function applyDisposition(taskStore, taskId, action) {
  const task = taskStore.tasks.get(taskId);
  if (!task) return { status: 404, error: '任务不存在' };
  const st = nextStatus(task.disposition || 'pending', action);
  if (st.error) return { status: st.error === 'illegal_action' ? 400 : 409, error: st.error };
  if (!st.unchanged) {
    const patch = { disposition: st.status };
    if (action === 'cancel') patch.status = 'canceled'; // 取消同时闭合执行轴（见文件头注释）
    const r = taskStore.tasks.update(taskId, patch);
    if (!r || r.ok === false) return { status: 500, error: (r && r.error) || '存储更新失败' };
  }
  return { status: 200, task: taskStore.tasks.get(taskId), unchanged: !!st.unchanged };
}
