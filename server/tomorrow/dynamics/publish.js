// dynamics/publish.js —— 供 API/应用层使用的便捷发布入口。
// 单独一层的原因：发布方只需要「发事件」，不需要知道回路注册（L4）的存在；
// 这里负责 lazy 初始化回路（首次发布时注册一次），避免每个发布点重复写 ensure。
import { publish as busPublish, EVENTS } from './bus.js';

let initialized = false;

async function ensure() {
  if (initialized) return;
  try {
    const { registerCoreLoops } = await import('./register.js');
    registerCoreLoops();
    initialized = true;
  } catch (_) { /* 回路注册失败不影响业务发布 */ }
}

/**
 * 发布业务事件（自动保证回路已注册）。
 * @param {string} event EVENTS.*
 * @param {object} payload 至少 {actor}
 */
export async function emit(event, payload) {
  await ensure();
  try {
    return busPublish(event, payload || {});
  } catch (_) {
    return { event, delivered: 0, results: [] };
  }
}

export { EVENTS };
