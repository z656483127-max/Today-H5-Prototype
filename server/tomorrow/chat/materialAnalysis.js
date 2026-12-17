// 材料分析（material analysis，2026-12-15）：用户把材料交进来（附件 / 拍照 OCR / 从任务里选）后，
// 让模型按 Today 级分析结构直接交付，而不是复述全文或先反问偏好。
//
// 定位：本模块只产出「提示/上下文」，不改 reply.js 的既有注入顺序。
// chat/context.js 在 prepareOwnerReply 里把本指引追加到 attachmentContext.earlierText：
//   reply.js 会把 earlierText 放进本轮系统事实段（guidanceText，预算紧时也保留），
//   对两条路径同时生效：① 官方 Files API 的 file part（currentDocs，正文不进 prompt）
//   ② 本地解析正文（currentText，贴在最新一条用户消息后）。
// 没有任何附件/选材时返回空串，既有请求形状逐字不变。
//
// 事实口径（写进提示、不夸大）：
//   · 官方 Files API / 本地解析都可能只给「开头」（chatFiles.js 的 CHAT_FILE_PROMPT_CHARS / CHAT_FILE_EARLIER_CHARS）；
//   · 图片/扫描件按识别结果读，关键数字/条款拿不准要提醒核对原件；
//   · 任务选材是「从任务页读到的本人任务 + 材料摘要」，不是上传文件，来源写「来自你的任务」，不得编造任务里没有的内容；
//   · 不谎称已建任务/已生成材料：要调用工具并看到成功结果再说。

export const MATERIAL_GUIDE_MARK = '【材料分析要求（本轮有材料）】';
export const TASK_MATERIAL_PREFIX = '任务材料-';

// 与 chatFilesContext 的块标题、【附件】note 同口径：从 attachmentContext 里认出这一轮有哪些材料。
export function materialAttachmentNames(attachmentContext) {
  const att = attachmentContext && typeof attachmentContext === 'object' ? attachmentContext : null;
  if (!att) return [];
  const names = [];
  if (Array.isArray(att.currentDocs)) for (const d of att.currentDocs) if (d && typeof d.name === 'string' && d.name) names.push(d.name);
  const re = /【附件「([^」\n]{1,120})」/g;
  for (const key of ['currentText', 'earlierText', 'currentDocsText']) {
    const s = typeof att[key] === 'string' ? att[key] : '';
    let m;
    while ((m = re.exec(s))) names.push(m[1]);
  }
  return [...new Set(names)];
}

export function hasMaterialAttachment(attachmentContext) {
  const att = attachmentContext && typeof attachmentContext === 'object' ? attachmentContext : null;
  if (!att) return false;
  if (Array.isArray(att.currentDocs) && att.currentDocs.some((d) => d && typeof d.fileId === 'string' && d.fileId)) return true;
  for (const key of ['currentText', 'earlierText', 'currentDocsText']) {
    if (typeof att[key] === 'string' && att[key].trim()) return true;
  }
  return false;
}

/**
 * 本轮是否真的带了材料（审计 F2）：之前发过的文件（earlierText / 之前的图片引用）不算。
 * chatFilesContext 给 currentCount / earlierDocsCount；测试或旧调用方注入的形状没有这两个键时，
 * 按 currentText / currentDocsText / currentDocs 判断（与旧口径一致，earlierText 不再算本轮）。
 */
export function hasCurrentAttachment(attachmentContext) {
  const att = attachmentContext && typeof attachmentContext === 'object' ? attachmentContext : null;
  if (!att) return false;
  if (Number.isFinite(att.currentCount)) return att.currentCount > 0;
  if (typeof att.currentText === 'string' && att.currentText.trim()) return true;
  if (typeof att.currentDocsText === 'string' && att.currentDocsText.trim()) return true;
  const docs = Array.isArray(att.currentDocs) ? att.currentDocs.filter((d) => d && typeof d.fileId === 'string' && d.fileId).length : 0;
  const earlierDocs = Number.isFinite(att.earlierDocsCount) ? att.earlierDocsCount : 0;
  return docs - earlierDocs > 0;
}

/**
 * 本轮材料分析指引。没有材料 → ''（既有请求零变化）。
 * @param {object|null} attachmentContext chatFilesContext() 的返回（或测试注入的等价形状）
 * @returns {string}
 */
