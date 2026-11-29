// TM3 前置：任务处置状态机（回流自验证仓 D2，commit ac662f0）。
// complete/defer/restore 为 OWN 用户处置值（disposition 轴：pending/done/deferred，仅用户写）；
// 与 Task 执行状态轴（5 态：queued/running/succeeded/failed/needs_reconciliation，仅 worker 写）分离，
// 两轴互不覆盖（F6）。awaiting_confirm 属 run 草案轴（runs 表），不在本处置机内，本机也无其写入点。
export const DISPOSITIONS = { complete: 'done', defer: 'deferred', restore: 'pending' };
export const DISPOSITION_VALUES = ['pending', 'done', 'deferred'];

// 纯转换（可独立测试）。返回 {ok,status,unchanged} 或 {error:'illegal_action'|'illegal_transition'}
export function nextStatus(current, action) {
  const target = DISPOSITIONS[action];
  if (!target) return { error: 'illegal_action' };
  const cur = DISPOSITION_VALUES.includes(current) ? current : null;
  if (!cur) return { error: 'illegal_transition' }; // 未知状态一律 409
  if (cur === target) return { ok: true, status: target, unchanged: true }; // 同状态幂等，不写库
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
    const r = taskStore.tasks.update(taskId, { disposition: st.status });
    if (!r || r.ok === false) return { status: 500, error: (r && r.error) || '存储更新失败' };
  }
  return { status: 200, task: taskStore.tasks.get(taskId), unchanged: !!st.unchanged };
}
