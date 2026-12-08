import { z } from 'zod';
import { complete } from './llm.js';
import { cardsPrompt } from './prompts.js';
import { collectContext, isWeatherUsable, isNewsUsable } from './sources.js';
import { uid, now, todayKey } from './store.js';

const Block = z.union([
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('list'), items: z.array(z.string()) }),
  z.object({ type: z.literal('kv'), items: z.array(z.object({ k: z.string(), v: z.string() })) }),
  z.object({ type: z.literal('timeline'), items: z.array(z.object({ time: z.string(), text: z.string() })) }),
  z.object({ type: z.literal('quote'), text: z.string(), cite: z.string().optional() }),
]);

const Action = z.object({
  id: z.string(),
  label: z.string(),
  action: z.enum(['chat.fill', 'card.dismiss', 'open.url']),
  payload: z.string().optional(),
  variant: z.enum(['primary', 'default', 'ghost']).optional(),
});

export const CardSchema = z.object({
  kind: z.enum(['weather', 'news', 'brief', 'market', 'custom']),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  body: z.array(Block).min(1),
  actions: z.array(Action).optional(),
});

function normalizeCard(c, source, batchId) {
  return {
    id: uid('card'),
    kind: c.kind,
    title: c.title.slice(0, 40),
    subtitle: (c.subtitle || '').slice(0, 80) || null,
    body: c.body.slice(0, 8),
    actions: (c.actions || []).slice(0, 3),
    meta: { source, generatedAt: now(), batchId, debug: false },
    feedback: null,
  };
}

function unavailableNewsCard() {
  return {
    kind: 'news', title: '今日资讯', subtitle: '资讯源暂时不可用',
    body: [{ type: 'text', text: '本次未取得可用的 RSS 标题。' }], actions: [],
  };
}

// Old static batches labeled their bundled headlines explicitly. Project the safe view without changing stored cards.
function displayCard(card) {
  if (card.kind === 'news' && card.subtitle === '来源：内置样例') {
    return { ...card, ...unavailableNewsCard() };
  }
  return card;
}

export function staticCards(ctx, batchId) {
  const { weather, news, agenda, weatherText } = ctx;
  // H10 安全加固：天气失败时不得把默认值/占位值渲染成真实天气。
  const weatherUsable = isWeatherUsable(weather);
  const weatherCard = weatherUsable
    ? {
        kind: 'weather',
        title: `${weather.city}今日天气`,
        subtitle: weatherText,
        body: [
          { type: 'kv', items: [{ k: '当前', v: `${weather.temp}°C` }, { k: '今日', v: `${weather.today.min}~${weather.today.max}°C` }, { k: '降水', v: `${weather.today.rain}%` }] },
          { type: 'text', text: `明日 ${weather.tomorrow.min}~${weather.tomorrow.max}°C，降水概率 ${weather.tomorrow.rain}%。出行建议：${weather.today.rain > 50 ? '带伞' : '无需带伞'}。` },
        ],
        actions: [{ id: 'a1', label: '安排出门时间', action: 'chat.fill', payload: '帮我看下今天几点出门最合适', variant: 'primary' }],
      }
    : {
        kind: 'weather',
        title: `${(weather && weather.city) || '本地'}天气`,
        subtitle: weatherText || '天气获取失败',
        body: [
          { type: 'text', text: '天气获取失败（无可用天气数据，未使用默认值/伪造温度）。' },
        ],
        actions: [],
      };
  const cards = [
    weatherCard,
    isNewsUsable(news) ? {
      kind: 'news',
      title: '今日值得关注',
      subtitle: '来源：RSS',
      body: [{ type: 'list', items: news.items.slice(0, 5) }],
      actions: [{ id: 'a1', label: '展开第一条', action: 'chat.fill', payload: `展开：${news.items[0]}`, variant: 'primary' }],
    } : unavailableNewsCard(),
    {
      kind: 'brief',
      title: '今天的重点',
      subtitle: '日程 + 提醒',
      body: [
        { type: 'timeline', items: agenda.map((a) => ({ time: a.time, text: a.text })) },
        { type: 'text', text: '下午的 H5 原型对齐是今天最重要的固定项，建议提前 10 分钟准备演示入口。' },
      ],
      actions: [{ id: 'a1', label: '准备会议要点', action: 'chat.fill', payload: '帮我准备下午 H5 原型对齐的会议要点', variant: 'primary' }],
    },
  ];
  return cards;
}

/** 生成今日卡片批次：LLM 优先，失败回退静态模板 */
export async function generateBatch(store, { reason = 'manual', force = false } = {}) {
  const date = todayKey();
  const existing = store.batches.find((b) => b.date === date && b.reason === reason);
  if (existing && !force) return { batch: existing, cards: store.cards.filter((c) => c.meta.batchId === existing.id).map(displayCard), cached: true };

  const ctx = await collectContext();
  const memoryLines = store.memories.slice(0, 10).map((m) => `- ${m.content}`).join('\n') || '（无）';
  // H10 安全加固：天气失败时明确告知模型"无可用天气"，避免编造温度/降水。
  const weatherLine = isWeatherUsable(ctx.weather)
    ? `天气：${ctx.weatherText}`
    : '天气：获取失败（无可用天气数据；不要编造温度/降水，也不要生成天气卡）';
  const newsUsable = isNewsUsable(ctx.news);
  const contextText = [
    weatherLine,
    newsUsable
      ? `资讯：\n${ctx.news.items.map((x, i) => `${i + 1}. ${x}`).join('\n')}`
      : '资讯：RSS 获取失败；没有可用新闻标题，请勿生成新闻或推测新闻事实。',
    `日程：\n${ctx.agenda.map((a) => `${a.time} ${a.text}`).join('\n')}`,
    `用户画像记忆：\n${memoryLines}`,
    `时间：${now()}`,
  ].join('\n\n');

  let parsed = null;
  try {
    const res = await complete({
      messages: [
        { role: 'system', content: '你是卡片生成器，只输出 JSON。' },
        { role: 'user', content: cardsPrompt({ context: contextText, settings: store.settings }) },
      ],
      json: true,
      temperature: 0.4,
    });
    const obj = JSON.parse(res.content.replace(/```json|```/g, '').trim());
    const ok = Array.isArray(obj.cards) ? obj.cards.filter((c) => CardSchema.safeParse(c).success) : [];
    const unsupportedNews = !newsUsable && ok.some((card) => card.kind === 'news' || card.kind === 'market');
    if (ok.length >= 2 && !unsupportedNews) parsed = ok.slice(0, 3);
  } catch (e) {
    console.error('[cards] LLM generation failed, fallback:', e.message);
  }

  const raw = parsed || staticCards(ctx, 'fallback');
  const batch = { id: uid('batch'), date, time: new Date().toTimeString().slice(0, 5), reason, createdAt: now(), source: parsed ? 'llm' : 'static' };
  const cards = raw.map((c) => normalizeCard(c, parsed ? 'llm' : 'static', batch.id));
  batch.count = cards.length;
  store.cards.unshift(...cards);
  store.cards = store.cards.slice(0, 120);
  store.batches.unshift(batch);
  store.batches = store.batches.slice(0, 60);
  return { batch, cards, cached: false };
}

export function todayCards(store) {
  const date = todayKey();
  const seen = new Set();
  const out = [];
  for (const card of store.cards) {
    if (!(card.meta?.generatedAt || '').startsWith(date)) continue;
    if (seen.has(card.kind)) continue;
    seen.add(card.kind);
    out.push(displayCard(card));
    if (out.length >= 8) break;
  }
  return out;
}
