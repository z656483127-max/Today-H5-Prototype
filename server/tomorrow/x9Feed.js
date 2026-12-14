// x9Feed.js —— 动态版块（AI 资讯流）+ 版块指示（prompt）存储
// 产品语义（对齐原版）：动态 = AI 为你采集的真实资讯流（帖子：标题/副标题/来源/时间/配图），
//   版块指示 = 用户写的一段 prompt（"为我打造关于 X 的动态版块…"），影响今后帖子筛选。
// 红线：帖子只来自真实 RSS 源；抓取失败显式失败（ok:false + 空 posts），绝不返回硬编码假资讯。
// 存储：x9Feed.json（actor 分区），原子写；读损坏 fail-closed。
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from '../../lib/atomicJson.js';

export const X9FEED_VERSION = 1;
export const DEFAULT_FEED_PROMPT = '为我打造一个关于 AI 每日新闻资讯的动态版块。保持内容简洁直接。确保可快速浏览。尽量避免点击诱饵。';
export const FEED_CACHE_MS = 30 * 60 * 1000; // 30 分钟缓存，避免每次请求都抓 RSS
export const FEED_MAX_POSTS = 12;

// A5/G6：真正的「按版块指示筛」——从 prompt 提取主题关键词（非 AI 指示不再被忽略）；
// AI 类指示沿用 AI 关键词；识别不到主题时如实标 personalized:false（不假装个性化）。
const AI_INTENT_RE = /AI|人工智能|大模型|模型|智能|科技|技术/i;
const AI_TERMS = ['AI', '人工智能', '大模型', '模型', '智能', '芯片', '算法', 'agent', 'LLM', 'OpenAI', 'Anthropic', 'Gemini', 'GPT'];
const PROMPT_STOP = new Set([
  '为我', '帮我', '打造', '一个', '关于', '动态', '版块', '每日', '每天', '新闻', '资讯', '内容', '简洁',
  '直接', '保持', '快速', '浏览', '确保', '尽量', '避免', '点击', '诱饵', '我要', '想看', '关注', '跟踪',
  '最新', '消息', '信息', '相关', '行业', '领域', '方面', '一下', '请', '给我', '来点', '一些', '的', '和', '与', '及',
]);

