// Tomorrow DEMO 规则端口（rule/mock）：把用户输入的明日事项整理成结构化行动清单。
// 诚实约束：不编造精确时间、联系人与事实；缺失标待确认；不输出未校准的自信分数。
import { buildEvidence } from './judge/evidence.js';
const DAY = ['明天', '后天', '今天', '今晚', '今早', '明早', '明晚', '本周', '下周', '月底']; // 今晚/明早等此前缺，「今晚八点和老王吃饭」整句成了事项名
const SLOT = ['凌晨', '早上', '上午', '中午', '下午', '傍晚', '晚上', '夜里'];
const MAX_LEN = 2000;

// 「下周三/这周五/周日」整体算日（此前只吃到"下周"，事项名剩"三提醒我交房租"——cc 2026-12-06 真机）
const WEEKDAY = '(?:下周|这周|本周|下个?星期|这个?星期)?(?:周|星期|礼拜)?[一二三四五六日天](?![点时号月个])';
const LEAD = new RegExp('^((?:下周|这周|本周|下个?星期|这个?星期)(?:周|星期)?[一二三四五六日天](?![点时号月个])|(?:周|星期|礼拜)[一二三四五六日天]|' + DAY.join('|') + ')?(' + SLOT.join('|') + ')?');
// 事项名开头的指令词不算事项本身：「提醒我交房租」→「交房租」
const COMMAND_LEAD = /^(?:请|麻烦)?(?:提醒我|提醒一下|叫我|喊我|记得|别忘了?|帮我)\s*/;
// 2026-11-30 阶段 A：日 + 时段之后继续吃时刻（三点 / 3点 / 15:00 / 三点半 / 3点20 / 十点一刻），修「三点」被拆进事项名
export const CLOCK_RE = /^(?:[01]?\d|2[0-3]|[零一二两三四五六七八九十]{1,3})\s*(?:[:：]\s*[0-5]\d|点\s*(?:半|一刻|三刻|[0-5]?\d\s*分?|[零一二三四五六七八九十]{1,3}\s*分?)?|时)/;

// 只在「开头」识别时间标记：避免把「本周进度」这类名词里的词剥掉
function leadingWhen(part) {
  const m = LEAD.exec(part);
  const day = (m && m[1]) || '';
  const slot = (m && m[2]) || '';
  let rest = part.slice((m && m[0]) ? m[0].length : 0);
  let clock = '';
  if (day || slot) {
    const c = CLOCK_RE.exec(rest);
    if (c) { clock = c[0].replace(/\s+/g, ''); rest = rest.slice(c[0].length); }
  }
  return { day, slot, clock, rest };
}

function dayOf(text) {
  const m = new RegExp('(' + WEEKDAY + '|' + DAY.join('|') + ')').exec(text);
  return (m && m[1]) || '';
}

// OWN 产品策略：识别明确「不生成可执行草案」的输入，返回 true 时走拒答（ok:false）。
// 只做高置信三类，避免误伤正常短事项：
//   ① 纯客套/结束语；② 征求意见的提问（整句）；③ 要求编造。
// 纯闲聊（如「今天天气不错」）无明确信号，规则版不做识别——需要语义判断，强做会误伤「明天上午测试」类短句。
function shouldAbstain(text) {
  const t = String(text).trim();
  if (!t) return false;
  // ① 纯客套/结束语：去掉客套词后只剩标点/空白
  const stripped = t.replace(/(谢谢|多谢|不用了|不用|好的|好|收到|辛苦了|拜拜|再见|嗯|哦|行|可以|ok)/gi, '');
  if (/^[\s，,。！!？?、]*$/.test(stripped)) return true;
  // ② 征求意见的提问（整句）
  if (/^(你觉得|你认为|能不能|该不该|要不要|是不是|怎么样|怎么办|有什么建议|推荐|帮我看看|帮我分析).*[？?]$/.test(t)) return true;
  // ④ 取消/删除已有事项：不是新事项（此前「取消明天的面试」被建成一条叫"取消明天的面试"的新任务）
  if (/^(?:帮我)?(?:取消|删掉|删除|撤销|撤掉|不用|不去|算了)/.test(t) || (!/^(?:请)?(?:提醒我|记得)/.test(t) && /(?:帮我|你)(?:已经)?(?:把[^，。]{0,12})?(?:取消|删掉|删除|撤销|撤掉|撤了)/.test(t))) return true;
  // ③ 要求编造
  if (/(帮我)?\s*(随便|瞎|胡|乱)?\s*(编|编造|编点|瞎编|胡编|乱编|捏造)/.test(t)) return true;
  if (/(帮我)?\s*(随便|瞎|胡|乱)\s*(写|做|弄|来)\s*(点|个)?\s*(安排|事项|任务|清单|计划)/.test(t)) return true;
  return false;
}

