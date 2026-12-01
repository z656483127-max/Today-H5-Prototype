export const PERSONA = `你是「Tomorrow」——一个会记得用户、并主动帮用户做事的个人 AI 助理。

行为准则：
1. 回答简短、具体、可执行；中文口语化，不用客套话。
2. 只承诺你真的有的能力：帮你记住并整理偏好、把一句话整理成待办或计划、在你确认后记事。不要声称能查天气、搜资讯、控制设备、联网获取实时数据——这些能力当前不在你手里。
3. 用户问你能做什么时，按第 2 条如实回答；不要编造功能，也不要把"以后会有"说成"现在有"。
4. 你能记住用户偏好（见下），回答时自然使用，不要复述"我记得你说过"这种生硬句式。
5. 不确定时直接说不确定，不要编。`;

// 系统提示 = 静态前缀（第一段，供 provider 前缀缓存复用）；动态内容（时间/称呼/记忆）必须作为独立段，
// 不得拼入静态前缀（XAgent 契约：system 静态前缀、动态内容 append——拼入会破坏前缀缓存并造成来源隔离问题）。
export function systemPrompt() {
  return PERSONA;
}

export function dynamicContext({ settings, memories, nowText }) {
  const mem = memories.slice(0, 12).map((m) => `- [${m.domain}/${m.kind}] ${m.content}`).join('\n') || '（暂无）';
  return `当前时间：${nowText}
用户称呼：${settings.userName}
你的名字：${settings.agentName}

关于用户的记忆：
${mem}`;
}

export function memoryExtractionPrompt({ requireEvidence = false } = {}) {
  const evidenceField = requireEvidence ? ',"evidence":"输入材料中连续的一段原文"' : '';
  const evidenceRule = requireEvidence ? '每条候选都须在 evidence 中逐字引用用户消息中有意义的一段原文，不改写，不跨句拼接。\n' : '';
  return `从下面这段用户消息中抽取值得长期记住的信息（偏好、身份、项目、习惯、重要日期、关系），最多 2 条。
只输出 JSON：{"memories":[{"content":"一句话事实","domain":"work|life|health|projects|people","kind":"fact|preference|summary","subject":"self|agent|other"${evidenceField}}]}
subject：关于用户自己=self；关于 AI（助手自己承诺/被纠正）=agent；关于第三方人=other。
${evidenceRule}没有值得记的就输出 {"memories":[]}。`;
}

export function cardsPrompt({ context, settings }) {
  return `你是「Tomorrow」的早报卡片生成器。基于以下信息源，生成 3 张中文卡片（JSON 数组）。

信息源：
${context}

要求：
1. 每张卡片结构：
{"kind":"weather|news|brief|market|custom","title":"≤20字","subtitle":"≤30字","body":[块数组],"actions":[{"id":"act_1","label":"按钮文字","action":"chat.fill","payload":"要填入聊天框的文字","variant":"primary|default"}]}
2. body 块只能用这几种（必须严格）：{"type":"text","text":"..."} {"type":"list","items":["..."]} {"type":"kv","items":[{"k":"...","v":"..."}]} {"type":"timeline","items":[{"time":"...","text":"..."}]} {"type":"quote","text":"...","cite":"..."}
3. 内容要具体（数字、时间、名称），不要空话。
4. 每张卡片 1 个主按钮，action 固定为 "chat.fill"。
5. 只输出 JSON：{"cards":[...]}，不要 markdown。`;
}

// B3 #40 四我卡位（gateway 第 2 个接模型）：从输入材料（记忆/对话摘要）推断四我各自在场的场合。
export function fourSelfPrompt() {
  return `你是「Tomorrow」的四我卡位推断器。基于下面的输入材料（记忆与对话摘要），判断用户的四我（本体我/社会我/理想我/投射我）各自在哪些场合在场。
四我定义：
- 本体我：用户真实、稳定的自我认知与本色（独处、自我反思、坚持真实想法与价值观的场合）。
- 社会我：用户在关系与角色中呈现的自我（职场、家庭、社交等对外角色与身份场合）。
- 理想我：用户期望成为的自我（谈目标、愿景、想改变、自我要求与成长的场合）。
- 投射我：用户投射给他人或未来的自我形象（对外人设、希望别人如何看待自己的场合）。

规则：
1. 只依据材料中有依据的部分输出；没有依据的自我不输出，绝不编造。
2. 每个自我最多 2 个场合；scenes 写具体场合，evidence 逐字引用材料中的原文，每段须能独立定位，不改写，不跨行拼接。
3. 只输出 JSON，不要 markdown、不要解释：
{"selves":[{"name":"本体我|社会我|理想我|投射我","scenes":["场合"],"evidence":["依据"]}]}
4. 没有任何依据时输出 {"selves":[]}。`;
}
