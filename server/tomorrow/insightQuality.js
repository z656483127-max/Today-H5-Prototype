// A5 · 照见/重要发现读口质量闸（纯函数，G3/G4 读侧兜底；不改写、不删除底层数据）
// 目标：question / greeting / meta_test / system_outcome / 指令回声 / 内部主题 不进入
// 「照见候选」「重要发现」「事实回溯」；只做保守过滤，拿不准时保留（宁可少删，不误杀真实主题）。
// 与 A2 的 factKind 契约对齐：A2 合并后，fact 若带 kind=system_outcome|meta_test 直接排除
// （此处不 import A2 文件，避免跨分支依赖）；文本规则作为分型未覆盖/旧数据的兜底。
export const INSIGHT_QUALITY_VERSION = 1;

// 系统结果/助手动作：不是「关于用户」的发现（G2/G3）。
const SYSTEM_OUTCOME = /(?:我替你办成了|我替你办成|我替你办的事|我办成的事|已经?替你(?:办成|完成|生成)|(?:已|已经)?为你生成|生成了?文件|生成文件|已生成(?:文件|文档|页面)|助手(?:已|完成)|任务《[^》]*》已经完成|提醒《[^》]*》已经送达)/;

// 验收/测试/元事实/开发调试/评测探针（G3/G4）。
const META_TEST = /(?:GA\s*26|GA\s*\d+|验收|虚拟事实|虚构事实|开发者|后端如何调整|演示文稿|演示数据|抓取官网|不要沿用之前记录的结果|任务成功|mxgvl3pi|问一句|被检索的记忆|记忆注入|memory-inject|memory_inject|resident=\d|omitted=\d|retrieve=|只回复|一分钟后提醒|\d+\s*分钟后提醒|(?:做|跑|写|执行|通过|开始|进行|完成|搞)测试|测试(?:一下|员|数据|任务|环境|账号|内容|结果|文件|消息|用例|回归|功能|界面|通过|失败)|测试$|^测试|red[-\s]?proof|playwright|\bQA\b|\bmock\b|\bfixture\b|\bsmoke\b|\be2e\b|\bprobe\b|\bbootstrap\b|\bXVAL[A-Z0-9]+\b|\bGR\s*\d+\b)/i;

// 纯寒暄/应答/语气词（整句归一后匹配）。
const GREETING_SET = new Set([
  '你好', '您好', '嗨', '哈喽', '哈啰', 'hello', 'hi', 'hey', '早上好', '上午好', '中午好',
  '下午好', '晚上好', '晚安', '早安', '谢谢', '谢谢你', '感谢', '好的', '好', '嗯', '嗯嗯',
  '哦', '噢', '哈哈', '哈哈哈', '呵呵', '收到', '明白', 'ok', 'okay', '在吗', '在不在',
]);
const GREETING_RE = /^(?:你好|您好|嗨|哈喽|哈啰|hello|hi|hey|早上好|上午好|中午好|下午好|晚上好|晚安|早安|谢谢|谢谢你|感谢|好的|好|嗯|嗯嗯|哦|噢|哈+|呵+|收到|明白|ok|okay|在吗|在不在)+$/i;

// 提问/请求确认：问句不是「从日常里看见的发现」。
const QUESTION_END = /(?:[?？]|吗|嘛|么|呢|怎样|怎么样|如何|好不好|行不行|对不对|是不是|能不能|可不可以|有没有|到哪(?:一步|里|儿)?了?|在哪|去哪|是哪|多少|几号|几点|几天|几次)$/;
const QUESTION_INNER = /(?:什么|哪个|哪里|哪儿|哪位|哪些|哪一步|哪天|在哪|谁|怎么|为什么|为何|是否|多少|几号|几点|几天|几次|怎样|怎么样|如何|好不好|行不行|可不可以|能不能|有没有)/;

// 指令回声（「给我做一份…」「帮我把…拆成待办」）：是操作请求，不是用户主题。
const COMMAND_ECHO = /^(?:给我|帮我|替我|麻烦你|只回复|做一份|做一个|写一份|写一个|生成(?:一|个|一份)|整理成|整理一下|列出|告诉我|查一下|搜一下|看下|看看|给任务|把.+?(?:做成|拆成|整理|生成|改成|变成))/;