export function generateChecklist(text) {
  const source = String(text == null ? '' : text).trim();
  if (!source) return { ok: false, error: '请输入明日事项（text 必填）' };
  if (source.length > MAX_LEN) return { ok: false, error: '输入过长（最多 ' + MAX_LEN + ' 字）' };
  if (shouldAbstain(source)) return { ok: false, error: '未识别到可执行事项（不生成草案）', abstained: true };

  const segments = source.split(/[。；;\n]/).map((s) => s.trim()).filter(Boolean);
  const items = [];
  for (const seg of segments) {
    // 只有「纯指令」（整理/归纳/列出 后面没有具体对象）才跳过；「整理旧照片」是事项，不能吞掉
    if (/^(帮我)?(整理|归纳|列出)(一下|下|这些|上面的|上面的这些)?[。！!]?$/.test(seg) || /行动清单$/.test(seg)) continue; // 指令句，不是事项
    const segDay = dayOf(seg);
    for (const part of seg.split(/[，,]/).map((x) => x.trim()).filter(Boolean)) {
      const lw = leadingWhen(part.replace(COMMAND_LEAD, ''));
      const { day, slot, clock } = lw;
      const rest = lw.rest.replace(COMMAND_LEAD, '');
      const when = ((day || segDay) + slot || day || slot || '') + clock || null;
      const what = rest.replace(/^[，,、\s]+|[，,、\s]+$/g, '').replace(clock ? /^(和|跟|与|同)(?=\S{2,})/ : /^$/, (m) => (clock ? '跟' : m)).trim();
      if (!what) continue;
      const needsContact = /联系|发给|交给|转交|发送|致电|打电话|通知|询价/.test(what);
      items.push({
        what,
        when: when || null,
        sourceQuote: seg,
        confirmNeeded: needsContact || !when,
        note: needsContact ? '对象/联系方式未提供，未编造' : (!when ? '时间未提供，未编造' : null),
      });
    }
  }
  if (!items.length) return { ok: false, error: '未识别到事项，请补充具体内容（例如：明天上午整理方案）' };

  const hasPreciseTime = /\d{1,2}\s*[:：]\s*\d{2}/.test(source) || items.some((i) => i.when && CLOCK_RE.test(i.when.replace(new RegExp('^(' + DAY.join('|') + ')?(' + SLOT.join('|') + ')?'), '')));
  const hasContact = items.some((i) => i.note === '对象/联系方式未提供，未编造');
  const uncertainties = [];
  if (!hasPreciseTime) uncertainties.push('未提供具体时间点（仅到时段），未自动补出精确时间');
  if (hasContact) uncertainties.push('涉及联系人/对象信息缺失，未编造，请自行补充');
  if (items.some((i) => !i.when)) uncertainties.push('部分事项未给出时间，已标为待确认');

  const day = DAY.find((d) => source.includes(d)) || '';
  // 单事项直接用品事项名（「跟王总开会」）当标题——任务卡/草案卡/简报/推送都读 title，
  // 不再一律「XX行动清单（N 项）」（用户反馈：全都一样分不清是哪件事）。
  const title = items.length === 1
    ? (String(items[0].what || '').trim() || '行动清单')
    : (day ? day + '行动清单' : '行动清单') + '（' + items.length + ' 项）';

  // W1-C：refs 与 quotes 数量、顺序对齐（evidenceChain 契约"refs 与 quotes 逐项对齐"名实相符）。
  // 同一句被逗号切成多个 item 时共享同一 sourceQuote：quotes 去重，refs 同步去重——
  // 每条去重 quote 的 ref 指向"引入它的第一个 item"，不再产生多于 quotes 的越界 ref。
  const quotes = [];
  const refs = [];
  const quoteItemIndex = new Map();
  for (let i = 0; i < items.length; i++) {
    const q = items[i].sourceQuote;
    if (!quoteItemIndex.has(q)) {
      quoteItemIndex.set(q, i);
      quotes.push(q);
      refs.push('item:' + i);
    }
  }

  return {
    ok: true,
    draft: {
      title,
      items,
      evidence: buildEvidence({ sourceText: source, quotes, refs }),
      uncertainties,
      mode: 'rule',
      modeLabel: '规则演示（模拟生成）',
      confidence: null,
      generatedAt: new Date().toISOString(),
    },
  };
}
