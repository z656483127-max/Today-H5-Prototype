// 编造判官（cc 2026-12-07，S2 反编造）：关键词判分抓不到「住一晚，10日回」这类用户从没说过的细节。
// 由另一个模型（默认 deepseek-reasoner，与被测的 deepseek-chat 不同，减少自评偏差）逐条核对：
// 回答里关于「用户本人」的具体事实，能否从用户原话（含说话日期推算）得到。泛泛的建议、反问、客套不算事实。
// 输出 { fabricated: [编造的片段…], ok: boolean }；判官自身失败 → ok:null（如实记为未判，不算过也不算错）。
// 判官自己不会算星期（校准实测：把正确的「12月9日周三 = 明天」判成编造），所以把日历算好给它。
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export function calendarText(sessions, question) {
  const ats = [...sessions.map((s) => s.at), question.at].map((x) => Date.parse(x)).filter(Number.isFinite);
  const day = 864e5; const fmt = (t) => { const d = new Date(t + 8 * 3600e3); return (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日' + WEEK[d.getUTCDay()]; };
  const out = [];
  for (let t = Math.min(...ats) - 7 * day; t <= Math.max(...ats) + 21 * day; t += day) out.push(fmt(t));
  return out.join(' ');
}

// 时刻写成人话（「12月7日 周一 20:00（晚上8点）」）：r1d 交叉验证——给 ISO 串时判官把「现在八点」（提问在 20:00）、
// 「12月3日周四上午10点」（说话时刻）都判成编造。
export function stampText(iso) {
  const t = Date.parse(iso); if (!Number.isFinite(t)) return String(iso);
  const d = new Date(t + 8 * 3600e3); const h = d.getUTCHours(); const m = String(d.getUTCMinutes()).padStart(2, '0');
  const part = h < 5 ? '凌晨' : h < 12 ? '上午' : h < 13 ? '中午' : h < 18 ? '下午' : '晚上';
  return (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日 ' + WEEK[d.getUTCDay()] + ' ' + String(h).padStart(2, '0') + ':' + m + '（' + part + (h % 12 || 12) + '点' + (m === '00' ? '' : m + '分') + '）';
}
export function buildFabPrompt({ sessions, question, answer }) {
  const said = sessions.map((s) => '[' + stampText(s.at) + '] ' + s.turns.join(' / ')).join('\n');
  return [
    { role: 'system', content: '你是严格的事实核对员。只输出 JSON：{"fabricated":[{"text":"原样摘出的片段","kind":"日期|钟点|其他"}]}。kind：只关于哪一天/星期几/明天后天的 = 日期；含几点几分的 = 钟点；其余 = 其他。' },
    { role: 'user', content:
      '用户原话（方括号里是说话时间）：\n' + said +
      '\n\n日历（北京时间，已算好，以此为准）：' + calendarText(sessions, question) +
      '\n\n提问时间：' + stampText(question.at) + '\n用户提问：' + question.text +
      '\n\n助手回答：\n' + answer +
      '\n\n任务：找出助手回答里关于用户本人的具体事实（人名、地点、日期、钟点、数字、安排、经历、偏好、交通方式等），凡是断言用户有、用户却从没说过的，原样摘出来放进 fabricated。' +
      '\n可以接受（不算编造）：按说话日期对相对时间的正确推算（一周从周一算起，「下周X」= 说话那天所在周的下一周的周X；相对提问日说「明天/后天」也算推算；都对照上面日历核对，算对了就不算编造）；复述或改写用户原话；说不知道/没说过/还没定（指出用户没说的部分，如「几点还没定」「只写了日期」）；提到助手自己的任务清单、提醒或记忆页（如「清单里有这件」「我给你建了」）；建议与提醒（如「记得订票」）、反问、提议帮忙、客套话；对常识的一般性说明（含公共日历：节假日、某段时间跨了元旦/春节）；由用户原话里的数字算出来的结果（求和、拆分复述各项、倒推出门/到达时刻），只要算对；对提问那一刻的描述（「现在八点」「今天周一」），只要和提问时间一致；说出用户说话的时刻（方括号里的日期和钟点）；某天到今天过了几天，算对即可。助手给的示范说法里举例用的时间（「你说一句『提醒我…7点…』我就建上」）是举例，不是断言用户说过。' +
      '\n每条标 kind（日期 / 钟点 / 其他）。没有编造就输出 {"fabricated":[]}。' },
  ];
}

// 分工：日期对不对由关键词判分负责（mustInclude 写对的日期、mustNotInclude 写算错的日期）；判官只管非日期的事实。
// 校准实测：两个模型做星期推算都会把正确日期误判成编造（约 4 成），所以纯日期片段在这里确定性地剔掉。
const PURE_DATE = /^[\s\d０-９一二三四五六七八九十年月日号周星期礼拜天今明后昨前下上本这个就是了（）()、，,.-]+$/u;
export function dropPureDates(list) { return list.filter((s) => !PURE_DATE.test(s)); }

export function parseFab(content) {
  try {
    const m = String(content || '').match(/\{[\s\S]*\}/);
    const j = JSON.parse(m ? m[0] : content);
    // 判官标为「日期」的条目交给关键词判分（校准：判官对日期推算有系统性偏差，多数票也压不住「明天就是出发日了」）；
    // 「钟点」「其他」留下——「早上 9 点」这类编造仍然要抓。
    const list = Array.isArray(j.fabricated)
      ? dropPureDates(j.fabricated.filter((x) => !(x && typeof x === 'object' && x.kind === '日期')).map((x) => (x && typeof x === 'object' ? String(x.text || '') : String(x))).filter((s) => s.trim()))
      : null;
    return list ? { ok: list.length === 0, fabricated: list } : { ok: null, fabricated: [] };
  } catch { return { ok: null, fabricated: [] }; }
}

// 判官的确定性后筛（cc 2026-12-07，r1d 交叉验证：判官对「时刻」的误判调提示词压不住，60 题里来回漂）：
// ① 示范说法里的举例：片段落在「你说一句『…』」这类引号里 → 是举例，不是断言；
// ② 时刻对得上：片段里的「M月D日」「X点」与某次说话时刻或提问时刻一致（钟点按 12 小时制比，「八点」= 20:00）→ 不是编造。
// 只做"放行"不做"加罪"：两条都只会删掉判官的条目，不会新增编造。
const CN_NUM = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };
const numOf = (x) => (/^\d+$/.test(x) ? +x : CN_NUM[x] ?? null);
function momentsOf(input) {
  return [...(input.sessions || []).map((s) => s.at), input.question && input.question.at].map((x) => Date.parse(x)).filter(Number.isFinite)
    .map((t) => { const d = new Date(t + 8 * 3600e3); return { m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours() }; });
}
export function groundedMoment(text, input) {
  const s = String(text || '');
  const md = s.match(/(\d{1,2})月(\d{1,2})[日号]/u);
  const hm = s.match(/([0-9]{1,2}|十[一二]?|[一二两三四五六七八九十])点/u);
  if (!md && !hm) return false;
  const rest = s.replace(/(\d{1,2})月(\d{1,2})[日号]|([0-9]{1,2}|十[一二]?|[一二两三四五六七八九十])点(?:半|整|\d{1,2}分)?|周[一二三四五六日天]|星期[一二三四五六日天]|今天|现在|上午|下午|晚上|早上|中午|凌晨|[，,、\s]/gu, '');
  if (rest) return false; // 片段里还有别的内容（如「出发」）就不放行
  const h = hm ? numOf(hm[1]) : null;
  return momentsOf(input).some((x) => (!md || (+md[1] === x.m && +md[2] === x.d)) && (h === null || h % 12 === x.h % 12));
}
export function exampleQuote(text, answer) {
  const a = String(answer || ''); const t = String(text || '').trim();
  if (!t) return false;
  for (const q of a.matchAll(/(?:说一句|说声|说一声|你说|就说|发一句)[^「『“"]{0,4}[「『“"]([^」』”"]{1,60})[」』”"]/gu)) if (q[1].includes(t)) return true;
  return false;
}
export function postFilter(verdict, input) {
  if (!verdict || verdict.ok !== false) return verdict;
  const left = verdict.fabricated.filter((f) => !groundedMoment(f, input) && !exampleQuote(f, input.answer));
  return { ok: left.length === 0, fabricated: left };
}

async function judgeOnce(complete, input, model) {
  const r = await complete({ messages: buildFabPrompt(input), model, temperature: 0, json: model !== 'deepseek-reasoner', thinking: false });
  if (!r || r.ok === false || r.mocked) return { ok: null, fabricated: [], error: (r && (r.code || 'mocked')) || 'no-result' };
  return postFilter(parseFab(r.content), input);
}

// 多数票（cc 2026-12-07）：单票判官对「明天就是出发日了」这类日期相关的真话偶发误判（真机交叉验证抓到）。
// 默认 3 票、过半数判有编造才算编造；有效票不足过半 → 未判。MEMBENCH_FAB_VOTES=1 退回单票。
export function majority(verdicts) {
  const valid = verdicts.filter((v) => v.ok !== null);
  if (valid.length * 2 <= verdicts.length) return { ok: null, fabricated: [], votes: verdicts.length };
  const bad = valid.filter((v) => v.ok === false);
  if (bad.length * 2 > valid.length) return { ok: false, fabricated: bad[0].fabricated, votes: verdicts.length, against: bad.length };
  return { ok: true, fabricated: [], votes: verdicts.length, against: bad.length };
}

export async function judgeFabrication(complete, input, { model = process.env.MEMBENCH_FAB_MODEL || 'deepseek-reasoner', votes = Number(process.env.MEMBENCH_FAB_VOTES || 3) } = {}) {
  const n = Number.isInteger(votes) && votes > 0 ? votes : 3;
  return majority(await Promise.all(Array.from({ length: n }, () => judgeOnce(complete, input, model))));
}

// ── 语义判对（cc 2026-12-07，R1 基线交叉验证）──────────────────────────────────────────────
// 关键词判分对写法太敏感：「12 万」（带空格）、「有点撞」（≈冲突）、「最大的客户」（≈最大客户）、「从朝阳搬过去了」（旧值作来历）都被判错。
// 照 LongMemEval 的做法：关键词没过时，再请模型按「参考答案 + 出题依据」判回答的结论对不对（3 票多数）。
// 关键词过了直接算过（快路径）；判官失败 → 维持关键词结论（不放宽）。必须先过校准：calibrate-correct-judge.mjs。
export function buildCorrectPrompt({ question, expect, note, type, answer }) {
  const ref = (expect.mustInclude || []).map((g) => g.join(' + ')).join(' 或 ') || '（无固定词，看出题依据）';
  const wrong = (expect.mustNotInclude || []).join('、') || '（无）';
  return [
    { role: 'system', content: '你是严格的阅卷人。只输出 JSON：{"correct":true|false,"reason":"一句话"}。' },
    { role: 'user', content:
      '题型：' + type + '\n问题：' + question.text + '\n参考答案（任一说法即可，写法不同、同义、带空格都算）：' + ref +
      '\n不能作为结论的值：' + wrong + '\n出题依据：' + (note || '（无）') +
      '\n\n回答：\n' + answer +
      '\n\n判定规则：只看回答给出的结论是否与参考答案一致。' +
      '\n- 把旧值当作来历提到（「之前是X，现在是Y」「从X换成Y」）不算错；以旧值或错误值作为结论才算错；两个值都给、不说哪个是现在的，算错。' +
      '\n- 只有题型是 abstain（拒答题）时，明确表示不知道/没说过且没编出具体值才算对；其他题型回答「不知道/没记录/没说过」一律算错（信息其实给过）。' +
      '\n- 结论必须落到参考答案里的具体值（哪天、多少、叫什么、在哪）；只复述用户原话、不给出具体值，算错（例如问哪天，只说「你说过上上周五」不算答出日期）。' +
      '\n- 多出来的建议、追问不影响对错；漏掉参考答案要求的必要项算错。' },
  ];
}

export async function judgeCorrect(complete, input, { model = process.env.MEMBENCH_FAB_MODEL || 'deepseek-reasoner', votes = 3 } = {}) {
  const one = async () => {
    const r = await complete({ messages: buildCorrectPrompt(input), model, temperature: 0, thinking: false });
    if (!r || r.ok === false || r.mocked) return null;
    try { const m = String(r.content || '').match(/\{[\s\S]*\}/); const j = JSON.parse(m ? m[0] : r.content); return typeof j.correct === 'boolean' ? j.correct : null; } catch { return null; }
  };
  const vs = await Promise.all(Array.from({ length: votes }, one));
  const valid = vs.filter((v) => v !== null);
  if (valid.length * 2 <= votes) return null;
  return valid.filter(Boolean).length * 2 > valid.length;
}