// 内部主题键/元主题（来自旧数据 theme/domain 字段，不是用户会说的话）。
const INTERNAL_TOPICS = new Set(['health', 'people', 'life', 'work', 'self', 'finance', 'study', 'family', 'social', 'other', 'unknown', 'general', 'default', 'misc', '未归类', '其他', 'other_topics']);

function asText(value) {
  return typeof value === 'string' ? value : '';
}

// 去掉首尾标点/空白，仅用于寒暄/长度判定。
function bare(text) {
  return asText(text).replace(/^[\s"'“”‘’「」《》()（）\[\]【】·,，、。.!！?？~～:：;；-]+|[\s"'“”‘’「」《》()（）\[\]【】·,，、。.!！?？~～:：;；-]+$/g, '').replace(/\s+/g, '').toLowerCase();
}

// 提取「…」里的主题（照见候选文案形态：你最近反复提到「X」/你对「X」的说法变过N次/好久没听你提「X」了）。
export function quotedTopicsOf(text) {
  const out = [];
  const re = /「([^「」]{1,120})」/g;
  let m;
  while ((m = re.exec(asText(text)))) out.push(m[1].trim());
  return out;
}

/**
 * 判定一段「主题/事实」文本是否属于低质噪声。
 * @returns {null | {code: string, reason: string}}
 */
export function classifyInsightNoise(rawText) {
  const text = asText(rawText).replace(/\s+/g, ' ').trim();
  if (!text) return { code: 'empty', reason: '空文本' };
  if (SYSTEM_OUTCOME.test(text)) return { code: 'system_outcome', reason: '系统结果/助手动作，不是用户事实' };
  if (META_TEST.test(text)) return { code: 'meta_test', reason: '测试/验收/元事实/探针噪声' };
  const b = bare(text);
  if (!b || /^[?？!！。.,，、~～…·\s]+$/.test(b)) return { code: 'too_short', reason: '无实际内容' };
  if (GREETING_SET.has(b) || GREETING_RE.test(b)) return { code: 'greeting', reason: '寒暄/应答' };
  if (INTERNAL_TOPICS.has(b)) return { code: 'internal_topic', reason: '内部主题键，不是用户表达' };
  if (b.length < 2) return { code: 'too_short', reason: '信息量过低' };
  if (QUESTION_END.test(b) || QUESTION_INNER.test(b)) return { code: 'question', reason: '问句/确认句，不是主题或行为洞察' };
  if (COMMAND_ECHO.test(b)) return { code: 'command_echo', reason: '指令回声，不是用户主题' };
  return null;
}

/**
 * 判断照见/重要发现文案是否低质。
 * - 普通事实/主题文本：直接判定；
 * - 候选文案：先判定整句，再判定「…」里的主题（旧候选可能是已落库的脏数据）。
 */
export function insightNoiseOf(rawText) {
  const direct = classifyInsightNoise(rawText);
  if (direct) return direct;
  for (const topic of quotedTopicsOf(rawText)) {
    const r = classifyInsightNoise(topic);
    if (r) return r;
  }
  return null;
}

export function isLowQualityInsightText(rawText) {
  return insightNoiseOf(rawText) !== null;
}

// 取一条任务的可读主题文本（与 insightL1/feedbackShadow 的主题来源同向：成果标题→名称→描述→事项）。
export function insightTextOfTask(task) {
  if (!task || typeof task !== 'object') return '';
  const r = task.result && typeof task.result === 'object' ? task.result : null;
  const parts = [];
  if (r) {
    if (typeof r.title === 'string') parts.push(r.title);
    if (Array.isArray(r.items)) for (const it of r.items) if (it && typeof it.what === 'string') parts.push(it.what);
  }
  if (typeof task.name === 'string') parts.push(task.name);
  if (typeof task.description === 'string') parts.push(task.description);
  return parts.filter((s) => s.trim()).join(' ');
}

// 取一条事实的可读文本（兼容 memory store 与旧形状）。
export function insightTextOfFact(fact) {
  if (!fact || typeof fact !== 'object') return '';
  return asText(fact.text) || asText(fact.fullContent) || asText(fact.plainContent) || asText(fact.theme) || asText(fact.domain) || '';
}

// A2 分型契约：已知系统结果/测试类 kind 直接排除（未来 A2 合并后生效；未分型的旧数据走文本规则）。
const NOISE_FACT_KINDS = new Set(['system_outcome', 'meta_test']);
export function isNoiseFactKind(kind) {
  return typeof kind === 'string' && NOISE_FACT_KINDS.has(kind);
}

/**
 * 事实是否低质（照见/重要发现输入）。
 * facts 可带 kind（A2 分型）或仅文本；type='taboo' 不参与发现；certainty denied/inferred 不引用。
 */
export function factNoiseOf(fact) {
  if (!fact || typeof fact !== 'object') return { code: 'invalid', reason: '无效事实' };
  if (isNoiseFactKind(fact.kind)) return { code: String(fact.kind), reason: '分型为系统结果/测试元事实' };
  const type = fact.type || 'fact';
  if (type === 'taboo') return { code: 'taboo', reason: '禁忌不是发现素材' };
  const text = insightTextOfFact(fact);
  const facts = [];
  if (typeof fact.text === 'string') facts.push(fact.text);
  else if (typeof fact.fullContent === 'string') facts.push(fact.fullContent);
  else if (typeof fact.plainContent === 'string') facts.push(fact.plainContent);
  if (typeof fact.theme === 'string' && fact.theme.trim()) facts.push(fact.theme);
  if (typeof fact.domain === 'string' && fact.domain.trim()) facts.push(fact.domain);
  for (const t of (facts.length ? facts : [text])) {
    const r = classifyInsightNoise(t);
    if (r) return r;
  }
  return null;
}

/**
 * 事件是否低质（照见发现引擎输入）。
 * - system 通道（记忆注入/被检索的记忆等系统日志）不是用户行为；
 * - 文本/主题/标签命中 question/greeting/meta/test/system_outcome 的直接排除。
 */
export function eventNoiseOf(event) {
  if (!event || typeof event !== 'object') return { code: 'invalid', reason: '无效事件' };
  if (event.channel === 'system') return { code: 'system_channel', reason: '系统通道事件（记忆注入/检索）不是用户行为' };
  const candidates = [];
  if (typeof event.text === 'string' && event.text.trim()) candidates.push(event.text);
  if (typeof event.topicKey === 'string' && event.topicKey.trim()) candidates.push(event.topicKey);
  const tags = event.tags && typeof event.tags === 'object' ? event.tags : null;
  const tagT1 = tags && tags.T1 && typeof tags.T1.value === 'string' ? tags.T1.value : '';
  if (tagT1.trim()) candidates.push(tagT1);
  if (typeof event.identity_key === 'string' && event.identity_key.trim()) {
    const head = event.identity_key.split('|')[0];
    if (head.trim()) candidates.push(head);
  }
  // meta 标签本身（如 persona/tag 名）也检查：只要任一可读文本是噪声就排除该事件。
  for (const t of candidates) {
    const r = classifyInsightNoise(t);
    if (r) return r;
  }
  if (!candidates.length) return { code: 'empty', reason: '事件无可读文本/主题' };
  return null;
}

/**
 * 对候选列表做读口过滤（兼容已落库的旧候选：文本里有「…」主题时也校验主题）。
 * 返回 {items, dropped}，不修改入参。
 */
export function filterInsightCandidates(items) {
  const out = [];
  const dropped = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== 'object') { dropped.push({ item, reason: 'invalid' }); continue; }
    const noise = insightNoiseOf(item.text);
    if (noise) { dropped.push({ item, ...noise }); continue; }
    out.push(item);
  }
  return { items: out, dropped };
}

// 对「事实回溯」的来源（tasks/memories）做输入预过滤，供 application/insights 包装层使用。
export function filterRetrospectiveInputs({ tasks = [], memories = [] } = {}) {
  const keptTasks = (Array.isArray(tasks) ? tasks : []).filter((t) => {
    if (!t || typeof t !== 'object') return false;
    const text = insightTextOfTask(t) || insightTextOfTask({ name: t.name });
    return classifyInsightNoise(text) === null;
  });
  const keptMemories = (Array.isArray(memories) ? memories : []).filter((m) => factNoiseOf(m) === null);
  return { tasks: keptTasks, memories: keptMemories };
}

export const INSIGHT_QUALITY = Object.freeze({
  version: INSIGHT_QUALITY_VERSION,
  classifyInsightNoise, insightNoiseOf, isLowQualityInsightText, quotedTopicsOf,
  factNoiseOf, eventNoiseOf, filterInsightCandidates, filterRetrospectiveInputs,
});
