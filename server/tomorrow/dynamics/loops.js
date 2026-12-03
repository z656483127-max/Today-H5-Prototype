// dynamics/loops.js —— 系统动力学的「回路注册表」。
//
// 我们系统的三条核心回路：
//   R1 信任复利（增强）：判断准/价值被验证 → 信任↑ → 用户更愿意说 → 数据↑ → 判断更准
//   R2 反馈学习（增强）：用户处置/反馈 → 偏好与记忆修正 → 下次判断更准
//   B1 打扰刹车（调节）：主动开口/推送过多 → 预算递减 + 屏蔽 → 打扰减少
//
// 这些回路以前散落在各处的硬编码里；现在统一注册成「订阅者集合」：
//   每条回路 = 一组 (event → handler) 的声明。
//   加一条联动 = 在某个回路里加一个订阅者（不改发布方）；
//   删一条联动 = 退订；停整条回路 = enabled:false（动态调整，不写死）。
//
// 契约：loops 通过依赖注入拿到"能力"（caps），不直接 import 存储层——
//   保持 dynamcis 可被单独测试/替换，也避免跨层硬依赖。

import { on, EVENTS } from './bus.js';

const loops = new Map(); // loopId -> { id, name, kind, enabled, subscriptions: [] }

/**
 * 注册一条回路。
 * @param {object} def { id, name, kind:'reinforcing'|'balancing', subscriptions: [{event, handler}], enabled }
 * @returns {(enabled:boolean)=>void} 启停函数（动态调整）
 */
export function registerLoop(def) {
  if (!def || !def.id || !Array.isArray(def.subscriptions)) {
    throw new Error('loop 需要 {id, subscriptions[]}');
  }
  if (loops.has(def.id)) throw new Error('loop already registered: ' + def.id);
  const loop = {
    id: def.id,
    name: def.name || def.id,
    kind: def.kind || 'reinforcing',
    enabled: def.enabled !== false,
    subscriptions: def.subscriptions,
    offs: [],
  };
  const wire = () => {
    if (loop.offs.length) return;
    for (const sub of loop.subscriptions) {
      if (!sub || !sub.event || typeof sub.handler !== 'function') continue;
      loop.offs.push(on(sub.event, (payload) => {
        if (!loop.enabled) return;
        return sub.handler(payload);
      }));
    }
  };
  const unwire = () => {
    for (const off of loop.offs) { try { off(); } catch (_) {} }
    loop.offs = [];
  };
  if (loop.enabled) wire();
  loops.set(loop.id, loop);
  return (enabled) => {
    loop.enabled = !!enabled;
    if (enabled) wire(); else unwire();
  };
}

/** 列出回路与状态（仪表盘用） */
export function listLoops() {
  return [...loops.values()].map((l) => ({
    id: l.id, name: l.name, kind: l.kind, enabled: l.enabled,
    subscriptions: l.subscriptions.map((s) => s.event),
    active: l.offs.length,
  }));
}

/** 动态启停（不写死：运营/调试可关某条回路） */
export function setLoopEnabled(id, enabled) {
  const loop = loops.get(id);
  if (!loop) return { ok: false, code: 'dynamics.loop_not_found', message: '回路不存在: ' + id };
  loop.enabled = !!enabled;
  if (enabled) {
    // 重新订阅
    for (const sub of loop.subscriptions) {
      if (!sub || !sub.event || typeof sub.handler !== 'function') continue;
      loop.offs.push(on(sub.event, (payload) => (loop.enabled ? sub.handler(payload) : undefined)));
    }
  } else {
    for (const off of loop.offs) { try { off(); } catch (_) {} }
    loop.offs = [];
  }
  return { ok: true, id, enabled: loop.enabled };
}

export function clearLoops() { loops.clear(); }
