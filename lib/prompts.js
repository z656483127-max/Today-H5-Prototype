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

export function memoryExtractionPrompt() {
  return `从下面这段用户消息中抽取值得长期记住的信息（偏好、身份、项目、习惯、重要日期、关系），最多 2 条。
只输出 JSON：{"memories":[{"content":"一句话事实","domain":"work|life|health|projects|people","kind":"fact|preference|summary","subject":"self|agent|other"}]}
subject：关于用户自己=self；关于 AI（助手自己承诺/被纠正）=agent；关于第三方人=other。
没有值得记的就输出 {"memories":[]}。`;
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
