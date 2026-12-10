// C 线 · 底座第三期：每一步的验收（DSH 2026-12-10）【L3 运行时纯规则】
// 口径（任务卡 C3）：每步结果过一道检查——「是否真做了」「有没有依据」，不合格重试 1 次或如实说明。
//   · 能力返回 ok:false → 不算做成（哪怕文案写「好了」）；按原因判断能不能重试；
//   · 写操作（建/改/取消任务、派后台任务）必须带回真正写进去的条目（task/id/name），没条目 = 没证据 = 不算做成；
//   · 读操作必须有正文或结构化结果，空结果不算「查到了」；
//   · 写操作一律不自动重试：同一步写两遍比「如实说没做成」更糟（任务可能重复建）。读操作可重试 1 次。
// 纯函数：不写盘、不调模型；调用方拿 verdict.retryable 决定是否重试。
export const RETRYABLE_CODES = Object.freeze(['capability.failed', 'capability.timeout', 'capability.bad_result']);

// 有副作用的写操作：重试可能造成重复写入，不自动重试。
export const WRITE_CAPABILITIES = Object.freeze([
  'task_create', 'task_complete', 'task_cancel', 'task_reschedule',
  'agent_task_create', 'generate_document', 'generate_visual_page',
]);

function clip(value, limit) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit) + '…' : text;
}

/** 从执行器的成功结果里抠出「真写进去的条目」；没有就 null。 */
export function writtenEntity(step, result) {
  const data = result && result.data;
  if (!data || typeof data !== 'object') return null;
  if (data.task && typeof data.task === 'object') return data.task;
  for (const key of ['id', 'taskId', 'name']) {
    if (data[key] !== undefined && data[key] !== null && String(data[key]).trim()) return data;
  }
  if (step && step.capability === 'agent_task_create' && data.agentTask) return data.agentTask;
  return null;
}

/** 一步的验收结论：{ ok, retryable, code, reason, evidence }。 */
export function verifyStep(step, result) {
  const capability = step && step.capability ? String(step.capability) : '';
  if (!result || typeof result !== 'object') {
    return { ok: false, retryable: true, code: 'plan.no_result', reason: '执行器没有返回结果', evidence: null };
  }
  if (result.ok === false) {
    const code = String(result.code || 'capability.failed');
    const write = WRITE_CAPABILITIES.includes(capability);
    return {
      ok: false,
      retryable: !write && RETRYABLE_CODES.includes(code),
      code,
      reason: clip(result.message || '这一步没做成', 120),
      evidence: null,
    };
  }
  const text = clip(result.text, 600);
  const data = result.data;
  const hasData = !!data && (typeof data !== 'object' || Object.keys(data).length > 0);
  if (WRITE_CAPABILITIES.includes(capability) && !writtenEntity(step, result)) {
    // 说成功了却没给出写进去的条目：可能是假成功，不算做成；写操作不重试，交给回执如实说。
    return { ok: false, retryable: false, code: 'plan.no_written_entity', reason: '说成功了，但没给出真正写进去的条目', evidence: null };
  }
  if (!text && !hasData) {
    return { ok: false, retryable: !WRITE_CAPABILITIES.includes(capability), code: 'plan.no_evidence', reason: '没有返回依据（正文和结构化结果都是空的）', evidence: null };
  }
  return { ok: true, retryable: false, code: null, reason: null, evidence: text || clip(JSON.stringify(data), 300) };
}
