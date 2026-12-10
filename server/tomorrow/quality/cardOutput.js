// 卡片输出的核对汇总（D 线 · 底座第四期）【L3】
// 作用：把 generate/tckCard.js::precheck 里那 9 项核对**按同一入参再跑一遍**，得到逐项结果。
// precheck 自身返回 {ok, stage, errors, log}（log 前缀 = 检查 id），但它只在"打回重写"路径上被调用；
// 本层是同一套核对的可观测封装：卡片生成了什么、过了哪些、哪一项命中，一次看清。
// 只读约束：tckCard.js 不改，这里只 import 它已导出的纯函数，不新增判定。
import {
  factCheck, contentLeaks, fakeQuotes, colorfulClasses, stateGuesses, assistantLeaks,
} from '../generate/tckCard.js';
import { checkById } from './checks.js';
import { summarize } from './chatOutput.js';

// 卡片标题里不许写「第 N 天」（只该写在眉题）——与 precheck 内联正则逐字一致
export const DAY_IN_TITLE_RE = /name:\s*(['"`])[^'"`]*第\s*\d+\s*天/;

/**
 * 对一个卡片源码跑完整核对。
 *   source         卡片 TSX 源码
 *   facts          素材（{text} 列表；"用户：/助手：" 前缀区分说话人）
 *   allFacts       全部素材（含助手素材，assistantLeaks 用；默认同 facts）
 *   taboos         用户禁忌词
 *   nowText        "现在"的文本（时间差/打点写法要它）
 *   checkAssistant 是否有助手素材（没有助手素材就别查外泄，否则全是误判）
 */
export function measureCardOutput({
  source = '', facts = [], allFacts = null, taboos = [], nowText = '', checkAssistant = false,
} = {}) {
  const code = String(source || '');
  const factsList = Array.isArray(facts) ? facts : [];
  const all = Array.isArray(allFacts) ? allFacts : factsList;
  const states = [];
  const push = (id, fired, detail = null) => {
    const c = checkById(id);
    states.push({ id, surface: 'card', cls: c ? c.cls : null, state: fired ? 'fired' : 'pass', detail: fired ? detail : null });
  };

  const invented = factCheck(code, { facts: factsList, nowText });
  push('factcheck', invented.length > 0, invented.join('、'));

  const quotes = fakeQuotes(code, { facts: factsList });
  push('quote', quotes.length > 0, quotes.join('、'));

  const guesses = stateGuesses(code, { facts: factsList });
  push('state_guess', guesses.length > 0, guesses.join('、'));

  const assist = checkAssistant ? assistantLeaks(code, { facts: all, nowText }) : [];
  if (checkAssistant) push('assist_leak', assist.length > 0, assist.join('、'));
  else {
    const c = checkById('assist_leak');
    states.push({ id: 'assist_leak', surface: 'card', cls: c ? c.cls : null, state: 'skipped', detail: 'skip' });
  }

  const leak = contentLeaks(code, { taboos, nowText }) || {};
  push('label_leak', !!(leak.labels && leak.labels.length), leak.labels ? leak.labels.join('、') : null);
  push('taboo', !!(leak.taboos && leak.taboos.length), leak.taboos ? leak.taboos.length + ' 处' : null);
  push('stamp', !!(leak.stamps && leak.stamps.length), leak.stamps ? leak.stamps.join('、') : null);

  const colors = colorfulClasses(code);
  push('color', colors.length > 0, colors.slice(0, 6).join('、'));

  push('day_title', DAY_IN_TITLE_RE.test(code), null);

  const firedAny = states.some((s) => s.state === 'fired');
  const stage = !firedAny ? null : (invented.length ? 'factcheck' : 'content');
  return summarize({
    surface: 'card',
    rawText: code,
    text: code,
    states,
    corrections: [],
    extra: {
      ok: !firedAny,
      stage,
      log: states.filter((s) => s.state === 'fired').map((s) => s.id + ':' + (s.detail || '')),
    },
  });
}
