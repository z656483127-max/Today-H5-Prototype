// 信息源适配器：天气（open-meteo）、资讯（RSS）、本地日程（demo）
import { CAP, gate } from '../server/ports/capability.js';
// R9.8（2026-12-16，用户明确：所有账号当地都在天津）：聊天默认天气城市统一为天津。
export const CITY = { name: '天津', lat: 39.08, lon: 117.20 };

export async function getWeather() {
  const observation = gate(CAP.REAL_OBSERVATION);
  if (!observation.ok) {
    // "code" here is the numeric weather condition used by existing consumers.
    return { city: CITY.name, ok: false, error: observation.reason, gateCode: observation.code,
      temp: null, humidity: null, wind: null, code: null, today: null, tomorrow: null };
  }
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${CITY.lat}&longitude=${CITY.lon}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max&timezone=Asia%2FShanghai&forecast_days=2`;
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`http ${r.status}`);
    const j = await r.json();
    const cur = j.current || {};
    const d = j.daily || {};
    return {
      city: CITY.name,
      temp: cur.temperature_2m,
      humidity: cur.relative_humidity_2m,
      wind: cur.wind_speed_10m,
      code: cur.weather_code,
      today: { max: d.temperature_2m_max?.[0], min: d.temperature_2m_min?.[0], rain: d.precipitation_probability_max?.[0] },
      tomorrow: { max: d.temperature_2m_max?.[1], min: d.temperature_2m_min?.[1], rain: d.precipitation_probability_max?.[1] },
      ok: true,
    };
  } catch (e) {
    // H10 安全加固：失败必须显式失败，不得返回硬编码"可信"温度被上层当成真实天气呈现。
    return { city: CITY.name, ok: false, error: e.message, temp: null, humidity: null, wind: null, code: null, today: null, tomorrow: null };
  }
}

const WEATHER_CODE = { 0: '晴', 1: '多云', 2: '多云', 3: '阴', 45: '雾', 48: '雾', 51: '小雨', 53: '小雨', 55: '中雨', 61: '小雨', 63: '中雨', 65: '大雨', 71: '小雪', 73: '中雪', 80: '阵雨', 81: '阵雨', 82: '强阵雨', 95: '雷阵雨' };

function isFiniteNum(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

// 可用天气：ok 且温度/今日/明日关键数值齐全；否则视为获取失败（上层不得渲染为真实天气）。
export function isWeatherUsable(w) {
  return !!w
    && w.ok === true
    && isFiniteNum(w.temp)
    && !!w.today && isFiniteNum(w.today.min) && isFiniteNum(w.today.max) && isFiniteNum(w.today.rain)
    && !!w.tomorrow && isFiniteNum(w.tomorrow.min) && isFiniteNum(w.tomorrow.max);
}

export function weatherText(w) {
  if (!isWeatherUsable(w)) return '天气获取失败';
  const t = WEATHER_CODE[w.code] || '多云';
  const rain = isFiniteNum(w.tomorrow.rain) ? `，明日降水概率 ${w.tomorrow.rain}%` : '';
  return `${w.city} ${t} ${w.temp}°C（今日 ${w.today.min}~${w.today.max}°C，降水概率 ${w.today.rain}%；明日 ${w.tomorrow.min}~${w.tomorrow.max}°C${rain}）`;
}

export async function getNews() {
  const observation = gate(CAP.REAL_OBSERVATION);
  if (!observation.ok) return { ...observation, source: null, items: [] };
  const feeds = ['https://sspai.com/feed', 'https://www.36kr.com/feed', 'https://rsshub.app/zhihu/hotlist'];
  for (const url of feeds) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { 'user-agent': 'Mozilla/5.0 TomorrowPrototype' } });
      if (!r.ok) continue;
      const xml = await r.text();
      const items = [...xml.matchAll(/<item>[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>[\s\S]*?<\/item>/g)]
        .map((m) => m[1].replace(/<[^>]+>/g, '').trim())
        .filter(Boolean)
        .slice(0, 6);
      if (items.length >= 3) return { ok: true, source: url, items };
    } catch {
      /* next */
    }
  }
  return { ok: false, code: 'news.unavailable', source: null, items: [] };
}

export function isNewsUsable(news) {
  return news?.ok === true && Boolean(news.source) && news.source !== 'fallback'
    && Array.isArray(news.items) && news.items.length > 0;
}

export function getAgenda() {
  // demo 日程（真实版本接日历 OAuth）
  const h = new Date().getHours();
  return [
    { time: '10:00', text: '项目周会（线上）' },
    { time: '14:30', text: '和设计对齐 H5 原型' },
    { time: '20:00', text: h >= 20 ? '晚间复盘（已到点）' : '晚间复盘' },
  ];
}

export async function collectContext() {
  const [weather, news] = await Promise.all([getWeather(), getNews()]);
  return {
    weather,
    news,
    agenda: getAgenda(),
    weatherText: weatherText(weather),
  };
}

// ============================================================================
// R8「材料研究前置」（2026-12-15）· 真实多源联网研究 → 来源归一/排序 → 材料提示块 / 参考来源清单
// ----------------------------------------------------------------------------
// 为什么：旧 news_search（getNews）固定抓 sspai/36kr/知乎 RSS、取第一个 feed 的前 6 个标题，
//   忽略 topic、无摘要/正文/链接 → 「今日 AI 动态」只剩泛科技标题。这里给「产出材料/报告/简报/可视化」的
//   时效/研究型请求一条可复用的真实研究通道：
//   ① 多 query（AI 主题：今日动态 / 行业要闻 / 垂直媒体；不足再补一轮换源）；
//   ② 搜索用 DeepSeek 官方 web_search（capabilities/search-paid.deepseekSearch，后台任务同一路，按次计费）；
//   ③ 读正文用官方 Fetch 优先 + 直连兜底（capabilities/web-fetch.fetchPage），取摘要/正文节选；
//   ④ 来源按「AI 直接相关 > AI 垂直/官方源 > 综合科技 > 其它」排序（泛科技 RSS 不再当 AI 新闻）；
//   ⑤ 不足/失败如实标 gaps；没有任何来源就 ok:false + 空 sources（绝不编造）。
// 纯函数（计划/归一/排序/提示块/参考来源）与编排（runWebResearch）同放此文件：
//   lib/sources.js 是 L1 能力层；search-paid / web-fetch 同为 L1，不新增跨层边；
//   编排函数可注入 searchImpl/fetchImpl（测试不碰网络）。
// ============================================================================
export const MATERIAL_RESEARCH_FLAG = 'TOMORROW_MATERIAL_RESEARCH';
export const RESEARCH_LIMITS = Object.freeze({
  MAX_QUERIES: 3, SUPPLEMENT_QUERIES: 2, PER_QUERY: 8, MAX_SOURCES: 8, MAX_FETCH: 5,
  MIN_PRIMARY: 3, MIN_PRIMARY_NON_AI: 2, MIN_BODY_CHARS: 40,
  MAX_BODY_CHARS: 700, MAX_SNIPPET_CHARS: 300, MAX_PROMPT_CHARS: 4800,
  SEARCH_TIMEOUT_MS: 26000, FETCH_TIMEOUT_MS: 16000, TOTAL_BUDGET_MS: 50000,
});

// 开关键：默认开；TOMORROW_MATERIAL_RESEARCH=0 一键回到旧路径（不研究、不注入研究块）。
export function materialResearchEnabled(env = process.env) {
  return !env || env[MATERIAL_RESEARCH_FLAG] !== '0';
}

// —— AI 垂直源 / 官方源 / 综合科技源（按域名，子域命中）——
export const AI_VERTICAL_HOSTS = Object.freeze([
  'jiqizhixin.com', 'qbitai.com', 'zhidx.com', 'leiphone.com', 'aiera.com.cn', 'aifront.cn',
  'suanli.cn', '51cto.com', 'infoq.cn', 'infoq.com', 'jiqizhixin.cn', 'aihub.cn',
]);
export const AI_OFFICIAL_HOSTS = Object.freeze([
  'openai.com', 'anthropic.com', 'blog.google', 'deepmind.google', 'deepseek.com', 'huggingface.co',
  'nvidia.com', 'blogs.nvidia.com', 'ai.meta.com', 'about.fb.com', 'x.ai', 'mistral.ai', 'cohere.com',
  'stability.ai', 'runwayml.com', 'github.blog', 'blog.microsoft.com', 'microsoft.com', 'aws.amazon.com',
  'cloud.google.com', 'azure.microsoft.com', 'research.google', 'meta.com', 'llama.com', 'qwen.ai',
]);
export const TECH_MEDIA_HOSTS = Object.freeze([
  '36kr.com', 'huxiu.com', 'tmtpost.com', 'pingwest.com', 'ifanr.com', 'sspai.com', 'ithome.com',
  'cnbeta.com', 'cls.cn', 'stcn.com', 'yicai.com', 'jiemian.com', 'thepaper.cn', 'sina.com.cn',
  'sina.cn', '163.com', 'qq.com', 'sohu.com', 'toutiao.com', 'weixin.qq.com', 'mp.weixin.qq.com',
  'techcrunch.com', 'theverge.com', 'arstechnica.com', 'wired.com', 'venturebeat.com', 'reuters.com',
  'bloomberg.com', 'ft.com', 'nytimes.com', 'cnbc.com', 'zdnet.com', 'engadget.com',
]);
const SITE_NAMES = Object.freeze({
  'jiqizhixin.com': '机器之心', 'qbitai.com': '量子位', 'zhidx.com': '智东西', 'leiphone.com': '雷峰网',
  'infoq.cn': 'InfoQ', 'infoq.com': 'InfoQ', 'aiera.com.cn': 'AI前线', 'suanli.cn': '算力网',
  '36kr.com': '36氪', 'huxiu.com': '虎嗅', 'tmtpost.com': '钛媒体', 'pingwest.com': '品玩',
  'ifanr.com': '爱范儿', 'sspai.com': '少数派', 'ithome.com': 'IT之家', 'cnbeta.com': 'cnBeta',
  'cls.cn': '财联社', 'stcn.com': '证券时报', 'yicai.com': '第一财经', 'jiemian.com': '界面新闻',
  'thepaper.cn': '澎湃新闻', 'sina.com.cn': '新浪科技', 'sina.cn': '新浪', '163.com': '网易',
  'qq.com': '腾讯', 'sohu.com': '搜狐', 'toutiao.com': '今日头条', 'weixin.qq.com': '微信公众号',
  'mp.weixin.qq.com': '微信公众号', 'openai.com': 'OpenAI', 'anthropic.com': 'Anthropic',
  'blog.google': 'Google', 'deepmind.google': 'Google DeepMind', 'deepseek.com': 'DeepSeek',
  'huggingface.co': 'Hugging Face', 'nvidia.com': 'NVIDIA', 'blogs.nvidia.com': 'NVIDIA',
  'ai.meta.com': 'Meta AI', 'x.ai': 'xAI', 'mistral.ai': 'Mistral AI', 'cohere.com': 'Cohere',
  'techcrunch.com': 'TechCrunch', 'theverge.com': 'The Verge', 'arstechnica.com': 'Ars Technica',
  'wired.com': 'WIRED', 'venturebeat.com': 'VentureBeat', 'reuters.com': 'Reuters',
  'bloomberg.com': 'Bloomberg', 'ft.com': 'Financial Times', 'nytimes.com': 'The New York Times',
  'github.blog': 'GitHub Blog', 'microsoft.com': 'Microsoft', 'cloud.google.com': 'Google Cloud',
});

const AI_KEYWORD_RE = /(?:\bAI\b|A\.I\.|人工智能|大模型|LLM|GPT|OpenAI|Anthropic|Claude|Gemini|DeepSeek|深度求索|通义|千问|文心|豆包|Kimi|月之暗面|智谱|MiniMax|混元|讯飞星火|阶跃|百川|零一万物|智能体|Agent|多模态|生成式|机器学习|深度学习|神经网络|算力|GPU|英伟达|NVIDIA|具身智能|人形机器人|自动驾驶|大语言模型|AGI|AIGC|Sora|Llama|Qwen|ChatGPT|Copilot|Perplexity|Midjourney|AI编程|AI搜索|AI眼镜|AI手机|AI应用)/i;
const RESEARCH_RECENCY_RE = /(?:今日|今天|每日|每天|本周|这周|最近|近期|当前|最新|当日|昨天|本月|这一周|这几天)/;
const RESEARCH_EXPLICIT_RE = /(?:调研报告|行业调研|市场调研|调研一下|研究一下|深度研究|检索|搜集|联网|上网查|帮我查|帮我搜|查一下|搜一下|搜一搜|搜索一下|调研)/;
const RESEARCH_NOUN_RE = /(?:动态|新闻|资讯|要闻|热点|简报|快讯|早报|晚报|盘点|趋势|行情|大事|消息|报道|发布会|榜单|头条)/;
const RESEARCH_TOPIC_RE = /(?:AI|A\.I\.|人工智能|大模型|LLM|GPT|OpenAI|Anthropic|Claude|Gemini|DeepSeek|智能体|Agent|多模态|算力|芯片|具身智能|机器人|科技|互联网|行业|市场|创投|融资|新能源|汽车|手机|消费电子|游戏|生物医药|金融|加密货币|Web3)/i;
const RESEARCH_COMBO_RE = /(?:AI|人工智能|大模型|科技|互联网|行业|市场).{0,10}(?:动态|新闻|资讯|要闻|热点|趋势|简报|盘点|进展|动向|调研|报告|头条)/i;
const MATERIAL_VERB_RE = /(?:生成|做|写|出|整|弄|准备|来|导|转成|做成|整理成|写成|拟|起草|梳理|汇总|盘点|列|列出|调研|研究)/u;
const MATERIAL_NOUN_RE = /(?:提案|周报|月报|总结|汇报|报告|清单|安排|时间线|可视化|页面|看板|仪表盘|PPT|ppt|幻灯片|演示|表格|Excel|excel|文档|材料|纪要|简报|白皮书|企划|调研)/u;

const clipResearchText = (v, max) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) : s;
};

/** 业务日按 Asia/Shanghai（与 workPipeline/reply 的星期口径一致；PST 机器同样得到 2026-12-15）。 */
export function researchShanghaiDate(nowMs = Date.now()) {
  const at = new Date((Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()) + 8 * 3600e3);
  const y = at.getUTCFullYear();
  const m = at.getUTCMonth() + 1;
  const d = at.getUTCDate();
  const pad = (n) => String(n).padStart(2, '0');
  return { y, m, d, iso: y + '-' + pad(m) + '-' + pad(d), label: y + '年' + m + '月' + d + '日' };
}

function researchTopicOf(raw) {
  const s = String(raw || '');
  if (/(?:AI|A\.I\.|人工智能|大模型|LLM|GPT|OpenAI|Anthropic|Claude|Gemini|DeepSeek|智能体|多模态|算力|具身智能)/i.test(s)) {
    return { kind: 'ai', label: 'AI', keyword: 'AI' };
  }
  const cleaned = s
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/(?:请|麻烦|帮我|帮忙|替我|给我|我想|我要|想要|需要|做一份|做一个|做|写一份|写一个|写|生成|整理|出|弄|来|准备|起草|梳理|汇总|盘点|列|列出|调研|研究|一份|一个|关于|有关|的|今日|今天|每日|本周|这周|最近|近期|当前|最新|动态|新闻|资讯|要闻|热点|简报|快讯|报告|材料|文档|可视化|页面|PPT|ppt|PDF|pdf|趋势|盘点|一下|吧|呀|吗|看看)/g, ' ')
    .replace(/[^\u4e00-\u9fa5A-Za-z0-9]+/g, ' ')
    .trim();
  const token = cleaned.split(/\s+/).filter((x) => x.length >= 2).sort((a, b) => b.length - a.length)[0] || '';
  if (token) return { kind: 'other', label: token.slice(0, 16), keyword: token.slice(0, 16) };
  return { kind: 'general', label: '热点', keyword: '' };
}

function buildResearchQueries(topic, date) {
  const mmdd = date.m + '月' + date.d + '日';
  if (topic.kind === 'ai') {
    return [
      date.label + ' AI 最新动态 大模型 发布 新闻',
      '今日 AI 要闻 ' + mmdd + ' 人工智能 行业 融资 产品',
      'AI 动态 机器之心 量子位 新智元 ' + mmdd,
    ];
  }
  if (topic.kind === 'other') {
    return [
      date.label + ' ' + topic.keyword + ' 最新动态 新闻',
      topic.keyword + ' 行业 最新消息 ' + date.label + ' 趋势',
      '今日 ' + topic.keyword + ' 要闻 ' + mmdd + ' 报道',
    ];
  }
  return [
    date.label + ' 今日 热点新闻 要闻',
    '今日 重大新闻 盘点 ' + date.label,
    '最新 新闻 资讯 ' + mmdd + ' 发布',
  ];
}

function buildResearchFollowupQueries(topic, date) {
  const mmdd = date.m + '月' + date.d + '日';
  const iso = date.iso;
  if (topic.kind === 'ai') {
    return [
      'AI 大模型 今天 发布 更新 融资 消息 ' + mmdd,
      '人工智能 最新 消息 ' + iso + ' OpenAI 谷歌 深度求索 发布',
    ];
  }
  if (topic.kind === 'other') {
    return [
      topic.keyword + ' 最新 进展 消息 ' + mmdd,
      topic.keyword + ' 新闻 报道 ' + iso,
    ];
  }
  return [
    '今日 新闻 头条 ' + mmdd + ' 最新',
    '今日 要闻 汇总 ' + iso,
  ];
}

/**
 * 「材料 + 时效/研究型信号」→ 研究计划（纯函数，零 IO）；否则 null。
 * 只对需要外部时效信息的材料请求生效：普通周报/提案/更新（如「把带豆包去洗澡的周报更新一下，加上最新进展」）
 * 不命中——「最新进展」不是外部新闻信号，避免把个人材料改版误送去联网研究。
 * 返回 { topicKind, topic, topicLabel, queries, followupQueries, date, dateLabel, formatHint, nowMs }。
 */
export function materialResearchPlanFor(text, { nowMs = Date.now(), formatHint = null } = {}) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw || raw.length > 2000) return null;
  if (!(MATERIAL_VERB_RE.test(raw) && MATERIAL_NOUN_RE.test(raw))) return null;
  // 2026-12-15（R8.11）：用户实测「做一个可视化ai材料」（不带今日/动态/新闻等词）没触发研究 → 走旧 news_search、sources=0、旧页脚。
  // 只要同时有「AI/行业主题词」+「可视化/看板/信息图/图表/图文/页面/简报/报告/盘点/速览」这类交付词，也算研究型材料（普通周报/计划/提案不受影响）。
  const RESEARCH_DELIVERABLE_RE = /(?:可视化|看板|信息图|图表|图文|页面|简报|报告|盘点|速览)/;
  const researchWanted = RESEARCH_COMBO_RE.test(raw)
    || (RESEARCH_NOUN_RE.test(raw) && (RESEARCH_RECENCY_RE.test(raw) || RESEARCH_TOPIC_RE.test(raw)))
    || RESEARCH_EXPLICIT_RE.test(raw)
    || (RESEARCH_TOPIC_RE.test(raw) && RESEARCH_DELIVERABLE_RE.test(raw));
  if (!researchWanted) return null;
  const date = researchShanghaiDate(nowMs);
  const topic = researchTopicOf(raw);
  return {
    material: true,
    topicKind: topic.kind,
    topic: topic.keyword || topic.label,
    topicLabel: topic.label,
    queries: buildResearchQueries(topic, date),
    followupQueries: buildResearchFollowupQueries(topic, date),
    date: date.iso,
    dateLabel: date.label,
    formatHint: formatHint || null,
    nowMs: Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now(),
  };
}

const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'spm', 'from', 'source', 'ref', 'ref_src', 'share_token', 'scene', 'click_id',
  'fbclid', 'gclid', 'mc_cid', 'mc_eid', 'chksm', 'vd_source', 'share_source', 'share_medium',
]);
/** 规范化来源 URL（去 tracking/fragment、host 小写、尾斜杠归一；保留 www 原样）；非法/非 http(s) → ''。 */
export function normalizeResearchUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 2048) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (u.username || u.password) return '';
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(k.toLowerCase()) || k.toLowerCase().startsWith('utm_')) u.searchParams.delete(k);
    }
    u.hostname = u.hostname.toLowerCase();
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
    return u.toString();
  } catch { return ''; }
}

// 去重键（www 归一，保留路径/查询）：www.jiqizhixin.com 与 jiqizhixin.com 视为同一来源。
function researchDedupeKey(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    return host + u.pathname.replace(/\/+$/, '') + u.search;
  } catch { return String(url || ''); }
}

function hostOfUrl(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}
function hostIn(host, list) { return !!host && list.some((d) => host === d || host.endsWith('.' + d)); }
function siteNameOf(host) {
  if (!host) return '';
  if (SITE_NAMES[host]) return SITE_NAMES[host];
  for (const [d, name] of Object.entries(SITE_NAMES)) if (host === d || host.endsWith('.' + d)) return name;
  return host;
}
function isRecentHint(publishedRaw) {
  const s = String(publishedRaw || '');
  if (!s) return false;
  if (/(?:刚刚|分钟前|小时前|今天|今日|现在|today|just now|minute|hour)/i.test(s)) return true;
  if (/(?:昨天|1\s*day|yesterday)/i.test(s)) return true;
  return false;
}
function dateHintMatches(publishedRaw, date) {
  const s = String(publishedRaw || '');
  if (!s || !date) return false;
  const mm = String(date.m).padStart(2, '0');
  const dd = String(date.d).padStart(2, '0');
  return s.includes(date.iso) || s.includes(date.m + '月' + date.d + '日') || s.includes(mm + '-' + dd) || s.includes(mm + '/' + dd);
}

/** AI 相关性：标题/摘要出现 AI 词，或来源是 AI 垂直/官方源（这类站点整站都是 AI 内容）。 */
export function isAiRelevantSource(src) {
  const title = String((src && (src.title || src.label)) || '');
  const text = title + ' ' + String((src && (src.snippet || src.summary || src.excerpt || '')) || '');
  const host = String((src && (src.host || hostOfUrl(src.url))) || '');
  if (AI_KEYWORD_RE.test(text)) return true;
  if (hostIn(host, AI_VERTICAL_HOSTS) || hostIn(host, AI_OFFICIAL_HOSTS)) return true;
  return false;
}

function topicHitOf(text, keyword) {
  const t = String(text || '').toLowerCase();
  const k = String(keyword || '').toLowerCase().trim();
  if (!k) return false;
  if (t.includes(k)) return true;
  if (k.length >= 4 && /[\u4e00-\u9fa5]/.test(k)) {
    for (let i = 0; i + 1 < k.length; i += 1) {
      const g = k.slice(i, i + 2);
      if (/^[\u4e00-\u9fa5]{2}$/.test(g) && t.includes(g)) return true;
    }
  }
  return false;
}

function scoreResearchSource(src, { topicKind, topic, date }) {
  const isAi = topicKind === 'ai';
  const host = src.host || '';
  const vertical = src.vertical || (hostIn(host, AI_VERTICAL_HOSTS) ? 'ai' : hostIn(host, AI_OFFICIAL_HOSTS) ? 'official' : hostIn(host, TECH_MEDIA_HOSTS) ? 'tech' : 'general');
  let score = 0;
  const text = String(src.title || '') + ' ' + String(src.snippet || '');
  if (isAi) {
    if (src.aiRelevant) score += 10;
    if (vertical === 'ai') score += 6;
    else if (vertical === 'official') score += 5;
    else if (vertical === 'tech') score += 2;
  } else {
    if (topicKind === 'other' && topic && topicHitOf(text, topic)) score += 8;
    if (vertical === 'ai' || vertical === 'official') score += 3;
    else if (vertical === 'tech') score += 2;
  }
  if (isRecentHint(src.publishedRaw) || dateHintMatches(src.publishedRaw, date)) score += 3;
  if (String(src.snippet || '').length >= 60) score += 1;
  return score;
}

/**
 * 合并多 query 的搜索结果：URL 归一 + 去重（保留信息更全的一份）+ AI 相关/垂直源加权排序。
 * 返回新数组（不改入参）。排序：primary 优先 → score 降序 → 发现顺序。
 */
export function mergeResearchSources(rawSources, { topicKind = 'ai', topic = '', date = null } = {}) {
  const byUrl = new Map();
  let order = 0;
  for (const raw of Array.isArray(rawSources) ? rawSources : []) {
    if (!raw || typeof raw !== 'object') continue;
    const url = normalizeResearchUrl(raw.url);
    if (!url) continue;
    const dedupeKey = researchDedupeKey(url);
    const host = hostOfUrl(url);
    const snippet = clipResearchText(raw.snippet || raw.summary || '', RESEARCH_LIMITS.MAX_SNIPPET_CHARS);
    const title = clipResearchText(raw.title || '', 160) || siteNameOf(host) || host;
    const publishedRaw = clipResearchText(raw.publishedRaw || raw.publishedAt || raw.pageAge || '', 40);
    const item = {
      url, host, title, publishedRaw,
      site: siteNameOf(host),
      snippet,
      body: '',
      bodyStatus: 'snippet_only',
      query: clipResearchText(raw.query || '', 120),
      queries: raw.query ? [raw.query] : [],
      provider: clipResearchText(raw.provider || '', 24),
      fetched: false,
      order: order++,
    };
    if (byUrl.has(dedupeKey)) {
      const prev = byUrl.get(dedupeKey);
      if (snippet.length > prev.snippet.length) prev.snippet = snippet;
      if (title.length > prev.title.length) prev.title = title;
      if (publishedRaw && !prev.publishedRaw) prev.publishedRaw = publishedRaw;
      if (item.query && !prev.queries.includes(item.query)) prev.queries.push(item.query);
      continue;
    }
    byUrl.set(dedupeKey, item);
  }
  const out = [...byUrl.values()].map((s) => {
    const isAi = topicKind === 'ai';
    const aiRelevant = isAi ? isAiRelevantSource(s) : null;
    const primary = isAi ? aiRelevant : (topicKind === 'other' ? topicHitOf(s.title + ' ' + s.snippet, topic) : true);
    const vertical = hostIn(s.host, AI_VERTICAL_HOSTS) ? 'ai' : hostIn(s.host, AI_OFFICIAL_HOSTS) ? 'official' : hostIn(s.host, TECH_MEDIA_HOSTS) ? 'tech' : 'general';
    const scored = { ...s, aiRelevant, primary: !!primary, topicRelevant: !!primary, vertical };
    scored.score = scoreResearchSource(scored, { topicKind, topic, date });
    return scored;
  });
  out.sort((a, b) => (Number(b.primary) - Number(a.primary)) || (b.score - a.score) || (a.order - b.order));
  return out;
}

function buildResearchGaps({ topicKind, topicLabel, dateLabel, finalList, primaryCount, otherCount, readCount, primaryReadCount, failures, totalAttempts }) {
  const gaps = [];
  const minPrimary = topicKind === 'ai' ? RESEARCH_LIMITS.MIN_PRIMARY : RESEARCH_LIMITS.MIN_PRIMARY_NON_AI;
  if (!finalList.length) {
    const reason = failures.length
      ? ('联网搜索/读正文失败：' + failures.slice(0, 2).map((f) => String(f.message || f.query || 'failed').slice(0, 60)).join('；'))
      : (totalAttempts ? '搜索结果为空' : '未执行检索');
    gaps.push('本轮联网研究未取得可用公开来源（' + reason + '）；材料只依据用户原话与已知信息，不编造具体新闻/数据/链接。');
    return gaps;
  }
  if (primaryCount < minPrimary) {
    gaps.push('今日公开信息有限：仅 ' + primaryCount + ' 条确定 ' + topicLabel + ' 消息' + (otherCount ? ' + ' + otherCount + ' 条相关科技动态' : '') + '（检索日 ' + dateLabel + '）。');
  }
  if (primaryReadCount < 1) {
    gaps.push('来源只取得搜索摘要，未读到正文（已读正文 ' + readCount + ' 条）；材料以摘要为限，不补写未核实细节。');
  }
  return gaps;
}

/**
 * 真实多源联网研究编排（async；IO 全部可注入，测试不碰网络）。
 * 返回 { ok, code, topicKind, topic, topicLabel, date, dateLabel, formatHint, queries, rounds,
 *        sources[], primaryCount, otherCount, readCount, primaryReadCount, limited, gaps[], failures[], trace[], ms }
 * - 每轮多 query 并发；来源合并去重排序；只对 primary 头部读正文（官方 Fetch 优先），失败保留摘要（snippet_only）。
 * - 第一轮不足（primary < 3 或没读到正文）且预算允许 → 补搜换源一轮；仍不足 → limited=true + gaps（不编造）。
 */
export async function runWebResearch({
  plan, actor = null, signal = null, env = process.env, nowMs = null,
  searchImpl = null, fetchImpl = null,
} = {}) {
  const startedAt = Date.now();
  const p = plan && typeof plan === 'object' ? plan : null;
  if (!p || !Array.isArray(p.queries) || !p.queries.length) {
    return { ok: false, code: 'research.invalid_plan', topicKind: 'ai', topic: 'AI', topicLabel: 'AI', date: '', dateLabel: '', formatHint: null,
      queries: [], rounds: 0, sources: [], primaryCount: 0, otherCount: 0, readCount: 0, primaryReadCount: 0, limited: true,
      gaps: ['本轮联网研究未能启动（研究计划无效）；材料只依据用户原话与已知信息，不编造来源。'], failures: [], trace: [], ms: 0 };
  }
  const topicKind = p.topicKind === 'ai' || p.topicKind === 'other' ? p.topicKind : 'general';
  const topic = p.topic || '';
  const topicLabel = p.topicLabel || topic || '热点';
  const date = researchShanghaiDate(p.nowMs || nowMs || Date.now());
  const deadline = startedAt + RESEARCH_LIMITS.TOTAL_BUDGET_MS;
  const failures = [];
  const trace = [];
  const queried = [];
  let rawPool = [];
  const fetchedState = new Map(); // url → 本轮的读正文结果（snapshot 重新 merge 时保留 fetched/bodyStatus，避免重复抓取/丢失已读状态）
  const search = typeof searchImpl === 'function' ? searchImpl : defaultResearchSearch;
  const fetchOne = typeof fetchImpl === 'function' ? fetchImpl : defaultResearchFetch;

  const searchNow = async (q) => {
    queried.push(q);
    const t0 = Date.now();
    const remain = Math.max(1000, Math.min(RESEARCH_LIMITS.SEARCH_TIMEOUT_MS, deadline - Date.now()));
    try {
      const r = await search({ query: q, count: RESEARCH_LIMITS.PER_QUERY, actor, env, signal: budgetSignal(signal, remain) });
      const list = r && r.ok !== false && Array.isArray(r.sources) ? r.sources : [];
      if (list.length) {
        rawPool.push(...list.map((s) => ({ ...s, query: q, provider: r.provider || 'deepseek' })));
      } else {
        const msg = String((r && (r.message || r.code)) || '未返回结果').slice(0, 120);
        failures.push({ query: q, message: msg });
      }
      trace.push({ kind: 'search', query: q, ok: list.length > 0, count: list.length, ms: Date.now() - t0, ...(list.length ? {} : { error: 'no_results' }) });
    } catch (e) {
      const msg = String((e && e.message) || e || 'search_failed').slice(0, 120);
      failures.push({ query: q, message: msg });
      trace.push({ kind: 'search', query: q, ok: false, count: 0, ms: Date.now() - t0, error: msg });
    }
  };

  const fetchSource = async (src) => {
    if (!src || src.fetched) return;
    src.fetched = true;
    const t0 = Date.now();
    const remain = Math.max(1000, Math.min(RESEARCH_LIMITS.FETCH_TIMEOUT_MS, deadline - Date.now()));
    try {
      const r = await fetchOne({ url: src.url, signal: budgetSignal(signal, remain), env });
      const text = clipResearchText(r && r.text, RESEARCH_LIMITS.MAX_BODY_CHARS);
      const good = !!(r && r.ok === true && r.weak !== true && text.length >= RESEARCH_LIMITS.MIN_BODY_CHARS);
      if (good) {
        src.body = text;
        src.bodyStatus = 'read';
        if (r.title && (!src.title || src.title.length < 4)) src.title = clipResearchText(r.title, 160);
        if (r.provider) src.provider = String(r.provider).slice(0, 24);
      } else {
        src.bodyStatus = 'snippet_only';
      }
      fetchedState.set(src.url, { fetched: true, body: src.body || '', bodyStatus: src.bodyStatus, title: src.title, provider: src.provider || '' });
      trace.push({ kind: 'fetch', url: src.url, ok: good, provider: (r && r.provider) || null, weak: !!(r && r.weak), ms: Date.now() - t0,
        ...(good ? { title: src.title } : { error: String((r && (r.code || r.message)) || 'fetch_failed').slice(0, 120) }) });
    } catch (e) {
      src.bodyStatus = 'snippet_only';
      fetchedState.set(src.url, { fetched: true, body: '', bodyStatus: 'snippet_only', title: src.title, provider: src.provider || '' });
      trace.push({ kind: 'fetch', url: src.url, ok: false, provider: null, weak: false, ms: Date.now() - t0, error: String((e && e.message) || 'fetch_failed').slice(0, 120) });
    }
  };

  const snapshot = () => mergeResearchSources(rawPool, { topicKind, topic, date }).map((s) => {
    const done = fetchedState.get(s.url);
    return done ? { ...s, ...done } : s;
  });
  const statsOf = (merged) => {
    const primary = merged.filter((s) => s.primary);
    const primaryRead = primary.filter((s) => s.bodyStatus === 'read');
    return { primary: primary.length, primaryRead: primaryRead.length, read: merged.filter((s) => s.bodyStatus === 'read').length };
  };
  const sufficient = (st) => {
    const minPrimary = topicKind === 'ai' ? RESEARCH_LIMITS.MIN_PRIMARY : RESEARCH_LIMITS.MIN_PRIMARY_NON_AI;
    return st.primary >= minPrimary && st.primaryRead >= 1;
  };
  const fetchTop = async (merged, maxCount) => {
    if (maxCount <= 0) return;
    const picked = [];
    // primary 优先读正文；若 primary 很少，用少量非 primary 兜底（后续只会作为「相关科技动态」呈现）。
    const primary = merged.filter((s) => s.primary && !s.fetched);
    for (const s of primary) { if (picked.length >= maxCount) break; picked.push(s); }
    if (primary.length < 2) {
      for (const s of merged.filter((x) => !x.primary && !x.fetched)) {
        if (picked.length >= maxCount) break;
        if (!picked.includes(s)) picked.push(s);
      }
    }
    // 并发读正文（每个都有独立超时 + 总预算 deadline 兜底），把研究前置的总时延压在一轮搜索+一轮抓取内。
    await Promise.all(picked.map((s) => fetchSource(s)));
  };

  let rounds = 0;
  let merged = [];
  let st = { primary: 0, primaryRead: 0, read: 0 };
  // —— 第一轮：多 query 并发 + 头部读正文 ——
  const firstQueries = p.queries.slice(0, RESEARCH_LIMITS.MAX_QUERIES);
  await Promise.all(firstQueries.map((q) => searchNow(q)));
  rounds = 1;
  merged = snapshot();
  await fetchTop(merged, 3);
  merged = snapshot();
  st = statsOf(merged);
  // —— 第二轮（补搜/换源）：仍不足且预算允许 ——
  if (!sufficient(st) && Array.isArray(p.followupQueries) && p.followupQueries.length && Date.now() < deadline - 6000) {
    const extra = p.followupQueries.filter((q) => q && !queried.includes(q)).slice(0, RESEARCH_LIMITS.SUPPLEMENT_QUERIES);
    if (extra.length) {
      await Promise.all(extra.map((q) => searchNow(q)));
      rounds = 2;
      merged = snapshot();
      await fetchTop(merged, Math.max(0, RESEARCH_LIMITS.MAX_FETCH - 3));
      merged = snapshot();
      st = statsOf(merged);
    }
  }
  // —— 最终来源（primary 优先，其次相关/泛科技；≤MAX_SOURCES）——
  const finalList = merged.slice(0, RESEARCH_LIMITS.MAX_SOURCES).map((s, i) => ({
    n: i + 1,
    title: clipResearchText(s.title, 160) || s.site || s.host,
    url: s.url,
    host: s.host,
    site: s.site,
    publishedAt: clipResearchText(s.publishedRaw, 40),
    snippet: clipResearchText(s.snippet, RESEARCH_LIMITS.MAX_SNIPPET_CHARS),
    excerpt: clipResearchText(s.body || s.snippet, 200),
    body: s.body || '',
    bodyStatus: s.bodyStatus === 'read' ? 'read' : 'snippet_only',
    aiRelevant: s.aiRelevant === true,
    primary: s.primary === true,
    vertical: s.vertical || 'general',
    score: Number(s.score) || 0,
    query: s.query || '',
    provider: s.provider || '',
  }));
  const primaryCount = finalList.filter((s) => s.primary).length;
  const otherCount = finalList.length - primaryCount;
  const readCount = finalList.filter((s) => s.bodyStatus === 'read').length;
  const primaryReadCount = finalList.filter((s) => s.primary && s.bodyStatus === 'read').length;
  const minPrimary = topicKind === 'ai' ? RESEARCH_LIMITS.MIN_PRIMARY : RESEARCH_LIMITS.MIN_PRIMARY_NON_AI;
  const limited = primaryCount < minPrimary || primaryReadCount < 1 || finalList.length === 0;
  const gaps = buildResearchGaps({ topicKind, topicLabel, dateLabel: date.label, finalList, primaryCount, otherCount, readCount, primaryReadCount, failures, totalAttempts: queried.length });
  return {
    ok: finalList.length > 0,
    code: finalList.length ? null : 'research.no_sources',
    topicKind, topic, topicLabel,
    date: date.iso, dateLabel: date.label,
    formatHint: p.formatHint || null,
    queries: queried.slice(0, 12),
    rounds,
    sources: finalList,
    primaryCount, otherCount, readCount, primaryReadCount,
    limited, gaps,
    failures: failures.slice(0, 8),
    trace: trace.slice(0, 24),
    ms: Date.now() - startedAt,
  };
}

/**
 * 研究结果 → 注入本轮提示的研究块（纯函数）。包含：来源 [n]/URL/站点/发布时间/摘要/正文节选 + 范围局限 + 成文硬要求。
 * 只做提示，不改产物字节；成文/参考来源另由 appendReferenceList 兜底。
 */
export function formatResearchBlock(research, { maxChars = RESEARCH_LIMITS.MAX_PROMPT_CHARS } = {}) {
  const r = research && typeof research === 'object' ? research : null;
  if (!r) return '';
  const sources = Array.isArray(r.sources) ? r.sources : [];
  const head = [];
  head.push('【本轮真实联网研究结果（系统刚取得；搜索/读正文在服务端完成，不是记忆，不是历史任务）】');
  head.push('- 检索日：' + (r.dateLabel || r.date || '') + '（Asia/Shanghai）；主题：' + (r.topicLabel || '') + '；检索轮次：' + (r.rounds || 0)
    + '；检索词 ' + (Array.isArray(r.queries) ? r.queries.length : 0) + ' 组；取得来源 ' + sources.length + ' 条（' + (r.topicLabel || '') + ' 直接相关 ' + (r.primaryCount || 0)
    + ' 条；已读正文 ' + (r.readCount || 0) + ' 条）');
  if (Array.isArray(r.failures) && r.failures.length) {
    head.push('- 失败/空结果：' + r.failures.slice(0, 3).map((f) => '「' + String(f.query || '').slice(0, 28) + '」→' + String(f.message || 'failed').slice(0, 50)).join('；'));
  }
  const req = [];
  req.push('【本轮材料成文硬要求（必须遵守；与「材料真实来源」同等权威，外部事实只认下面 [n]）】');
  req.push('1) 正文里每条作为「今日/最新」事实写出的信息，必须出自上面 [n] 来源，并在该句末尾标 [n]（如「…发布新一代模型 [1]」）；来源里没有的数字、日期、公司动作、融资金额、案例一律不写。');
  req.push('2) 上面标「AI直接相关」的优先写；标「相关科技动态（非AI）」的只能单列成「相关科技动态」小节，不能当成 AI 新闻，也不要为凑数硬写成 AI。');
  req.push('3) 正文最后必须有「## 参考来源」小节，每条写成一行「【n】标题 — 完整 URL」，每条之间空一行（不要用 `- ` 列表，避免可视化页把 https: 拆行）；URL 照抄上面来源，不要改写/缩短/编造；聊天回复里不用重复列来源，系统会自动补下载卡。');
  req.push('4) 「范围与局限」若说来源有限/只有摘要/未读到正文或检索失败：在正文开头或「范围与说明」小节如实写清范围与局限（示例：「今日公开信息有限：仅 N 条确定 ' + (r.topicLabel || '') + ' 消息 + 相关科技动态」，并写明检索日与来源数）；信息不足就交付诚实短材料（≤2 节），不要编造、不要用「待补」占位凑数。');
  req.push('5) 绝不写也不问「要不要以后扩大来源/多找几个来源汇总」「固定做成 PDF 还是照常 4:40 文字汇报」「下次要不要…」这类偏好/下一步/未来选项；不要把历史任务/草案说成已生效的例程或「照常 4:40 汇报」。格式/来源/频率按本轮请求直接默认交付。');
  req.push('6) 交付后收口：回复里最多补一句事实/范围说明（如来源数、已读正文数、范围局限）；不要用「如果需要更详细的…跟我说」「想要更全的一版，我可以换个关键词再抓一次」「需要的话我再…」这类泛泛邀约把下一步推回用户，也不要说「再说一句『做』/『继续』」；真正阻断交付的关键事实才问，最多 1 个（写在材料文末，不要单独追问偏好）。');
  req.push('7) 仍必须调用 generate_visual_page（要可视化页时）或 generate_document（要文件时）真正生成，同轮交付；不要把整份内容只打在聊天里。这一轮联网研究已由系统提前完成，没有 news_search 等旧工具可用——直接生成即可。');
  const tail = req.join('\n');
  let budget = Math.max(600, Number(maxChars) || RESEARCH_LIMITS.MAX_PROMPT_CHARS) - head.join('\n').length - tail.length - 140;
  const lines = [...head];
  if (!sources.length) {
    lines.push('- 来源清单：（空——本轮没有取得任何可用公开来源）');
  } else {
    lines.push('- 来源清单（[n] 仅本轮引用用；摘要/正文节选均来自来源原文，不得改写成别的数字/事实）：');
    for (const s of sources) {
      const tag = s.primary
        ? (r.topicKind === 'ai' ? 'AI直接相关' : '主题相关')
        : ('相关科技动态（非' + (r.topicKind === 'ai' ? 'AI' : '主题') + '）');
      const meta = '[' + s.n + '] ' + clipResearchText(s.title, 76) + ' ｜ ' + (s.site || s.host || '') + (s.publishedAt ? ' ｜ ' + s.publishedAt : '')
        + ' ｜ ' + s.url + ' ｜ ' + tag + ' ｜ ' + (s.bodyStatus === 'read' ? '已读正文' : '仅搜索摘要');
      if (budget <= 0) break;
      const entry = [meta];
      const snippet = clipResearchText(s.snippet, 150);
      if (snippet) entry.push('    摘要：' + snippet);
      if (s.bodyStatus === 'read' && s.body) {
        const room = Math.max(60, Math.min(240, budget - meta.length - snippet.length - 40));
        entry.push('    正文节选：' + clipResearchText(s.body, room));
      }
      const text = entry.join('\n');
      if (text.length > budget + 80) break;
      budget -= text.length;
      lines.push(text);
    }
  }
  lines.push('- 范围与局限：' + (Array.isArray(r.gaps) && r.gaps.length ? r.gaps.join(' ') : (r.limited ? '来源有限，请按实际来源数如实写明范围。' : '（来源数量与正文阅读见上；未标已读正文的仅作线索）')));
  lines.push('');
  lines.push(tail);
  return lines.join('\n').slice(0, Math.max(1200, Number(maxChars) || RESEARCH_LIMITS.MAX_PROMPT_CHARS));
}

/**
 * 参考来源兜底（纯函数）：研究来源必须出现在产物正文里（docx / pdf / pptx / 可视化页都带真实 URL）。
 * 规范格式：文末 `## 参考来源`，每条一行「【n】标题 — 完整 URL（站点，发布时间）」，条与条之间空一行（纯段落）。
 * 为什么不用 `- ` 列表：可视化页渲染器把含冒号的列表项当「名字：说明」卡片，会按第一个冒号切开 URL（https|//…）；
 * 纯段落不会被拆，URL 在 HTML/docx/pdf 里都是完整连续字符串。
 * 模型自己写的旧参考来源小节（常见为 `- [n] 标题 — URL` 列表）会被规范段落替换（避免同一节两种格式/URL 被拆行）；
 * 已按规范列全（每条规范行都在）→ 原样返回（幂等）；无来源 → 原样返回、不伪造。
 */
export function appendReferenceList(markdown, sources) {
  const md = String(markdown == null ? '' : markdown).replace(/\r\n/g, '\n');
  const list = [];
  for (const s of Array.isArray(sources) ? sources : []) {
    const url = String((s && s.url) || '').trim();
    if (!/^https?:\/\//i.test(url)) continue;
    list.push({
      n: list.length + 1,
      title: clipResearchText(s.title || s.site || s.host || '来源', 80),
      url,
      sitePublished: clipResearchText([s.site || s.host || '', s.publishedAt || ''].filter(Boolean).join('，'), 64),
    });
  }
  if (!list.length) return md;
  const lines = list.map((x) => '【' + x.n + '】' + x.title + ' — ' + x.url + (x.sitePublished ? '（' + x.sitePublished + '）' : ''));
  if (lines.every((l) => md.includes(l))) return md;
  // 去掉模型自己写的参考来源小节（其列表格式在可视化页会把 https: 拆行），统一用规范段落重写。
  const refHead = /^#{1,3}\s*(?:参考来源|参考资料|信息来源|消息来源|来源)\s*$/m;
  let base = md;
  const m = refHead.exec(base);
  if (m) {
    const start = m.index + m[0].length;
    const rest = base.slice(start);
    const nextHead = rest.search(/\n#{1,6}\s+/);
    const end = nextHead >= 0 ? start + nextHead : base.length;
    base = (base.slice(0, m.index).replace(/\s+$/, '') + '\n\n' + base.slice(end).replace(/^\s+/, '')).replace(/\s+$/, '');
  }
  const section = '## 参考来源\n\n' + lines.join('\n\n');
  return (base.trim() ? base.replace(/\s+$/, '') + '\n\n' + section : section) + '\n';
}

/**
 * 研究失败/零来源时的正文兜底：在文末补「## 来源说明」如实标明本轮未取得公开来源（纯函数；模型已写明则不重复）。
 * 只用于本轮确实做过研究（研究失败/零来源）的生成物——宁缺勿错，不伪造参考来源。
 */
export function appendSourceGapNote(markdown, research) {
  const md = String(markdown == null ? '' : markdown).replace(/\r\n/g, '\n');
  if (!research || research.ok === true || (Array.isArray(research.sources) && research.sources.length)) return md;
  if (/未取得(?:可用)?公开来源|来源缺失|公开信息有限|没有取得可用/.test(md)) return md;
  const why = Array.isArray(research.gaps) && research.gaps.length ? String(research.gaps[0]).slice(0, 160) : '本轮联网检索未取得可用公开来源';
  return md.replace(/\s+$/, '') + '\n\n## 来源说明\n\n' + why + '；正文不引用外部新闻，也不编造链接。\n';
}

function budgetSignal(parent, ms) {
  const t = AbortSignal.timeout(Math.max(1000, Number(ms) || 1000));
  return parent ? AbortSignal.any([parent, t]) : t;
}

async function defaultResearchSearch(args) {
  const mod = await import('../server/tomorrow/capabilities/search-paid/index.js');
  return mod.deepseekSearch(args);
}
async function defaultResearchFetch(args) {
  const mod = await import('../server/tomorrow/capabilities/web-fetch/index.js');
  return mod.fetchPage(args);
}
