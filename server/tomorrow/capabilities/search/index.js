// capabilities/search/index.js —— search 能力部件（免费档，2026-12-01）
// 性价比方案：真实 RSS 多源聚合（免费），按关键词过滤 + 返回来源链接；失败显式不编。
// 付费升级档（DeepSeek Search）不在此部件，留独立部件 search-paid（默认关）。
const SOURCES = [
  { url: 'https://sspai.com/feed', name: '少数派' },
  { url: 'https://www.36kr.com/feed', name: '36氪' },
  { url: 'https://rsshub.app/zhihu/hotlist', name: '知乎热榜' },
  { url: 'https://hnrss.org/frontpage', name: 'Hacker News' },
];

function parseItems(xml, sourceName) {
  const out = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = itemRe.exec(xml)) && out.length < 10) {
    const body = m[1];
    const pick = (tag) => {
      const r = new RegExp('<' + tag + '[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</' + tag + '>').exec(body);
      return r ? r[1].replace(/<[^>]+>/g, '').trim() : '';
    };
    const title = pick('title');
    if (!title) continue;
    const link = pick('link') || pick('guid');
    const pub = pick('pubDate') || pick('published');
    out.push({
      title: title.slice(0, 120),
      desc: (pick('description') || pick('summary')).replace(/\s+/g, ' ').slice(0, 200),
      source: sourceName,
      link: /^https?:\/\//.test(link) ? link : '',
      publishedAt: pub && !Number.isNaN(Date.parse(pub)) ? Date.parse(pub) : 0,
    });
  }
  return out;
}

export const searchCapability = {
  meta: { id: 'search', kind: 'search', label: '资讯搜索（免费多源）', cost: 'free', enabled: true },

  async probe() {
    return { ok: true, detail: '免费多源 RSS 聚合（少数派/36氪/知乎/HN）；不依赖付费接口' };
  },

  describe() {
    return {
      kind: 'search',
      inputs: { query: '关键词（可选，空=按时间取最新）', limit: '条数（默认 8）' },
      outputs: { items: '[{title,desc,source,link,publishedAt}]' },
      note: '只返回真实 RSS 条目；全源失败显式 ok:false，不编造',
    };
  },

  // run({query, limit}) → {ok, data:{items}, basis, errors}
  async run({ query = '', limit = 8 } = {}) {
    const q = String(query || '').trim();
    const qRe = q ? new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') : null;
    const all = [];
    const errors = [];
    for (const s of SOURCES) {
      try {
        const r = await fetch(s.url, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': 'Mozilla/5.0 TomorrowPrototype' } });
        if (!r.ok) { errors.push(s.name + ' HTTP ' + r.status); continue; }
        const items = parseItems(await r.text(), s.name);
        if (!items.length) { errors.push(s.name + ' 无条目'); continue; }
        for (const it of items) {
          if (qRe && !qRe.test(it.title + ' ' + it.desc)) continue;
          all.push(it);
        }
      } catch (e) {
        errors.push(s.name + ' ' + String((e && e.message) || e).slice(0, 60));
      }
    }
    const seen = new Set();
    const items = all
      .filter((p) => { const k = p.title.slice(0, 30); if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0))
      .slice(0, Math.max(1, Math.min(30, Number(limit) || 8)));
    if (!items.length) {
      return { ok: false, data: { items: [] }, basis: '免费多源聚合', errors, message: '没有匹配的真实条目' + (errors.length ? '（' + errors.join('；') + '）' : '') };
    }
    return { ok: true, data: { items }, basis: '免费多源 RSS 聚合（' + SOURCES.map((s) => s.name).join('/') + '）', errors };
  },
};
