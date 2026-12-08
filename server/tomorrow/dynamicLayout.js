// B3 #55 界面动态生成（规则版块生成器，非模型）——纯函数：feed 同链数据 → UI 块描述。
// 块类型（BLOCK_TYPES）：greeting（问候）/ silence（沉默留痕）/ feed-grid（卡片栅格）/ insight-strip（回头再看）/ voice-entry（语音入口）。
// 排序规则（scene，纯规则）：
//   work    默认序：greeting → insight-strip → feed-grid → silence → voice-entry
//   commute 通勤：voice-entry 置首位（先说后看），greeting 次之
//   rest    休息：silence 置首位（先看留痕），voice-entry 末位
// 密度规则（capacity）：
//   enough → feed-grid 双列全文（density:'normal'）
//   tight  → feed-grid 单列（density:'compact'）
//   full   → feed-grid 单列 + 摘要块（density:'minimal'，条目摘要化：只保留 id/title/tier）
// 诚实标注：mode:'rule'，note「规则版界面生成·非模型（不静默 mock）」——layoutOf 不调用任何模型，也不假装模型输出。
export { VALID_LAYOUT_AREAS, validLayoutSugs } from './contracts/layoutSuggestions.js';
export { LAYOUT_MODEL, LAYOUT_RULE_NOTE, LAYOUT_MODEL_NOTE, layoutWithModel, layoutProfile } from './application/layoutProfile.js';

export const BLOCK_TYPES = ['greeting', 'silence', 'feed-grid', 'insight-strip', 'voice-entry'];
export const VALID_SCENES = ['work', 'commute', 'rest'];
export const VALID_CAPACITY = ['enough', 'tight', 'full'];

export const SCENE_ORDER = {
  work: ['greeting', 'insight-strip', 'feed-grid', 'silence', 'voice-entry'],
  commute: ['voice-entry', 'greeting', 'feed-grid', 'insight-strip', 'silence'],
  rest: ['silence', 'greeting', 'insight-strip', 'feed-grid', 'voice-entry'],
};

export const SCENE_GREETING = {
  work: '今天有什么值得看',
  commute: '通勤中，先说一句',
  rest: '休息时，安静就好',
};

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

export function layoutOf({ feedItems = [], insightItems = [], scene = 'work', capacity = 'enough' } = {}) {
  if (!VALID_SCENES.includes(scene)) return fail('layout.invalid_scene', 'scene 仅支持 ' + VALID_SCENES.join('/'));
  if (!VALID_CAPACITY.includes(capacity)) return fail('layout.invalid_capacity', 'capacity 仅支持 ' + VALID_CAPACITY.join('/'));
  const items = Array.isArray(feedItems) ? feedItems : [];
  const insights = Array.isArray(insightItems) ? insightItems : [];
  const later = items.filter((i) => i && i.decision === 'later').length;
  const skip = items.filter((i) => i && (i.decision === 'skip' || i.deliveryState === 'no_delivery' || i.deliveryState === 'suppressed')).length;
  const density = capacity === 'full' ? 'minimal' : capacity === 'tight' ? 'compact' : 'normal';
  const feedItemsOut = density === 'minimal'
    ? items.map((i) => ({ id: i.id, title: i.title, tier: i.tier || null })) // 摘要块：只保留标题与档位
    : items;
  const blocks = {
    greeting: { id: 'greeting', type: 'greeting', title: SCENE_GREETING[scene], items: [] },
    silence: { id: 'silence', type: 'silence', title: '沉默留痕', items: [{ later, skip }] },
    'feed-grid': { id: 'feed-grid', type: 'feed-grid', title: '今日卡片', density, items: feedItemsOut },
    'insight-strip': { id: 'insight-strip', type: 'insight-strip', title: '回头再看', items: insights },
    'voice-entry': { id: 'voice-entry', type: 'voice-entry', title: '语音入口', items: [] },
  };
  const ordered = (SCENE_ORDER[scene] || SCENE_ORDER.work).map((type, idx) => ({ ...blocks[type], priority: idx }));
  return {
    object: 'layout',
    mode: 'rule',
    scene,
    capacity,
    density,
    blocks: ordered,
    note: '规则版界面生成·非模型（不静默 mock）',
  };
}
