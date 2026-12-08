// dynamics/bus.js —— 系统动力学的「事件总线」（进程内，零依赖）。
//
// 为什么需要它：现在模块联动是硬编码点对点（对话完 → 直接调关系抽取；处置 → 直接写偏好），
// 加一个订阅者就要改一处调用点，系统越连越死。事件总线把「发生了什么」和「谁来反应」解耦：
//   模块只 publish 事件（我不知道谁会关心）
//   回路/订阅者只 subscribe（我不关心谁发的）
// → 新增联动 = 新增订阅者，不改任何发布点；删除联动 = 退订，也不改发布点。
//
// 设计约束（内测务实）：
//   · 同步派发但每个订阅者 try/catch 隔离（一个坏订阅者不影响其他）
//   · 不落盘、不进队列（进程内事件；重启丢失可接受——回路会重新评估）
//   · 订阅返回退订函数（可动态调整回路，不写死）
//   · 同步模式给需要"立刻生效"的；异步派发给"慢活"（避免阻塞主链路）

const subscribers = new Map(); // event -> Set<handler>

/** 订阅事件，返回退订函数 */
export function on(event, handler) {
  if (typeof event !== 'string' || !event || typeof handler !== 'function') return () => {};
  if (!subscribers.has(event)) subscribers.set(event, new Set());
  subscribers.get(event).add(handler);
  return () => { const set = subscribers.get(event); if (set) set.delete(handler); };
}

/** 只订阅一次 */
export function once(event, handler) {
  const off = on(event, (payload) => { off(); handler(payload); });
  return off;
}

/** 同步发布：所有订阅者按注册顺序同步执行（每个隔离 try/catch），返回每个订阅者的结果 */
export function publish(event, payload) {
  const set = subscribers.get(event);
  if (!set || !set.size) return { event, delivered: 0, results: [] };
  const results = [];
  for (const handler of [...set]) {
    try {
      results.push({ ok: true, value: handler(payload) });
    } catch (error) {
      results.push({ ok: false, error: String((error && error.message) || error) });
    }
  }
  return { event, delivered: results.length, results };
}

/** 异步发布：不阻塞调用方（慢活/LLM 类订阅者用） */
export function publishAsync(event, payload) {
  const set = subscribers.get(event);
  if (!set || !set.size) return;
  for (const handler of [...set]) {
    Promise.resolve()
      .then(() => handler(payload))
      .catch(() => { /* 异步订阅者失败不冒泡 */ });
  }
}

/** 观测：当前订阅数（调试/仪表盘用） */
export function stats() {
  const out = {};
  for (const [event, set] of subscribers) out[event] = set.size;
  return out;
}

/** 清空（测试用） */
export function clearAll() { subscribers.clear(); }

// ---- 事件名常量（发布/订阅双方共用的契约，避免拼写漂移）----
export const EVENTS = Object.freeze({
  CONVERSATION_TURN: 'conversation.turn',        // 一轮对话完成 {actor, text, reply, toolCalls, at}
  MEMORY_CONFIRMED: 'memory.confirmed',          // 记忆确认入 {actor, fact, at}
  MEMORY_EXTRACTED: 'memory.extracted',          // 抽取候选入队 {actor, facts, at}
  TASK_CREATED: 'task.created',                  // 任务创建 {actor, task, at}
  TASK_COMPLETED: 'task.completed',              // 任务完成 {actor, task, at}
  TASK_DEFERRED: 'task.deferred',                // 任务延后 {actor, task, at}
  FEEDBACK_GIVEN: 'feedback.given',              // 用户反馈 {actor, kind, taskId, theme, at}
  CARD_DISPOSITIONED: 'card.dispositioned',      // 卡片处置 {actor, cardId, decision, at}
  SCENE_CHANGED: 'scene.changed',                // 场景切换 {actor, scene, at}
  RELATION_EXTRACTED: 'relation.extracted',      // 关系抽取 {actor, added, at}
  PROACTIVE_QUEUED: 'proactive.queued',          // 主动开口入队 {actor, count, at}
  PROACTIVE_READ: 'proactive.read',              // 用户看了主动消息 {actor, id, at}
  TABOO_ADDED: 'taboo.added',                    // 禁提 {actor, text, at}
  PREFERENCE_CHANGED: 'preference.changed',      // 偏好变化 {actor, text, action, at}
  ROUTINE_FIRED: 'routine.fired',                // 例程触发 {actor, routine, action, at}
});
