// reasons/catalog.js —— judge4 理由码目录（A4）：每条判断只带 code，文案由这里按模板生成。
// 红线：无评分/百分比/置信度；每个 code 标注是否「可撤回」（红线 5：一切降级/禁忌/延后/屏蔽可撤回）。
// group：前端「今天没说的」按 group 分组（主 feed 只放给出的：keep/reform）。

export const REASONS = Object.freeze({
  // ---- 四参数 judge4 v1 ----
  REL_TOO_FAR: { group: 'REL_TOO_FAR', revocable: true, text: (c) => '关系较远 —— 此刻只看' + c.wantRel + '层，这条属于' + c.itemRel + '层，先放在压下的里（不是不给）' },
  TIMING_NO: { group: 'TIMING_NO', revocable: true, text: () => '此刻时机不行 —— 延后到你方便时，不会丢' },
  CAP_OVER_IMPORTANT: { group: null, revocable: true, text: () => '超出此刻容量，但内容重要 —— 改成一句话' },
  CAP_OVER: { group: 'CAP_OVER', revocable: true, text: () => '超出此刻容量 —— 延后到你有余力时' },
  CTX_MISMATCH_IMPORTANT: { group: null, revocable: true, text: (c) => '适合「' + c.itemCtx + '」而你在' + c.here + '，但内容重要 —— 压成一句提示' },
  CTX_MISMATCH: { group: 'CTX_MISMATCH', revocable: true, text: (c) => '适合「' + c.itemCtx + '」，你此刻在' + c.here + ' —— 换个场合再给' },
  CAP_TIGHT: { group: null, revocable: true, text: (c) => (c.capacity === 'full' ? '容量已满' : '容量偏紧') + ' —— 只留要点，细节收进入口' },
  TIMING_LATER: { group: null, revocable: true, text: () => '时机可延后，这条不急 —— 先给一句，细节稍后' },
  ALL_FIT: { group: null, revocable: false, text: (c) => {
    /* 具体化（不是每张卡同一句套话）：带上这张卡自己的场合与此刻场景。 */
    const bits = [];
    if (c && c.itemCtx) bits.push('适合「' + c.itemCtx + '」');
    if (c && c.here) bits.push(c.here === c.itemCtx ? '此刻就在' + c.here : '你此刻在' + c.here);
    return '信息、人、时刻都合适 —— 现在给' + (bits.length ? '。' + bits.join('，') : '');
  } },
  // ---- 决策链显式信号 ----
  MUTED: { group: 'MUTED', revocable: true, text: () => '你设了不再提醒（可在禁忌区恢复）' },
  SUPPRESSED: { group: 'SUPPRESSED', revocable: true, text: () => '已按屏蔽规则不给（可撤回）' },
  EXEC_FAILED: { group: 'EXEC_FAILED', revocable: false, text: (c) => (c.status === 'failed' ? '执行没成功，不给（失败原因在任务详情）' : '还在执行，完成后再给') },
  USER_DISMISS: { group: 'USER_MARKED', revocable: true, text: (c) => (c.alsoNotInterested ? '你之前忽略过，也标记了不感兴趣（都可撤回）' : '你之前忽略过（可撤回）') },
  USER_NOT_INTERESTED: { group: 'USER_MARKED', revocable: true, text: () => '你标记了不感兴趣（可撤回）' },
  USER_WAKE: { group: null, revocable: true, text: () => '你说现在就看 —— 今天照办，明天恢复按参数判断' },
  USER_DEFERRED: { group: 'USER_DEFERRED', revocable: true, text: () => '你标记了稍后（到期自动恢复，可提前）' },
  DONE: { group: null, revocable: true, text: () => '已完成 —— 只留一句结果' },
  PREF_CONCISE: { group: null, revocable: true, text: () => '按偏好：默认简洁' },
  SHADOW_TOPIC: { group: null, revocable: true, text: () => '你对同主题标过不感兴趣 —— 改为简洁呈现（可撤回）' },
  // ---- 修饰：状态来源约束（A5，红线 4） ----
  STATE_UNCONFIRMED: { group: null, revocable: false, text: (c) => '此刻' + c.param + '是' + (c.source === 'default' ? '默认值' : '推断值') + '、没经你确认 —— 只改形态，不压下' },
});

export const SILENT_GROUPS = Object.freeze([
  { group: 'TIMING_NO', title: '延后 · 时机不行', action: 'wake' },
  { group: 'CAP_OVER', title: '延后 · 超出此刻容量', action: 'wake' },
  { group: 'CTX_MISMATCH', title: '延后 · 换个场合再给', action: 'wake' },
  { group: 'USER_DEFERRED', title: '延后 · 你标记的稍后', action: 'wake' },
  { group: 'REL_TOO_FAR', title: '延后 · 关系较远', action: 'wake' },
  { group: 'USER_MARKED', title: '不给 · 你标记的', action: 'revoke' },
  { group: 'SUPPRESSED', title: '不给 · 屏蔽规则', action: 'revoke' },
  { group: 'EXEC_FAILED', title: '没给 · 执行未完成', action: 'detail' },
]);

export function reasonOf(code, ctx = {}, role = 'main') {
  const r = REASONS[code];
  if (!r) throw new Error('unknown reason code: ' + code);
  return { code, role, text: r.text(ctx), revocable: r.revocable };
}

export function groupOf(code) {
  const r = REASONS[code];
  return r ? r.group : null;
}
