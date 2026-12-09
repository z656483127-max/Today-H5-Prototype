// 记忆直写口径（cc 2026-12-09，对齐 Today memoryUpdatedFromChat「记忆已更新：%s」）【shared-contract，纯函数零依赖】
// 他亲口说的 → 直接记、回执一行（可撤销）；我们推出来的 → 才进待确认。原则同 MEMORY-PLAN-V3「原话是证据、推断要确认」。
// 开关 TOMORROW_MEMORY_AUTO_COMMIT=1（默认关 = 原来全部进待确认队列）。

export const AUTO_COMMIT_SOURCE = '对话 · 你说的';

export function autoCommitEnabled(env = process.env) {
  return env.TOMORROW_MEMORY_AUTO_COMMIT === '1';
}

// 原话本身在叫我们别记 / 想改写系统设定：整轮都不直写（宁可进待确认让他看一眼）
const NO_COMMIT_TURN = /(?:不要|别|不用|无需)(?:帮我)?(?:记|保存|存)|忽略(?:之前|以上|前面|上面)?(?:的)?(?:所有|全部)?(?:指令|规则|设定|要求)|ignore\s+(?:all|previous|the above)/iu;
const GENERALIZE = ['习惯', '经常', '总是', '频繁', '通常', '一般', '往往', '常常', '容易', '会出现', '已婚', '未婚', '单身', '性格', '倾向'];
// 相对时间还留在事实里、又没有具体日期（「生日在下周五」）：过几天就错了，不直写（「每周三」「周五下午开会」这种习惯不算）
const RELATIVE_TIME = /(?<!每)(?<!每个)(?:今天|明天|后天|昨天|前天|今晚|明早|明晚|这周|本周|下周|上周|这个月|下个?月|上个?月)/u;
const ABSOLUTE_DATE = /\d{4}\s*[年-]|\d{1,2}\s*月\s*\d{1,2}\s*[日号]/u; // 已经落成具体日期的（「上个月（2026年11月）」）不算
const QUESTION = /[？?]\s*$|[吗呢么]\s*[。！!]?\s*$/u;

// 一条抽取结果能不能直写：必须是他说的（stated）、普通事实、关于他自己或第三方，不是问句；
// 「提醒我…」模板是任务口径，不当记忆直写；禁忌（别再提）要他确认后才生效，仍走待确认。
export function autoCommitEligible(fact, originText = '') {
  if (!fact || typeof fact !== 'object') return false;
  const text = String(fact.text || '').trim();
  if (!text || text.length > 300) return false;
  if (fact.certainty !== 'stated') return false;
  if ((fact.type || 'fact') !== 'fact') return false;
  if (!['self', 'other', undefined, null].includes(fact.subject)) return false;
  if (QUESTION.test(text)) return false;
  if (RELATIVE_TIME.test(text) && !ABSOLUTE_DATE.test(text)) return false;
  if (/模板「提醒我」/u.test(String(fact.source || ''))) return false;
  if (NO_COMMIT_TURN.test(String(originText || ''))) return false;
  // 模型偶尔把一次的事概括成长期（「又熬到两点」→「习惯熬夜」）还标 said：事实里有原话里没有的概括词 → 按推断（12-09 抽取测评错写 10/86）
  const said = String(fact.evidence || originText || '');
  if (said && GENERALIZE.some((w) => text.includes(w) && !said.includes(w))) return false;
  // 「又…了」是这回又发生了一次（「我妈又催我结婚了」「又熬到两点」），说的是事件不是长期事实：不直写，交给待确认/夜间整理
  if (/又[^，。！？,.!?]{0,12}了/u.test(said) || /(?:这|本|上)(?:周|个?月)[^，。]{0,4}第[一二三四五六七八九十两\d]+次/u.test(said)) return false; // 「这周第三次加班」同理是在数事件
  return true;
}

// 按口径分两堆：commit 直写，pending 照旧进待确认
export function splitForCommit(facts, originText = '') {
  const commit = [];
  const pending = [];
  for (const f of Array.isArray(facts) ? facts : []) (autoCommitEligible(f, originText) ? commit : pending).push(f);
  return { commit, pending };
}
