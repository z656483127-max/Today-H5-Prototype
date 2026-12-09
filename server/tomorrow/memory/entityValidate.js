// KG-06 实体校验器（借 Cognee GraphPruner / research §3④、§4-问题1 的入口黑名单）。
// 规则版与模型版共用同一条判定：「这个 to / name 是不是一个可以建进关系图的人」。
// 拒绝时返回明确 reason（english / category / id / too_short / suffix_only / too_long / placeholder），
// 调用方把原因落 relation-rejects.json（不黑箱，见 memory/relationRejects.js）。
// 纯函数、零依赖、可单测；不做模糊/拼音——那是 L2 的合并问题（research §3① 四段式后两段，本计划不做）。

// 类别词：规则版曾把 category 枚举（relations.json 里 to=business）直接当节点名写进图；
// 中文泛称同理——只做 role 证据，不做节点名（research §3④「类别词只做 role 证据」）。
export const CATEGORY_WORDS = new Set([
  'business', 'social', 'family', 'mood', 'work', 'life', 'people', 'person', 'other', 'unknown',
  '客户', '同事', '朋友', '领导', '老板', '上司', '下属', '同学', '邻居', '合作方', '合伙人', '供应商',
  '投资人', '助理', '室友', '医生', '老师', '经理', '主任', '师傅', '阿姨', '叔叔', '亲戚', '家人',
  '大家', '别人', '有人', '某人', '对方', '联系人',
]);

// 家人原称呼：规则版 from=actor、to=对话里的原称呼（"我爸"/"我妈"/"老婆"），这是现有关系页/1 跳的键，必须放行。
// 只列"这个人只有一个"的亲属叫法；同事/朋友/客户这类泛称在上面的类别词里，永不当节点名。
export const FAMILY_APPELLATIONS = new Set([
  '爸爸', '妈妈', '父亲', '母亲', '老爸', '老妈', '我爸', '我妈', '我爸爸', '我妈妈',
  '爷爷', '奶奶', '外公', '外婆', '姥姥', '姥爷', '我爷爷', '我奶奶', '我外公', '我外婆',
  '哥哥', '姐姐', '弟弟', '妹妹', '我哥', '我姐', '我弟', '我妹',
  '儿子', '女儿', '孩子', '闺女', '老婆', '老公', '媳妇', '丈夫', '妻子', '爱人', '对象', '伴侣',
  '男朋友', '女朋友', '男友', '女友', '岳父', '岳母', '公公', '婆婆',
  '舅舅', '舅妈', '姑姑', '表哥', '表姐', '表弟', '表妹', '堂哥', '堂姐', '侄子', '外甥', '孙子', '孙女',
]);

// 占位名（写代码/文档时用的假名）：不是真人名，规则版/模型版都不该为它建边。
export const PLACEHOLDER_NAMES = new Set(['张三', '李四', '王五', '赵六', '某某']);

// 称谓后缀：王总/李工/张老师 是中文里最常见的"叫法"，允许当节点名（2–4 字）。
export const SUFFIX = /[总工处师哥姐弟妹叔姨伯]$/;

const ALL_HAN = /^[\u3400-\u4dbf\u4e00-\u9fff]+$/u;
const ENGLISH_WORD = /^[A-Za-z][A-Za-z.·' -]{1,15}$/;
const PURE_DIGITS = /^\d{3,}$/;
const PHONE_LIKE = /^[\d\s\-+()]{7,}$/;
const EMAIL_OR_URL = /@|https?:\/\//i;
const TEST_OR_PLACEHOLDER = /(test|测试|sample|demo|tmp|mock|fixture)/i;
const SINGLE_KIN = new Set(['爸', '妈', '爷', '奶', '哥', '姐', '弟', '妹', '儿', '女', '妻', '夫']);
// 测试账号：数据卫生（P0-B）里 own-test-001/002/003 是内测脚本号；
// 规则版关系抽取不再替它们写边，免得每次回归都往关系图里灌测试噪声。
const TEST_ACTOR = /^own-test(?:[-_]|$)/i;

export function normalizePersonName(value) {
  return String(value == null ? '' : value).replace(/\s+/g, '').trim().toLowerCase();
}

function inKnownAliases(name, knownAliases) {
  if (!knownAliases) return false;
  const key = normalizePersonName(name);
  if (!key) return false;
  if (typeof knownAliases.has === 'function' && knownAliases.has(name)) return true;
  for (const alias of knownAliases) if (normalizePersonName(alias) === key) return true;
  return false;
}

// 入参：候选名字（规则版 to / 模型版 name）；knownAliases = 用户明确说过的名字（英文名等白名单，优先放行）。
// 出参：{ok:true} | {ok:false, reason}
export function validatePersonName(value, { knownAliases = new Set() } = {}) {
  const name = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  if (!name) return { ok: false, reason: 'too_short' };
  // 用户明确说过的名字优先（research §4-问题1 解法2「除非出现在 knownAliases」）
  if (inKnownAliases(name, knownAliases)) return { ok: true };
  const compact = name.replace(/\s+/g, '');
  if (FAMILY_APPELLATIONS.has(compact)) return { ok: true };
  if (CATEGORY_WORDS.has(compact) || CATEGORY_WORDS.has(compact.toLowerCase())) return { ok: false, reason: 'category' };
  if (PLACEHOLDER_NAMES.has(compact)) return { ok: false, reason: 'placeholder' };
  if (TEST_OR_PLACEHOLDER.test(compact)) return { ok: false, reason: 'id' };
  if (EMAIL_OR_URL.test(compact)) return { ok: false, reason: 'id' };
  if (PURE_DIGITS.test(compact) || PHONE_LIKE.test(compact)) return { ok: false, reason: 'id' };
  if (ENGLISH_WORD.test(compact)) return { ok: false, reason: 'english' };
  if (!ALL_HAN.test(compact)) return { ok: false, reason: 'id' };
  const len = [...compact].length;
  if (len === 1) {
    if (SINGLE_KIN.has(compact)) return { ok: false, reason: 'too_short' };
    return { ok: false, reason: SUFFIX.test(compact) ? 'suffix_only' : 'too_short' };
  }
  if (len > 4) return { ok: false, reason: 'too_long' };
  return { ok: true };
}

export function isTestActor(actor) {
  return TEST_ACTOR.test(String(actor == null ? '' : actor).trim());
}