// 纯函数：把版块指示（prompt）解析成可执行的筛选计划。
export function describeFeedPrompt(prompt = DEFAULT_FEED_PROMPT) {
  const text = String(prompt || '').trim() || DEFAULT_FEED_PROMPT;
  if (AI_INTENT_RE.test(text)) {
    return { mode: 'ai', topic: 'AI', keywords: AI_TERMS.slice(), personalized: true, matchedByKeywords: false };
  }
  let topicRaw = '';
  const m = /关于\s*(.+?)(?:的)?(?:动态)?(?:版块|资讯|新闻|内容|信息|feed)/i.exec(text);
  if (m) topicRaw = m[1];
  if (!topicRaw) {
    topicRaw = text.replace(/为我打造一个|打造一个|关于|动态版块|版块|每日|每天|新闻资讯|新闻|资讯|内容简洁直接|保持内容简洁直接|确保可快速浏览|尽量避免点击诱饵|请|帮我|我要看|想看|关注|跟踪/g, '');
  }
  const tokens = topicRaw
    .replace(/[，。、,.;；:：!！?？"'“”‘’（）()【】\[\]\/\\|]+/g, ' ')
    .split(/\s+/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const t of tokens) {
    if (/^[A-Za-z0-9+#.-]{2,}$/.test(t)) { if (!PROMPT_STOP.has(t.toLowerCase())) out.push(t); continue; }
    if (/^[\u4e00-\u9fff]{2,}$/.test(t)) {
      let rest = t;
      for (const w of [...PROMPT_STOP].sort((a, b) => b.length - a.length)) rest = rest.split(w).join(' ');
      for (const p of rest.split(/\s+/)) if (p.length >= 2) out.push(p);
    }
  }
  const keywords = [...new Set(out)].slice(0, 8);
  return keywords.length
    ? { mode: 'keywords', topic: keywords.join(' / '), keywords, personalized: true, matchedByKeywords: true }
    : { mode: 'generic', topic: '综合资讯', keywords: [], personalized: false, matchedByKeywords: false };
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// 资讯源（真实 RSS；服务器端抓取）
export const FEED_SOURCES = [
  { url: 'https://sspai.com/feed', name: '少数派', icon: '📮' },
  { url: 'https://www.36kr.com/feed', name: '36氪', icon: '📰' },
  { url: 'https://rsshub.app/zhihu/hotlist', name: '知乎热榜', icon: '🔥' },
];

export function resolveFeedPath(env = process.env) {
  if (env.TOMORROW_X9FEED_PATH) return env.TOMORROW_X9FEED_PATH;
  const dataDir = env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
  return path.join(dataDir, 'x9feed.json');
}

function loadState(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const j = JSON.parse(raw);
    if (!j || j.version !== X9FEED_VERSION || typeof j.actors !== 'object') return { ok: false, error: 'invalid store' };
    return { ok: true, state: j };
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, state: { version: X9FEED_VERSION, actors: {} } };
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function tx(filePath, fn) {
  const lock = filePath + '.lock';
  let fd = null;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fd = fs.openSync(lock, 'wx');
    try { fs.writeSync(fd, String(process.pid)); } catch (_) {}
    const cur = loadState(filePath);
    if (!cur.ok) return { ok: false, error: cur.error };
    const r = fn(cur.state);
    if (!r.ok) return r;
    const w = persistStateAtomic(filePath, cur.state);
    return w.ok ? r : { ok: false, error: w.message };
  } catch (e) {
    return { ok: false, error: e && e.code === 'EEXIST' ? 'x9feed busy' : String((e && e.message) || e) };
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} try { fs.unlinkSync(lock); } catch (_) {} }
  }
}

function partition(state, actor) {
  if (!state.actors[actor]) state.actors[actor] = { prompt: DEFAULT_FEED_PROMPT, posts: [], updatedAt: 0 };
  return state.actors[actor];
}

// 读版块（prompt + 缓存帖子）
export function getFeed({ actor, env = process.env } = {}) {
  const filePath = resolveFeedPath(env);
  const cur = loadState(filePath);
  if (!cur.ok) return { ok: false, error: cur.error };
  const p = partition(cur.state, actor);
  return { ok: true, prompt: p.prompt || DEFAULT_FEED_PROMPT, posts: Array.isArray(p.posts) ? p.posts : [], updatedAt: p.updatedAt || 0 };
}

// 保存版块指示（prompt）并清空缓存（下次生成按新指示）
export function setFeedPrompt({ actor, prompt, env = process.env } = {}) {
  const text = String(prompt || '').trim().slice(0, 500);
  if (!text) return { ok: false, error: 'prompt required' };
  return tx(resolveFeedPath(env), (state) => {
    const p = partition(state, actor);
    p.prompt = text;
    p.posts = [];
    p.updatedAt = 0;
    return { ok: true, prompt: p.prompt };
  });
}

// 保存抓取结果（内部用，生成后回写）
export function saveFeedPosts({ actor, posts, env = process.env } = {}) {
  return tx(resolveFeedPath(env), (state) => {
    const p = partition(state, actor);
    p.posts = Array.isArray(posts) ? posts.slice(0, FEED_MAX_POSTS) : [];
    p.updatedAt = Date.now();
    return { ok: true, updatedAt: p.updatedAt };
  });
}

// ---- RSS 抓取与解析（真实源，失败显式失败）----
function parseRssItems(xml, sourceName, icon) {
  const out = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRe.exec(xml)) && out.length < 8) {
    const body = m[1];
    const pick = (tag) => {
      const r = new RegExp('<' + tag + '[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</' + tag + '>').exec(body);
      return r ? r[1].replace(/<[^>]+>/g, '').trim() : '';
    };
    const title = pick('title');
    if (!title) continue;
    const desc = pick('description') || pick('summary');
    const link = pick('link') || pick('guid');
    const pub = pick('pubDate') || pick('published');
    // 配图：media:content / enclosure / 正文 img
    const imgM = /(?:media:content[^>]*url="([^"]+)"|enclosure[^>]*url="([^"]+)")/.exec(body);
    const img = imgM ? (imgM[1] || imgM[2]) : '';
    out.push({
      id: 'feed-' + (sourceName + '|' + title).length + '-' + Math.abs(hash32(sourceName + title)),
      title: title.slice(0, 120),
      desc: desc.replace(/\s+/g, ' ').slice(0, 200),
      source: sourceName,
      link: /^https?:\/\//.test(link) ? link : '',
      publishedAt: pub && !Number.isNaN(Date.parse(pub)) ? Date.parse(pub) : 0,
      image: /^https?:\/\//.test(img) ? img : '',
      icon,
    });
  }
  return out;
}

