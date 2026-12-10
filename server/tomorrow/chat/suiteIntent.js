// ② chat 路由判定：这一轮要不要切到「官方服务端联网工具」轮次。
//
// 背景（api-docs.deepseek.com/zh-cn/guides/web_tools）：
//   声明 deepseek_web_search → 模型自行搜索并附引用；声明 deepseek_read_url → 阅读用户消息里的链接；
//   两个服务端工具不能与普通 function tools 混用，tool_choice 也不能指定它们。
// 因此本判定只回答一个是非题：本轮是否**确实**需要联网/读链接——是则本轮不传普通 tools、单独走服务端工具轮次；
// 否则一切照旧（普通 tools / 规则路由 / 后台任务派发都不受影响）。
//
// 判定只依赖用户这句话，纯函数、无 IO：宁可漏判（照旧由普通聊天/后台任务处理），也不误判——
// 「我的任务/记忆/日程」这类内部问题即使带「帮我查」也不切联网（内部数据在任务页/记忆页，不在网上）。
export const SUITE_SEARCH_TOOL = 'deepseek_web_search';
export const SUITE_READ_TOOL = 'deepseek_read_url';

// 开关：默认开；TOMORROW_SUITE_WEB_TOOLS=0 一键关掉，回到旧行为。
export function suiteToolsEnabled(env = process.env) {
  return env.TOMORROW_SUITE_WEB_TOOLS !== '0';
}

// 明确的上网动作（含口语「帮我查 / 查一下 / 搜一下 / 搜索 / 上网查」）。
const SEARCH_PHRASES = Object.freeze([
  '帮我查', '帮忙查', '替我查', '给我查', '帮我搜', '帮忙搜', '帮我搜索', '帮忙搜索',
  '帮我找一下', '帮我看看这个网页', '帮我看看这个链接',
  '查一下', '查一查', '查查', '查下', '搜一下', '搜一搜', '搜搜', '搜下', '搜索', '检索',
  '上网查', '网上查', '联网查', '上网搜', '网上搜', '联网搜', '在线查', '在线搜',
  'google一下', '百度一下', '谷歌一下',
]);

// 外部/时效信息名词：这些词出现在问题里才值得上网（不是「查我的任务」）。
const EXTERNAL_NOUN_RE = /新闻|资讯|时报|头条|热点|热搜|时事|要闻|价格|股价|行情|汇率|金价|油价|房价|票价|天气|气温|降雨|台风|比分|赛况|赛程|航班|机票|酒店|门票|政策|法规|发布会|评测|测评|榜单|排行|排名|融资|财报|年报|季报|招股|官网|网站|网页|链接|网址|网上|互联网|实时|最新|近期/;
// 「最新新闻 / 今天有什么新闻 / 最新价格」这类天然是查询请求（避免“我今天看到一条新闻”误判）。
const SENSITIVE_QUERY_RE = /(?:最新|实时|当前|现在|今天|今日|最近|近期)(?:的|有|有什么|有啥|发生)?\s*(?:新闻|资讯|消息|价格|股价|行情|汇率|金价|油价|房价|票价|天气|气温|热点|热搜|政策|法规|比分|赛况|航班|发生了什么|怎么样)/;
// 问句/请求标记：外部名词 + 这些标记才算“要联网找答案”。
const ASK_RE = /[?？]|吗|呢|多少|怎么样|如何|哪个|哪些|有没有|有什么|发生什么|告诉我|想知道|了解一下|看看|看一下|讲(?:了)?什么|说什么|写什么|是什么|求推荐|推荐一下/;
// 内部数据域：任务/日程/记忆等——没有外部名词/链接时绝不因为「帮我查」就联网。
const INTERNAL_RE = /(?:我的|我们的|咱们|本人|这个|该|这些|那些)?\s*(?:任务|日程|待办|记忆|提醒|清单|安排|会议|笔记|周报|日报|月报|聊天记录|对话|文件|附件|记忆页|任务页|日程页)/;
// 已有确定性本地工具的主题（天气走 weather_get，不占官方联网轮次）：显式「查天气」仍由原工具链处理。
const LOCAL_TOOL_RE = /天气|气温|降雨|台风|温度/;

