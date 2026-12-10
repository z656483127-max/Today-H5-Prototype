// Tomorrow DEMO 规则端口（rule/mock）：把用户输入的明日事项整理成结构化行动清单。
// 诚实约束：不编造精确时间、联系人与事实；缺失标待确认；不输出未校准的自信分数。
import { buildEvidence } from './judge/evidence.js';
const DAY = ['大后天', '明天', '后天', '今天', '今晚', '今早', '明早', '明晚', '本周', '下周', '这周', '周末', '月底', '月初', '下个?月', '年底']; // 今晚/明早等此前缺，「今晚八点和老王吃饭」整句成了事项名；大后天须在后天前
const SLOT = ['凌晨', '早上', '上午', '中午', '下午', '傍晚', '晚上', '夜里'];
const MAX_LEN = 2000;
const NUM = '[0-9０-９零一二两三四五六七八九十]';

// 主入口拆句（cc 2026-12-06）：生产整理器默认就是规则版，输入框判成 plan 的每一句都在这里拆「事项名 / 时间原词」。
// 开头时间按顺序吃：重复（每天/每周一/工作日）→ 日（下周三/12月10号/大后天/周末）→ 时段 → 时刻 → 截止（前/之前）；
// 只吃开头，避免把「本周进度」这类名词里的词剥掉。时间原词原样留给 dueTime 换算（时间口径后置，不在这里算几点）。
// 「下周三/这周五/周日」整体算日（此前只吃到"下周"，事项名剩"三提醒我交房租"——cc 2026-12-06 真机）；
// 裸的「一/天/日」不算日（此前「每天」取成「天」、「整理一下」取成「一」、「工作日」取成「日」）。
const WEEKDAY = '(?:(?:下下?周|这周|本周|下个?星期|这个?星期)(?:周|星期)?|周|星期|礼拜)[一二三四五六日天](?![点时号月个])';
const DATE = '(?:' + NUM + '{1,2}月|下个?月|这个?月|本月)?' + NUM + '{1,3}[号日](?![子常])';
const REPEAT = '(?:每(?:天|日|晚|早|个?周末|周[一二三四五六日天]?|个?(?:星期|礼拜)[一二三四五六日天]?|个?工作日|个?月(?:' + NUM + '{1,3}[号日])?)|天天|工作日)';
const VAGUE = '(?:有空(?:的时候)?|抽空|找时间|改天|回头|最近|这几天|过几天|一会儿?|待会儿?|等会儿?)';
const DAY_RE = '(?:' + WEEKDAY + '|' + DATE + '|' + DAY.join('|') + ')';
const LEAD = new RegExp('^(' + REPEAT + ')?(' + DAY_RE + ')?(' + SLOT.join('|') + ')?');
const VAGUE_LEAD = new RegExp('^' + VAGUE);
// 截止词：「下周三前」「月底之前」；「前台/前面/前往」不是截止
const DEADLINE = /^(?:之前|以前|前)(?![台面往天门夫任辈景途排方进后])/;
// 事项名开头的指令词不算事项本身：「提醒我交房租」→「交房租」；「记得提醒我…」连着两层也剥
const COMMAND_LEAD = /^(?:请|麻烦你?)?(?:提醒我|提醒一下|叫我|喊我|记得|别忘了?|帮我)\s*/;
// 主语与情态：「我明天要去医院」→「去医院」（只在开头/时间之后剥，事项中间不动）
const SUBJECT_LEAD = /^(?:我们|咱们|我)(?=\S)/;
const MODAL_LEAD = /^(?:的时候|时)?(?:需要|得|要)(?=[\u4e00-\u9fff]{2,})/;
// 2026-11-30 阶段 A：日 + 时段之后继续吃时刻（三点 / 3点 / 15:00 / 三点半 / 3点20 / 十点一刻），修「三点」被拆进事项名
export const CLOCK_RE = /^(?:[01]?\d|2[0-3]|[零一二两三四五六七八九十]{1,3})\s*(?:[:：]\s*[0-5]\d|点\s*(?:半|一刻|三刻|[0-5]?\d\s*分?|[零一二三四五六七八九十]{1,3}\s*分?)?|时)/;
// 同一句里第二件事以时间开头时才在连接词处断开（「…开会然后晚上8点交报告」），没有时间的「然后」不拆，防误切
const CLAUSE_JOIN = new RegExp('(?:然后|接着|之后再?|再|还有|另外|顺便)(?=' + REPEAT + '|' + DAY_RE + '|' + SLOT.join('|') + ')', 'g');
// 修饰/补充从句，不是独立事项：「明天10点开会，会议主题是GA26界面测试」里的后半句是前一件的细节。
// 真机（ga26）实测：不识别时会被拆成第二条任务「会议主题是GA26界面测试」。
const DETAIL_CLAUSE = /^(?:会议|活动|项目|任务|事项|行程)?(?:主题|题目|议题|议程|内容|地点|地址|备注|说明|要求|目标|目的)(?:是|为|在|：|:)/u;
// 修饰从句并进事项：任务名带上细节；what 过长才退回 note（note 有 500 字上限）。
function appendDetail(item, text) {
  const part = String(text || '').trim();
  if (!part) return;
  if (item.what.length + part.length + 2 <= 1000) {
    item.what = item.what + '（' + part.replace(/[（(]/g, ' ').replace(/[）)]/g, ' ') + '）';
  } else {
    item.note = [item.note, part].filter(Boolean).join('；').slice(0, 500);
  }
}

