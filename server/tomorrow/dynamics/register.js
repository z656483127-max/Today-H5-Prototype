// dynamics/register.js —— 把三条核心回路注册成订阅者集合（L4 应用层）。
//
// 关键设计：**回路只订阅事件，发布方完全不知道回路存在**。
//   加一条联动 = 在下面加一个 subscription；发布方一行不改。
//   停一条回路 = setLoopEnabled(id, false)；发布方一行不改。
//
// 回路内容（对应系统动力学）：
//   R1 信任复利（增强）：记忆确认/任务创建/主动消息被采用 → 参与度与信任信号累积
//   R2 反馈学习（增强）：反馈/处置 → 偏好与形态修正（与既有反馈链路并行，不替代）
//   B1 打扰刹车（调节）：主动入队计数/用户忽略 → 预算与降级
//
// 状态存在 dynamics/state.json（owner 级；轻量；失败不阻断主链路）。

import path from 'node:path';
import fs from 'node:fs';
import { on, EVENTS } from './bus.js';
import { registerLoop } from './loops.js';

const STATE_VERSION = 1;

function statePath(env = process.env) {
  return env.TOMORROW_DYNAMICS_PATH ||
    path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'dynamics-state.json');
}

function readState() {
  try {
    const s = JSON.parse(fs.readFileSync(statePath(), 'utf8'));
    if (s && s.version === STATE_VERSION && s.actors) return s;
  } catch (_) { /* 无文件/损坏 → 空状态 */ }
  return { version: STATE_VERSION, actors: {}, events: {} };
}

function writeState(state) {
  try {
    const file = statePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state, null, 0), 'utf8');
    return true;
  } catch (_) { return false; }
}

/** 记一个信号（owner 级），返回更新后的信号 */
function bump(actor, key, delta = 1) {
  if (!actor) return null;
  const state = readState();
  const a = state.actors[actor] || (state.actors[actor] = { signals: {}, updatedAt: 0 });
  a.signals[key] = (a.signals[key] || 0) + delta;
  a.updatedAt = Date.now();
  writeState(state);
  return a.signals[key];
}

function readSignals(actor) {
  if (!actor) return {};
  const state = readState();
  return (state.actors[actor] && state.actors[actor].signals) || {};
}

/** 记录事件计数（观测用，不参与判断） */
function countEvent(event) {
  try {
    const state = readState();
    state.events[event] = (state.events[event] || 0) + 1;
    writeState(state);
  } catch (_) { /* 计数失败不影响业务 */ }
}

let registered = false;

/** 注册全部回路（幂等） */
export function registerCoreLoops() {
  if (registered) return { ok: true, already: true };
  registered = true;

  // ---- R1 信任复利（增强回路）----
  // 信号：用户把事交给我们（记忆确认/任务创建）；这些是"信任存量"的流入。
  registerLoop({
    id: 'R1.trust',
    name: '信任复利',
    kind: 'reinforcing',
    subscriptions: [
      { event: EVENTS.MEMORY_CONFIRMED, handler: (p) => bump(p.actor, 'trust.memoryConfirmed') },
      { event: EVENTS.TASK_CREATED, handler: (p) => bump(p.actor, 'trust.taskCreated') },
      { event: EVENTS.TASK_COMPLETED, handler: (p) => bump(p.actor, 'delivery.taskCompleted') },
      { event: EVENTS.CONVERSATION_TURN, handler: (p) => bump(p.actor, 'engagement.turns') },
      { event: EVENTS.PROACTIVE_READ, handler: (p) => bump(p.actor, 'trust.proactiveRead') },
    ],
  });

  // ---- R2 反馈学习（增强回路）----
  // 信号：用户纠正/处置 → 学习量；这些是"判断变准"的燃料。
  // 注意：偏好写入仍由既有 feedback/preferences 链路负责（这里只累积学习信号，不重复写）。
  registerLoop({
    id: 'R2.learning',
    name: '反馈学习',
    kind: 'reinforcing',
    subscriptions: [
      { event: EVENTS.FEEDBACK_GIVEN, handler: (p) => bump(p.actor, 'learning.feedback') },
      { event: EVENTS.CARD_DISPOSITIONED, handler: (p) => bump(p.actor, 'learning.disposition') },
      { event: EVENTS.PREFERENCE_CHANGED, handler: (p) => bump(p.actor, 'learning.preference') },
      { event: EVENTS.TABOO_ADDED, handler: (p) => bump(p.actor, 'learning.taboo') },
    ],
  });

  // ---- B1 打扰刹车（调节回路）----
  // 信号：主动消息被发出/被忽略；日上限由 proactiveSpeak 的 quota 管，
  // 这里累积"打扰/忽略"比例，供后续动态调整（如连续忽略→降低主动频率）。
  registerLoop({
    id: 'B1.brake',
    name: '打扰刹车',
    kind: 'balancing',
    subscriptions: [
      { event: EVENTS.PROACTIVE_QUEUED, handler: (p) => bump(p.actor, 'brake.proactiveQueued') },
      { event: EVENTS.CARD_DISPOSITIONED, handler: (p) => {
        // 处置为"不要了/忽略"→ 刹车信号（避免同类再推）
        const d = String(p && p.decision || '');
        if (d === 'drop' || d === 'skip' || d === 'dismiss') bump(p.actor, 'brake.userDismissed');
      } },
    ],
  });

  return { ok: true, loops: ['R1.trust', 'R2.learning', 'B1.brake'] };
}

/** 读某 actor 的动力学信号（仪表盘） */
export function readDynamics(actor) {
  const signals = readSignals(actor);
  const state = readState();
  return {
    ok: true,
    actor: actor || null,
    signals,
    // 粗算：信任/学习/刹车 三轴（展示用，不做用户画像评分——红线）
    summary: {
      trustSignals: (signals['trust.memoryConfirmed'] || 0) + (signals['trust.taskCreated'] || 0) + (signals['trust.proactiveRead'] || 0),
      learningSignals: (signals['learning.feedback'] || 0) + (signals['learning.disposition'] || 0) + (signals['learning.preference'] || 0),
      brakeSignals: (signals['brake.userDismissed'] || 0),
    },
    events: state.events || {},
  };
}