export function materialAnalysisGuide(attachmentContext) {
  // 只在本轮真的带了材料、且不是把刚发过的同一份原样再发一次时才给分析结构（审计 F2：之前发过的文件会让后面 24 小时
  // 每一轮都被要求「结论/关键事实/风险/下一步」；重复发图又与「简短说刚看过」打架）。
  if (!hasMaterialAttachment(attachmentContext) || !hasCurrentAttachment(attachmentContext) || attachmentContext.repeated === true) return '';
  const names = materialAttachmentNames(attachmentContext);
  const taskNames = names.filter((n) => n.startsWith(TASK_MATERIAL_PREFIX));
  const fileNames = names.filter((n) => !n.startsWith(TASK_MATERIAL_PREFIX));
  const sources = [];
  if (fileNames.length) sources.push('用户上传的附件：' + fileNames.map((n) => '「' + n + '」').join('、'));
  if (taskNames.length) sources.push('用户从任务里选的本人任务与材料：' + taskNames.map((n) => '「' + n.replace(/^任务材料-/, '').replace(/\.txt$/i, '') + '」').join('、') + '（来源写「来自你的任务」，这是任务页只读汇总，不是上传文件）');
  return [
    MATERIAL_GUIDE_MARK,
    '这一轮用户把材料交给你了' + (sources.length ? '（' + sources.join('；') + '）' : '') + '。请直接读懂并分析，**不要先反问偏好，不要复述全文**；用户只问某一点就先答那一点，再补关键项。按下面结构交付（材料简单就短，默认 300–600 字，用短标题/项目符号，不寒暄）：',
    '1）一句结论：这是什么材料（类型/主题/范围），最要紧的判断是什么。',
    '2）关键事实：逐条列数字、日期/截止、金额/比例（保留含税/不含税口径）、负责人、条款、承诺；每条尽量带出处——PDF/长文标页码或章节（如「第 3 页·第四条」「附件一」），PPT/表格标第几页/哪个 sheet/表，没页码就引原文短句（≤30 字，加引号）；材料里没有的不要补。',
    '3）风险 / 矛盾 / 缺失：指出前后不一致（正文与附件、周报与会议纪要、预算与计划的口径/日期/金额冲突）、无上限或模糊表述、缺签字/缺日期/缺金额等；能量化就给数（如每日违约金 = 合同总额 × 0.5%），并说明影响。',
    '4）下一步：给可执行建议（谁 / 什么时候前 / 做什么），或可提取成任务的事项（写清任务名 + 截止）。要建任务或生成材料必须真的调用对应工具、看到成功结果再说；没调用就不能说「已建好/已生成」——只写「建议任务：…」或下一步清单，**不要反问「要建任务吗/说一声我建/需要我建吗」**；用户明确要建时再调用工具。',
    '5）不确定就明说：材料里没写/看不出来/只有开头看不到后面，直接说还需要哪一段；图片由视觉模型直接看画面（场景/主体/人物/图表/文字都行，不是只识别文字；不要因为图片里没有可读文字就说看不到内容）；看不清或关键数字/条款拿不准时如实说明并提醒用户核对原件。',
    '6）用户只发材料没提问题时，默认按「一句结论 + 3–6 条关键事实（带出处）+ 风险/疑点 + 下一步」直接交付。',
    '7）如果材料名是「任务材料-…」：那是用户从任务页选中的本人任务及其材料摘要；来源写「来自你的任务」，不要把它说成上传的文件，也不要编造任务里没有的内容。',
  ].join('\n');
}

/** 把指引并入 attachmentContext（不改原对象；无材料时原样返回同一引用）。供 chat/context.js 调用。 */
export function withMaterialAnalysisGuide(attachmentContext) {
  if (!hasMaterialAttachment(attachmentContext) || !hasCurrentAttachment(attachmentContext) || attachmentContext.repeated === true) return attachmentContext;
  const guide = materialAnalysisGuide(attachmentContext);
  if (!guide) return attachmentContext;
  const earlier = typeof attachmentContext.earlierText === 'string' ? attachmentContext.earlierText.trim() : '';
  if (earlier.includes(MATERIAL_GUIDE_MARK)) return attachmentContext;
  return { ...attachmentContext, earlierText: [earlier, guide].filter(Boolean).join('\n\n') };
}