function stripCommands(text) {
  let t = text;
  for (let i = 0; i < 3; i++) {
    const next = t.replace(COMMAND_LEAD, '');
    if (next === t) break;
    t = next;
  }
  return t;
}

function leadingWhen(part) {
  const m = LEAD.exec(part);
  const repeat = (m && m[1]) || '';
  const day = (m && m[2]) || '';
  const slot = (m && m[3]) || '';
  let rest = part.slice((m && m[0]) ? m[0].length : 0);
  let clock = '';
  let deadline = '';
  let vague = '';
  if (repeat || day || slot) {
    const c = CLOCK_RE.exec(rest);
    if (c) { clock = c[0].replace(/\s+/g, ''); rest = rest.slice(c[0].length); }
    const d = DEADLINE.exec(rest);
    if (d) { deadline = d[0]; rest = rest.slice(d[0].length); }
  } else {
    const v = VAGUE_LEAD.exec(rest);
    if (v) { vague = v[0]; rest = rest.slice(v[0].length); }
  }
  return { repeat, day, slot, clock, deadline, vague, rest };
}

function dayOf(text) {
  const m = new RegExp('(' + REPEAT + '|' + DAY_RE + ')').exec(text);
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

// 只有情绪/评价、没有要办的事（「下个月去成都出差，挺烦的」的后半句）不拆成事项（cc 12-09 真机：「挺烦的」进了行动清单）
const MOOD_ONLY = /^(?:真的?|挺|好|有点|有些|太|很|特别|超级?|蛮|还|怪)?(?:烦|累|麻烦|无聊|开心|高兴|难受|郁闷|头疼|烦人|累人|辛苦|焦虑|紧张|期待|好玩|糟心|闹心|没劲|爽)(?:的|了|啊|呀|哦|死了|人|得很)?[!！~～。…]*$/u;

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
    let lastDay = '';
    let pendingDetail = '';
    for (const part of seg.replace(CLAUSE_JOIN, '，').split(/[，,]/).map((x) => x.trim()).filter(Boolean)) {
      // 修饰从句并进上一条事项（改 what 让任务名带上细节；what 超长才退回 note），不再单列成任务。
      // 从句出现在第一件事之前时先存着，等下一件事建好后并进去。
      if (DETAIL_CLAUSE.test(part)) {
        if (items.length) appendDetail(items[items.length - 1], part);
        else pendingDetail = pendingDetail ? pendingDetail + '；' + part : part;
        continue;
      }
      let head = stripCommands(part);
      const unsubjected = head.replace(SUBJECT_LEAD, '');
      if (unsubjected !== head && (LEAD.exec(unsubjected)[0] || VAGUE_LEAD.test(unsubjected))) head = unsubjected;
      const lw = leadingWhen(head);
      const { repeat, day, slot, clock, deadline, vague } = lw;
      const rest = stripCommands(lw.rest.replace(SUBJECT_LEAD, '').replace(MODAL_LEAD, ''));
      // 只有时段/时刻没说哪天 → 沿用本句的日（「明天上午买菜，下午取快递」）；什么时间都没说的后半句沿用上一件事的日
      // （「后天上午10点面试，记得带简历」→ 带简历也是后天；不沿用时刻，不编造几点）
      const dayPart = repeat + day || ((slot || clock) ? segDay : '');
      let when = (dayPart + slot + clock + deadline) || vague || '';
      if (!when && lastDay) when = lastDay;
      if (repeat || day || ((slot || clock) && segDay)) lastDay = dayPart || lastDay;
      const what = rest.replace(/^[，,、\s]+|[，,、\s]+$/g, '').replace(clock ? /^(和|跟|与|同)(?=\S{2,})/ : /^$/, (m) => (clock ? '跟' : m)).trim();
      if (!what || MOOD_ONLY.test(what)) continue;
      const needsContact = /联系|发给|交给|转交|发送|致电|打电话|通知|询价/.test(what);
      items.push({
        what,
        when: when || null,
        sourceQuote: seg,
        confirmNeeded: needsContact || !when,
        note: needsContact ? '对象/联系方式未提供，未编造' : (!when ? '时间未提供，未编造' : null),
      });
      if (pendingDetail) { appendDetail(items[items.length - 1], pendingDetail); pendingDetail = ''; }
    }
  }
  if (!items.length) return { ok: false, error: '未识别到事项，请补充具体内容（例如：明天上午整理方案）' };

  const hasPreciseTime = /\d{1,2}\s*[:：]\s*\d{2}/.test(source) || items.some((i) => i.when && CLOCK_RE.test(i.when.replace(new RegExp('^(' + REPEAT + ')?(' + DAY_RE + ')?(' + SLOT.join('|') + ')?'), '')));
  const hasContact = items.some((i) => i.note === '对象/联系方式未提供，未编造');
  const uncertainties = [];
  if (!hasPreciseTime) uncertainties.push('未提供具体时间点（仅到时段），未自动补出精确时间');
  if (hasContact) uncertainties.push('涉及联系人/对象信息缺失，未编造，请自行补充');
  if (items.some((i) => !i.when)) uncertainties.push('部分事项未给出时间，已标为待确认');

  const day = ['明天', '后天', '今天', '今晚', '明早', '明晚', '本周', '下周'].find((d) => source.includes(d)) || '';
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
