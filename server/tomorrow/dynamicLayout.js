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
// 2026-11-30 追加：布局调整建议接真模型（gateway，学 fourSelf/memoryExtract）——env.DYNAMIC_LAYOUT_MODEL==='1' 走模型，
// 失败显式回落规则基线（mode:'rule-fallback' 空建议，不静默 mock）。上方 layoutOf 规则版块生成保持原样（mode:'rule' 非模型）。
import { complete } from '../../lib/llm.js';
import { anchorAudit, checkModelAnchors } from './anchorCheck.js';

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

// —— B3 #55 追加（2026-11-30）：布局调整建议接真模型（gateway）——
// 上面 layoutOf 为纯规则版块生成；本段为独立的「布局调整建议」模型通道，不改动上方任何导出与行为。

export const LAYOUT_MODEL = { llmImplemented: false };
export const VALID_LAYOUT_AREAS = ['tab-order', 'visibility', 'emphasis'];

export const LAYOUT_RULE_NOTE = '布局调整建议（规则基线）· 不猜测：无依据即空建议；真实模型未启用（llmImplemented:false）';
export const LAYOUT_MODEL_NOTE = '布局调整建议（DeepSeek · LAYOUT_PROMPT）；仅依据使用习惯输出，无依据不编造';

// 内联 prompt（不碰 lib/prompts.js）：从使用习惯（哪些页面常用/哪些不打开）推断布局调整建议。
const LAYOUT_PROMPT = `你是「Tomorrow」的界面布局顾问。基于输入中的使用习惯（哪些页面常用、哪些很少或从不打开），推断界面布局的调整建议。
可调整范围（area 仅限三种）：
- tab-order：底部导航 tab 的排序调整（常用页面提前、不常用的后移）。
- visibility：页面/入口的显示或隐藏（从不打开的入口可收起或隐藏）。
- emphasis：常用入口的强调层级（首屏突出、加大权重等）。

规则：
1. 只依据输入中有依据的部分输出建议；没有依据就不输出，绝不编造。
2. 每条建议含 area（只能取 "tab-order"|"visibility"|"emphasis"）、change（具体调整内容）、reason（逐字引用输入中一段使用习惯原文，不改写，不跨行拼接）。
3. 只输出 JSON，不要 markdown、不要解释：
{"suggestions":[{"area":"tab-order|visibility|emphasis","change":"建议","reason":"依据"}]}
4. 没有任何依据时输出 {"suggestions":[]}。`;

// 白名单校验（纯函数）：模型输出 suggestions → 合法条目（area 三值白名单、字符串清洗、上限 10 条）。
export function validLayoutSugs(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const s of arr) {
    if (!s || typeof s !== 'object') continue;
    const area = typeof s.area === 'string' ? s.area.trim() : '';
    if (!VALID_LAYOUT_AREAS.includes(area)) continue;
    out.push({
      area,
      change: typeof s.change === 'string' ? s.change.trim() : '',
      reason: typeof s.reason === 'string' ? s.reason.trim() : '',
    });
  }
  return out.slice(0, 10);
}

// 模型推断（异步）：使用习惯文本 → 布局建议；mocked/失败 → {ok:false,code}（调用方决定是否回落规则，绝不静默伪装）。
export async function layoutWithModel({ usageText, text, signal } = {}) {
  const usage = typeof usageText === 'string' ? usageText.trim() : '';
  const extra = typeof text === 'string' ? text.trim() : '';
  const parts = [];
  if (usage) parts.push(usage);
  if (extra) parts.push(extra);
  const input = parts.join('\n\n').trim().slice(0, 4000);
  if (!input) return { ok: false, code: 'empty_input', message: 'usageText/text required' };
  const r = await complete({
    messages: [
      { role: 'system', content: LAYOUT_PROMPT },
      { role: 'user', content: input },
    ],
    json: true,
    temperature: 0.3,
    signal,
  });
  if (!r || r.ok === false) return { ok: false, code: (r && r.code) || 'provider_error', message: (r && r.message) || 'model failed' };
  if (r.mocked) return { ok: false, code: 'model_not_enabled', message: '真实模型未启用（mock 结果不作为布局建议）' };
  let parsed = null;
  try { parsed = JSON.parse(r.content || '{}'); } catch (_) { return { ok: false, code: 'bad_json', message: '模型输出不是合法 JSON' }; }
  if (!Array.isArray(parsed?.suggestions)) return { ok: false, code: 'bad_shape', message: '模型输出缺少候选清单' };
  const suggestions = validLayoutSugs(parsed.suggestions).filter((item) => item.change);
  const checked = checkModelAnchors(suggestions, input, 'reason');
  if (!checked.ok) return checked;
  return { ok: true, suggestions: checked.items, anchorCount: checked.anchorCount, llmImplemented: true };
}

// gateway 入口：env.DYNAMIC_LAYOUT_MODEL==='1' 走模型（失败显式回落规则基线并如实标注 mode:'rule-fallback'，空建议）；
// 否则规则基线（空建议不猜测，不编造布局调整）。
export async function layoutProfile({ usageText, text, env = process.env, signal } = {}) {
  const modelOn = env && env.DYNAMIC_LAYOUT_MODEL === '1';
  if (modelOn) {
    const m = await layoutWithModel({ usageText, text, signal });
    if (m.ok) {
      return {
        ok: true, llmImplemented: true, mode: 'model',
        anchorCount: m.anchorCount,
        rule: LAYOUT_MODEL_NOTE,
        suggestions: m.suggestions.map((item) => ({ ...item, note: '模型推断，待确认' })),
        note: '布局调整为模型推断（待确认）；仅依据使用习惯，不覆盖用户显式设置',
      };
    }
    return {
      ok: true, llmImplemented: true, mode: 'rule-fallback',
      fallbackReason: m.message,
      fallbackCode: m.code,
      anchorCount: m.anchorCount || anchorAudit(),
      rule: LAYOUT_RULE_NOTE,
      suggestions: [],
      note: '模型推断不可用，已回落规则基线（如实标注）；规则基线不猜测 → 空建议',
    };
  }
  return {
    ok: true, llmImplemented: false, mode: 'rule',
    anchorCount: anchorAudit(),
    rule: LAYOUT_RULE_NOTE,
    suggestions: [],
    note: '规则基线不猜测：无模型依据即空建议（不编造布局调整）',
  };
}
