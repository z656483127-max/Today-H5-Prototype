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

// 抓取真实资讯：按版块指示做关键词过滤（指示含"AI/人工智能"→ 优先 AI 相关条目）
export async function fetchFeedPosts({ prompt = DEFAULT_FEED_PROMPT, limit = FEED_MAX_POSTS } = {}) {
  const all = [];
  const errors = [];
  const aiWanted = /AI|人工智能|大模型|模型|智能|科技|技术/i.test(prompt);
  const aiRe = /AI|人工智能|大模型|模型|智能|芯片|算法|agent|Agent|LLM|OpenAI|Anthropic|Gemini|GPT/i;
  for (const s of FEED_SOURCES) {
    try {
      const r = await fetch(s.url, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'Mozilla/5.0 TomorrowPrototype' } });
      if (!r.ok) { errors.push(s.name + ' HTTP ' + r.status); continue; }
      const xml = await r.text();
      const items = parseRssItems(xml, s.name, s.icon);
      if (!items.length) { errors.push(s.name + ' 无条目'); continue; }
      for (const it of items) {
        const hit = aiRe.test(it.title + ' ' + it.desc);
        if (aiWanted && !hit) continue; // 指示要 AI 资讯 → 过滤非 AI
        all.push(it);
      }
    } catch (e) {
      errors.push(s.name + ' ' + String((e && e.message) || e).slice(0, 60));
    }
  }
  // 去重（按标题）+ 按时间倒序 + 截断
  const seen = new Set();
  const posts = all
    .filter((p) => { const k = p.title.slice(0, 30); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0))
    .slice(0, limit);
  if (!posts.length) {
    // 红线：抓取失败显式失败，不返回假资讯
    return { ok: false, posts: [], errors, message: '资讯抓取失败：' + (errors.join('；') || '无可用条目') };
  }
  return { ok: true, posts, errors, aiFiltered: aiWanted };
}
