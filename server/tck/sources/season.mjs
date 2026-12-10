// TCK 信息源：season —— 节气与固定节日（公共日历，按公式推算，不读任何用户数据）【L4 采集刀 · 12-10 卡片「形」】。
// 为什么要：Today 的卡会把「你在一段时间里的哪一点」摆出来（大雪→今天→冬至、第 3 天/剩 13 天），
// 并和用户自己的处境连起来（所在城市、出行、身体、家人安排）。这里只提供确定的日历事实，
// 挑不挑、怎么和用户素材连，由选题/写卡决定（与用户素材无关时不出卡）。
// 默认关：TCK_SOURCE_SEASON=1 才进采集（与补信息源同口径，冻结断言不受影响）；建议部署时打开。
// 节气日期：寿星通用公式（21 世纪 C 值）+ 已知例外修正；只给日期、不给时刻（时刻需要天文历表，不编）。
import { sourceFlag } from './contract.mjs';

export const SEASON_SOURCE = 'season';
// 业务日：与 server/tomorrow/businessDay.js 同口径（TOMORROW_BUSINESS_TZ，缺省 Asia/Shanghai）；采集刀不跨级引用，这里自算
function dayKeyOf(ms, env = process.env) {
  const zone = (env && typeof env.TOMORROW_BUSINESS_TZ === 'string' && env.TOMORROW_BUSINESS_TZ.trim()) || 'Asia/Shanghai';
  let f; try { f = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }); } catch { f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }); }
  return f.format(new Date(ms));
}
export const SEASON_FLAG = sourceFlag(SEASON_SOURCE);

// [名称, 月, 21 世纪 C 值]，按一年里的先后排
const TERMS = [
  ['小寒', 1, 5.4055], ['大寒', 1, 20.12], ['立春', 2, 3.87], ['雨水', 2, 18.73], ['惊蛰', 3, 5.63], ['春分', 3, 20.646],
  ['清明', 4, 4.81], ['谷雨', 4, 20.1], ['立夏', 5, 5.52], ['小满', 5, 21.04], ['芒种', 6, 5.678], ['夏至', 6, 21.37],
  ['小暑', 7, 7.108], ['大暑', 7, 22.83], ['立秋', 8, 7.5], ['处暑', 8, 23.13], ['白露', 9, 7.646], ['秋分', 9, 23.042],
  ['寒露', 10, 8.318], ['霜降', 10, 23.438], ['立冬', 11, 7.438], ['小雪', 11, 22.36], ['大雪', 12, 7.18], ['冬至', 12, 21.94],
];
// 公式在 21 世纪的已知偏差（年-节气 → 修正天数）
const FIX = { '2019-小寒': -1, '2026-雨水': -1, '2008-小满': 1, '2016-小暑': 1, '2002-立秋': 1, '2021-冬至': -1, '2082-大寒': 1, '2084-春分': 1, '2089-霜降': 1, '2089-立冬': 1 };

/** 某年某节气是几号（2001–2099）。 */
export function solarTermDay(year, name) {
  const t = TERMS.find((x) => x[0] === name);
  if (!t || year < 2001 || year > 2099) return null;
  const y = year % 100;
  const early = t[1] <= 2 && name !== '惊蛰'; // 小寒/大寒/立春/雨水 用 (Y-1)/4
  const l = Math.floor((early ? y - 1 : y) / 4);
  return Math.floor(y * 0.2422 + t[2]) - l + (FIX[year + '-' + name] || 0);
}

/** 某年全部 24 节气（UTC 零点的日期戳，按业务日用）。 */
export function solarTermsOf(year) {
  return TERMS.map(([name, month]) => ({ name, month, day: solarTermDay(year, name), at: Date.UTC(year, month - 1, solarTermDay(year, name)) }));
}

// 固定公历节日（农历节日需要农历表，这里不做，不编）
const FESTIVALS = [[1, 1, '元旦'], [2, 14, '情人节'], [3, 8, '妇女节'], [5, 1, '劳动节'], [6, 1, '儿童节'], [10, 1, '国庆节'], [12, 24, '平安夜'], [12, 25, '圣诞节'], [12, 31, '跨年夜']];
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const md = (ms) => { const d = new Date(ms); return (d.getUTCMonth() + 1) + ' 月 ' + d.getUTCDate() + ' 日'; };

/** 「现在」在节气里的位置 + 21 天内的固定节日 → 1 条日历事实文字（确定性，可单测）。 */
export function seasonText(dayKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayKey || ''));
  if (!m) return null;
  const y = +m[1], today = Date.UTC(y, +m[2] - 1, +m[3]);
  const terms = [...solarTermsOf(y - 1), ...solarTermsOf(y), ...solarTermsOf(y + 1)].filter((t) => t.day);
  const prev = terms.filter((t) => t.at <= today).pop();
  const next = terms.find((t) => t.at > today);
  if (!prev || !next) return null;
  const nth = Math.round((today - prev.at) / 864e5) + 1;
  const left = Math.round((next.at - today) / 864e5);
  const parts = ['节气日历：今天 ' + md(today) + '（周' + WEEK[new Date(today).getUTCDay()] + '）',
    nth === 1 ? '今天交' + prev.name + '（' + md(prev.at) + '）' : prev.name + '（' + md(prev.at) + '交节）后第 ' + nth + ' 天',
    '下一个节气' + next.name + '在 ' + md(next.at) + '（周' + WEEK[new Date(next.at).getUTCDay()] + '），还有 ' + left + ' 天'];
  const fest = [];
  for (const [mo, d, name] of FESTIVALS) {
    for (const yy of [y, y + 1]) {
      const at = Date.UTC(yy, mo - 1, d); const n = Math.round((at - today) / 864e5);
      if (n >= 0 && n <= 21) fest.push([at, md(at) + name + '（周' + WEEK[new Date(at).getUTCDay()] + (n ? '，还有 ' + n + ' 天' : '，就是今天') + '）']);
    }
  }
  if (fest.length) parts.push('近 3 周的节日：' + fest.sort((a, b) => a[0] - b[0]).map((x) => x[1]).join('、'));
  return parts.join('；') + '。';
}

export default {
  name: SEASON_SOURCE,
  enabled: (env = process.env) => env[SEASON_FLAG] === '1',
  async collect({ now = new Date(), env = process.env } = {}) {
    const ms = now instanceof Date ? now.getTime() : Date.now();
    const day = dayKeyOf(ms, env);
    const text = seasonText(day);
    if (!text) return [];
    return [{ id: 'season:' + day, source: SEASON_SOURCE, kind: 'calendar_context', text, occurredAt: new Date(ms).toISOString() }];
  },
};
