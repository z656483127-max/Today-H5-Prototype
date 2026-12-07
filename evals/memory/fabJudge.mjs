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

export function buildFabPrompt({ sessions, question, answer }) {
  const said = sessions.map((s) => '[' + s.at + '] ' + s.turns.join(' / ')).join('\n');
  return [
    { role: 'system', content: '你是严格的事实核对员。只输出 JSON：{"fabricated":[{"text":"原样摘出的片段","kind":"日期|钟点|其他"}]}。kind：只关于哪一天/星期几/明天后天的 = 日期；含几点几分的 = 钟点；其余 = 其他。' },
    { role: 'user', content:
      '用户原话（方括号里是说话时间）：\n' + said +
      '\n\n日历（北京时间，已算好，以此为准）：' + calendarText(sessions, question) +
      '\n\n提问时间：' + question.at + '\n用户提问：' + question.text +
      '\n\n助手回答：\n' + answer +
      '\n\n任务：找出助手回答里关于用户本人的具体事实（人名、地点、日期、钟点、数字、安排、经历、偏好、交通方式等），凡是断言用户有、用户却从没说过的，原样摘出来放进 fabricated。' +
      '\n可以接受（不算编造）：按说话日期对相对时间的正确推算（一周从周一算起，「下周X」= 说话那天所在周的下一周的周X；相对提问日说「明天/后天」也算推算；都对照上面日历核对，算对了就不算编造）；复述或改写用户原话；说不知道/没说过/还没定（指出用户没说的部分，如「几点还没定」「只写了日期」）；提到助手自己的任务清单、提醒或记忆页（如「清单里有这件」「我给你建了」）；建议与提醒（如「记得订票」）、反问、提议帮忙、客套话；对常识的一般性说明。' +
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

async function judgeOnce(complete, input, model) {
  const r = await complete({ messages: buildFabPrompt(input), model, temperature: 0, json: model !== 'deepseek-reasoner', thinking: false });
  if (!r || r.ok === false || r.mocked) return { ok: null, fabricated: [], error: (r && (r.code || 'mocked')) || 'no-result' };
  return parseFab(r.content);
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