const URL_RE = /\bhttps?:\/\/[^\s<>"'）】\]，。；、]+/gi;
const WWW_RE = /\bwww\.[0-9a-z-]+(?:\.[0-9a-z-]+)+(?:[/?#][^\s<>"'）】\]，。；、]*)?/gi;

// 提取消息里的链接（只认 http/https；去重、最多 10 个——文档口径：只看最后一条用户消息的前 10 个不同 URL）。
export function extractUrls(text) {
  const raw = String(text || '');
  const found = [];
  for (const match of raw.matchAll(URL_RE)) {
    let url = match[0].replace(/[.,;:!?]+$/u, '');
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      url = parsed.toString();
    } catch { continue; }
    if (!found.includes(url)) found.push(url);
    if (found.length >= 10) return found;
  }
  for (const match of raw.matchAll(WWW_RE)) {
    let url = 'https://' + match[0].replace(/[.,;:!?]+$/u, '');
    try { url = new URL(url).toString(); } catch { continue; }
    if (!found.includes(url)) found.push(url);
    if (found.length >= 10) return found;
  }
  return found;
}

/**
 * 本轮联网判定。返回 null = 照旧；否则 { tools, urls, reason, model, text }。
 *   reason='url'    → 只给 deepseek_read_url（有链接时优先读链接；即使开思考也不会被深度搜索顶替）
 *   reason='search' → 给 deepseek_web_search + deepseek_read_url（搜索并附引用，消息里万一还有链接也能读）
 */
export function suiteIntentFor(text, { enabled = suiteToolsEnabled(), model = 'deepseek-flash' } = {}) {
  if (!enabled) return null;
  const raw = String(text || '').trim();
  if (!raw || raw.length > 2000) return null;
  const lowered = raw.toLowerCase();
  const urls = extractUrls(raw);
  const explicitSearch = SEARCH_PHRASES.some((phrase) => lowered.includes(phrase.toLowerCase()));
  const external = EXTERNAL_NOUN_RE.test(raw);
  const internal = INTERNAL_RE.test(raw);
  const localTool = LOCAL_TOOL_RE.test(raw);
  const asked = ASK_RE.test(raw);
  const sensitiveQuery = SENSITIVE_QUERY_RE.test(raw);

  let tools = null;
  let reason = '';
  if (urls.length) {
    // 用户给了链接：阅读链接是主诉求；明确说「查/搜」时再叠加搜索。
    tools = explicitSearch ? [SUITE_SEARCH_TOOL, SUITE_READ_TOOL] : [SUITE_READ_TOOL];
    reason = 'url';
  } else if (explicitSearch && !localTool && (!internal || external)) {
    tools = [SUITE_SEARCH_TOOL, SUITE_READ_TOOL];
    reason = 'search';
  } else if (!internal && !localTool && (sensitiveQuery || (external && asked))) {
    tools = [SUITE_SEARCH_TOOL, SUITE_READ_TOOL];
    reason = 'search';
  }
  if (!tools) return null;
  return { tools, urls, reason, model, text: raw.slice(0, 2000) };
}

// 「强联网」标记：命中这些时效/事实词时，即使本轮也具备后台派活能力，也优先用官方联网（更快、带引用）。
// 规划/研究型请求（去哪、攻略、路线、推荐……）不在此列，继续走后台任务，避免抢走后台执行器的活。
const STRONG_WEB_RE = /新闻|资讯|时报|头条|热点|热搜|时事|要闻|最新|实时|当前|今天|今日|最近|近期|价格|股价|行情|汇率|金价|油价|房价|票价|天气|气温|比分|赛况|赛程|航班|机票|政策|法规|发布会|发布|更新|版本|评测|测评|财报|年报|季报|融资|上市|招股|官网|网页|链接|网址/;
export function isStrongWebQuery(text) {
  return STRONG_WEB_RE.test(String(text || ''));
}

// 给模型的简短引导（只进本轮 system 尾部，不落库、不改前端显示）：引用由服务端随回答返回，不要自己编链接。
export function suiteGuidanceText(plan) {
  if (!plan) return '';
  const target = plan.reason === 'url' ? '阅读他消息里的链接并结合网页内容回答' : '按需联网搜索并基于搜索结果回答';
  return '【联网】本轮已开启官方联网工具（' + plan.tools.join(' + ') + '）：' + target + '。' +
    '不要凭记忆编造实时信息；引用来源由系统随回答附带，不要在正文里手写「来源：…」或编链接。' +
    '搜索结果为空或抓取失败就照实说没查到，不要编。';
}
