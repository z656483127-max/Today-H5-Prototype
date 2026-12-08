// 9 维标签器（4 新写 + 4 复用现成 + T4 三轴映射）
// 依据：定稿《宪法与架构定稿》§3.4 标签 9 维 + §一③ T4 三轴映射。
// 输出每维：{ value, why, source }；source ∈ 'rule'|'model'|'user'|'device'|'system'。
// 复用（定稿 §一Q1 裁定：写明映射不扩维度）：
//   T1 主题   ← feedbackShadow.normalizeTopicText / topicKey
//   （口径单一来源 = feedbackShadow.topicKey（sha256 归一）；memory/retrieve.normKey（小写去空白保守实现）与 memory/inject.topicKeyOf（theme|domain|scope 回退）为兼容保留，勿合并）
//   T3 时间锚 ← dueTime.dueOf（绝对 dueAt）+ 生命周期
//   T6 重要度 ← itemTags.ruleTag.imp
//   T8 情境   ← itemTags.ruleTag.ctx
// 新写（4 个规则函数）：T2 人物、T5 行为意图、T7 生命周期、T9 敏感度。
// T4 来源三轴映射（定稿）：可信度→origin.trust（spoken 五档）；时效→T7 生命周期；可验证性→certainty + origin.channel。

export const CHANNELS = ['chat', 'voice', 'plan', 'memory', 'taboo', 'calendar', 'relation', 'feedback', 'insight', 'system'];

const PERSON_HINTS = /(妈妈|爸爸|孩子|老婆|老公|妻子|丈夫|儿子|女儿|王总|李总|张总|客户|同事|老板|朋友|家人|爸爸|妈妈|哥|姐|弟|妹)/;
const INTENT_WORDS = {
  'inform': /(知道|了解|告诉你|说一下|通知|得知)/,
  'task': /(要做|记得|提醒|帮我|安排|处理|完成|跟进|交|提交|开会|买|订|预约)/,
  'warn': /(小心|注意|别忘|截止|过期|紧急|尽快|必须|一定)/,
  'ask': /(吗|呢|？|\?|怎么|如何|什么|为什么)/,
  'mood': /(累|困|烦|焦虑|开心|难过|生气|高兴|兴奋|低落|压力)/,
};
export function intentOf(text) {
  const s = String(text || '');
  if (INTENT_WORDS.warn.test(s)) return 'warn';
  if (INTENT_WORDS.mood.test(s)) return 'mood';
  if (INTENT_WORDS.ask.test(s)) return 'ask';
  if (INTENT_WORDS.task.test(s)) return 'task';
  if (INTENT_WORDS.inform.test(s)) return 'inform';
  return null;
}

// T7 生命周期（施工任务书 §1.3）：once（有 dueAt 到期失效）/ expires（显式过期）/ long（长期）/ never（taboo）
// 定稿 §一Q1 规则：trust=spoken 且内容是状态自述（累/没睡好/心情）→ 强制 once（当天失效）
const STATE_SELF = /(累|困|没睡好|心情|状态|焦虑|烦|难过|开心|生气|压力|饿|渴|冷|热)/;
export function lifecycleOf({ intent, hasDueAt, expiresAt, decay, text, type } = {}) {
  // taboo → never（永不衰减，施工任务书）
  if (type === 'taboo') return 'never';
  // 状态自述 → 当天失效（定稿规则：陈旧自述不得当当前状态）
  if (intent === 'mood' || STATE_SELF.test(String(text || ''))) return 'once';
  // 有 dueAt → once（到期即失效，施工任务书；不是 expires）
  if (hasDueAt) return 'once';
  if (expiresAt != null) return 'expires';
  return 'long';
}

// T9 敏感度（施工任务书 §1.3）：normal / health / finance / others_privacy；
// subject='other' 自动 others_privacy（他人的事天然是隐私）
const HEALTH = /(病情|病历|体检|吃药|就医|医院|抑郁症|心理|身体|体重|血压|血糖|睡眠|头痛|不舒服)/;
const FINANCE = /(工资|收入|存款|密码|身份证|银行卡|贷款|负债|账户|转账|报销|钱)/;
export function sensitivityOf(text, domain, subject) {
  if (subject === 'other') return 'others_privacy';
  if (domain === 'health' || HEALTH.test(String(text || ''))) return 'health';
  if (FINANCE.test(String(text || ''))) return 'finance';
  return 'normal';
}

// T2 人物：规则抽取人名（无外部源，只认常见称谓+姓+总/经理）
// 施工任务书 §1.3：匹配已知关系名单（knownPersons）→ 未匹配记字符串并标 unresolved
export function personsOf(text, knownPersons = []) {
  const s = String(text || '');
  const known = new Set((Array.isArray(knownPersons) ? knownPersons : []).map((n) => String(n || '').trim()).filter(Boolean));
  const out = [];
  for (const m of s.matchAll(/(?:[王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤])/g)) {
    // 姓后跟"总/经理/哥/姐/老师"或 2-3 字名（简化：姓+后缀）
    const after = s.slice(m.index + 1, m.index + 5);
    // Anchor once; an interior 姨/叔 does not imply a successful prefix match.
    const title = /^(阿姨|大叔|大爷|大妈|小姨|叔叔|伯伯|阿伯|总|经理|哥|姐|老师|叔|姨|董|同学)/u.exec(after);
    if (title) out.push(m[0] + title[0]);
  }
  // 亲属称谓
  for (const k of ['妈妈', '爸爸', '孩子', '老婆', '老公', '妻子', '丈夫', '儿子', '女儿']) {
    if (s.includes(k)) out.push(k);
  }
  // 匹配已知名单 → 返回 {name, resolved:true|false}
  return [...new Set(out)].map((name) => ({
    name,
    resolved: known.size ? known.has(name) : false,
  }));
}

// T6/T8 复用 itemTags.ruleTag
export async function ruleTagOf(text) {
  const { ruleTag } = await import('./itemTags.js');
  return ruleTag(String(text || ''));
}
