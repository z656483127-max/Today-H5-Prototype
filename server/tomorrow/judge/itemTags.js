// itemTags.js —— 条目标签派生（A2，规则拟合；后续可由模型标签器替换，替换前须过评测门槛）。
// 输出 { imp, cap, ctx[中文情境], rel, tagSource:'rule', tagWhy[] }；不出置信度（红线）。
// 用户裁决 #4：用户自有任务恒为核心层（rel='core'），不参与关系层降级。

const RULES = Object.freeze({
  impHigh: /报价|合同|评审|截止|月底|报销|付款|面试|医院|考试|客户|上线|封版|交付|签约|急/,
  impMid: /妈妈|爸爸|孩子|家人|朋友|生日|电话|游泳|健身|体检|会议|开会/,
  capHigh: /整理.*方案|写|读完|分析|报告|笔记|方案/,
  capMid: /听完|录音|报销|准备|核对|整理/,
  ctxWork: /供应商|采购|报价|评审|会议|开会|报销|季度|客户|方案|上线|周报|日报|同事|老板|项目|合同/,
  ctxCommute: /通勤|路上|地铁|开车|出差/,
  ctxHome: /妈妈|爸爸|孩子|游泳|周末|读完|晚上|家|买|健身|看书|电影|生日|朋友|聚会/,
});

function hit(re, t) {
  const m = re.exec(t);
  return m ? m[0] : null;
}

export function ruleTag(text) {
  const t = String(text || '');
  const why = [];
  let imp = 'low';
  let cap = 'low';
  let m;
  if ((m = hit(RULES.impHigh, t))) { imp = 'high'; why.push('重要度 高 ←「' + m + '」'); }
  else if ((m = hit(RULES.impMid, t))) { imp = 'mid'; why.push('重要度 中 ←「' + m + '」'); }
  else why.push('重要度 低 ← 未命中关键词');
  if ((m = hit(RULES.capHigh, t))) { cap = 'high'; why.push('所需容量 高 ←「' + m + '」'); }
  else if ((m = hit(RULES.capMid, t))) { cap = 'mid'; why.push('所需容量 中 ←「' + m + '」'); }
  else why.push('所需容量 低 ← 短动作');
  const ctx = [];
  if (hit(RULES.ctxWork, t)) ctx.push('工作');
  if (hit(RULES.ctxCommute, t)) ctx.push('通勤');
  if (hit(RULES.ctxHome, t)) ctx.push('居家', '休息');
  if (!ctx.length) { ctx.push('工作'); why.push('适合情境 工作 ← 未命中，默认工作'); }
  else why.push('适合情境 ' + ctx.join('/'));
  return { imp, cap, ctx, rel: 'core', tagSource: 'rule', tagWhy: why };
}

// 用户自有任务（plan）→ 标签。文本 = 标题 + 各事项 + 原话。rel 恒 core（J4）。
export function tagsOfTask(task) {
  const r = (task && task.result) || {};
  const items = Array.isArray(r.items) ? r.items.map((x) => x && x.what).filter(Boolean) : [];
  const text = [task && task.name, r.title, ...items, task && task.description].filter(Boolean).join(' ');
  const tags = ruleTag(text);
  return { ...tags, rel: 'core', origin: 'mine', tagWhy: [...tags.tagWhy, '关系 核心 ← 你自己的事（恒为核心层）'] };
}