function hash32(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) { h = ((h << 5) - h + s.charCodeAt(i)) | 0; }
  return h;
}

// 抓取真实资讯：按版块指示做真实筛选/排序（AI 指示→AI 词；其它指示→prompt 主题关键词参与筛选并优先命中数）。
// 抓取失败显式 ok:false；筛选后 0 条如实空 + 说明（不拿无关条目充数，也不谎称抓取失败）。
// sources/fetchImpl 可注入（测试用 stub，不访问外网）。
export async function fetchFeedPosts({ prompt = DEFAULT_FEED_PROMPT, limit = FEED_MAX_POSTS, sources = FEED_SOURCES, fetchImpl = globalThis.fetch } = {}) {
  const plan = describeFeedPrompt(prompt);
  const all = [];
  const errors = [];
  let fetchedItems = 0;
  const keywordRes = plan.keywords.map((k) => new RegExp(escapeRe(k), 'i'));
  for (const s of sources) {
    try {
      const r = await fetchImpl(s.url, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'Mozilla/5.0 TomorrowPrototype' } });
      if (!r.ok) { errors.push(s.name + ' HTTP ' + r.status); continue; }
      const xml = await r.text();
      const items = parseRssItems(xml, s.name, s.icon);
      if (!items.length) { errors.push(s.name + ' 无条目'); continue; }
      fetchedItems += items.length;
      for (const it of items) {
        const hay = it.title + ' ' + it.desc;
        const hitKeywords = plan.keywords.filter((k, i) => keywordRes[i].test(hay));
        // 有明确主题（AI 或关键词）：只保留命中项；generic（无主题）不筛，personalized:false 如实标。
        if ((plan.mode === 'ai' || plan.mode === 'keywords') && hitKeywords.length === 0) continue;
        all.push({ ...it, match: { topic: plan.topic, keywords: hitKeywords, score: hitKeywords.length } });
      }
    } catch (e) {
      errors.push(s.name + ' ' + String((e && e.message) || e).slice(0, 60));
    }
  }
  // 去重（按标题）+ 命中数优先、再按时间倒序 + 截断
  const seen = new Set();
  const posts = all
    .filter((p) => { const k = p.title.slice(0, 30); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => (b.match.score - a.match.score) || ((b.publishedAt || 0) - (a.publishedAt || 0)))
    .slice(0, limit);
  const meta = {
    personalized: plan.personalized, topic: plan.topic, mode: plan.mode, keywords: plan.keywords,
    aiFiltered: plan.mode === 'ai', fetchedCount: fetchedItems, matchedCount: posts.length,
  };
  if (!posts.length) {
    if (fetchedItems === 0 || errors.length) {
      // 红线：抓取失败显式失败，不返回假资讯
      return { ok: false, posts: [], errors, ...meta, message: '资讯抓取失败：' + (errors.join('；') || '无可用条目') };
    }
    return { ok: true, posts: [], errors, ...meta, empty: true, message: '按当前版块指示「' + plan.topic + '」筛选后，今天没有匹配的资讯。' };
  }
  return { ok: true, posts, errors, ...meta };
}
