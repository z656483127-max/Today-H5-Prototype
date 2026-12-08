// TCK 内测开关与配额配置（任务卡⑨/④）：
//   - TCK_CARD：总开关，默认关。关 = 三个接口一律 404 零读（不碰会话/认证/存储）。
//   - TCK_DAILY_LIMIT：每 owner 每本地日生成次数上限（未设/非法 → 默认 12）。
// 单一真相：路由与存储共用本模块口径。
import { createTckBundleStore, defaultTckDir } from './store/index.mjs';
import { businessDayKey } from '../tomorrow/businessDay.js';

export const TCK_DAILY_LIMIT_DEFAULT = 12;

export function tckEnabled(env = process.env) {
  return env.TCK_CARD === '1';
}

export function dailyLimitOf(env = process.env) {
  const n = Number(env.TCK_DAILY_LIMIT);
  return Number.isSafeInteger(n) && n >= 1 ? n : TCK_DAILY_LIMIT_DEFAULT;
}

export function defaultTckBundleStore(env = process.env) {
  // 本地日按业务时区（Asia/Shanghai 默认）切，避免服务器 UTC 时区下早 8 点才换日
  return createTckBundleStore({ dir: defaultTckDir(env), dailyLimit: dailyLimitOf(env), dayKey: (ms) => businessDayKey(ms) });
}
