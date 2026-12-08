// deliveryStates.js — B1b #51 九态投递状态机（规则版，OWN）
//
// 概念依据：B1 §5.1「A3 的九种结果」九态（push / no_delivery / deferred_dnd / suppressed /
// pending / quarantined / canceled / not_run / unknown，B1:368-378）+ 正交第二维「形态」5 值
// （一句话/结论+依据/完整四层/卡片/语音，B1:389-395；形态选择复用 B1a briefForm.js 的 FORMS）。
//
// 职责：
//   1) DELIVERY_STATES 九态枚举 + LABEL + 终态/对账态判定；
//   2) transition(from, to, {form}) 合法转移表（纯函数，非法转移 fail-closed 返回 {ok:false,error}）；
//      - 目标可以是九态名，也可以是组合别名 push_reform（= state:'push' + form:'reform'，见下）；
//   3) mapDecisionToState(decision) 四态（L3 呈现 decision）→ 九态映射：
//        give_now → push（形态 card）
//        give_brief → push_reform（state=push + form=reform 的组合标签）
//        later → deferred_dnd
//        skip → no_delivery
//      （B2 概念口径统一：drop 不给 → no_delivery；suppressed 专指屏蔽链/禁提压住，
//       由 suppression.js 的 applySuppressionChain 产生，与决策映射分离。）
//      （整合批修正：原 B1b 版 skip→suppressed 已改为 no_delivery，与 modeContrast 对齐。）
//   4) createDeliveryStore：JSON 域投递记录（actor 级），供 delivery 端点持久化状态转移；
//      迁移 016_delivery_states.sql 为 SQLite 统一落库预留（当前运行时走 JSON 域，与 014 同模式）。
//
// 诚实口径：规则版演示（不冒充 user_state 容量/时机推断）；「九态演示（规则版）」标注由端点输出。
import fs from 'node:fs';
import path from 'node:path';

export const DELIVERY_STATE_VERSION = 1;
export const DELIVERY_STATES = Object.freeze([
  'push',
  'no_delivery',
  'deferred_dnd',
  'suppressed',
  'pending',
  'quarantined',
  'canceled',
  'not_run',
  'unknown',
]);
export const DELIVERY_STATE_LABEL = Object.freeze({
  push: '推送',
  no_delivery: '不投',
  deferred_dnd: '因免打扰延后',
  suppressed: '被压制',
  pending: '挂着',
  quarantined: '被隔离',
  canceled: '被取消',
  not_run: '没跑',
  unknown: '未知（待对账）',
});
export const TERMINAL_STATES = Object.freeze(['canceled']);
export const RECONCILE_STATES = Object.freeze(['unknown', 'quarantined']);

// 形态维度（与 briefForm.FORMS 对齐：one/conclusion/full/card/voice；reform 为九态映射的组合形态）
export const DELIVERY_FORMS = Object.freeze(['one', 'conclusion', 'full', 'card', 'voice', 'reform']);
export const DELIVERY_FORM_LABEL = Object.freeze({
  one: '一句话',
  conclusion: '结论+依据',
  full: '完整四层',
  card: '卡片',
  voice: '语音',
  reform: '改形态（简洁版）',
});

// 组合别名：push_reform = push 状态 + reform 形态（九态保持 9 个，形态正交）
export const DELIVERY_STATE_ALIASES = Object.freeze({
  push_reform: Object.freeze({ state: 'push', form: 'reform' }),
});

// 合法转移表（目标为规范九态；push_reform 走别名校验，仅允许在 from 可达 push 时使用）
export const DELIVERY_TRANSITIONS = Object.freeze({
  pending: Object.freeze(['push', 'deferred_dnd', 'suppressed', 'no_delivery', 'quarantined']),
  quarantined: Object.freeze(['push', 'canceled']),
  deferred_dnd: Object.freeze(['push', 'suppressed', 'canceled']),
  suppressed: Object.freeze(['push', 'canceled']),
  push: Object.freeze(['not_run', 'canceled', 'suppressed']),
  no_delivery: Object.freeze(['push', 'canceled']),
  not_run: Object.freeze(['pending', 'push', 'canceled']),
  canceled: Object.freeze([]),
  unknown: Object.freeze(['quarantined']), // unknown 只进对账（quarantined），不允许直接 push/cancel
});

export const DELIVERY_DECISION_MAP = Object.freeze({
  give_now: Object.freeze({ state: 'push', form: 'card', label: 'push' }),
  give_brief: Object.freeze({ state: 'push', form: 'reform', label: 'push_reform' }),
  later: Object.freeze({ state: 'deferred_dnd', form: null, label: 'deferred_dnd' }),
  skip: Object.freeze({ state: 'no_delivery', form: null, label: 'no_delivery' }),
});

const STATE_SET = new Set(DELIVERY_STATES);
const FORM_SET = new Set(DELIVERY_FORMS);

function fail(code, message, extra = {}) {
  return { ok: false, error: { code, message, ...extra } };
}
function validState(s) {
  return typeof s === 'string' && STATE_SET.has(s);
}

/** 解析目标（九态名或组合别名 push_reform）→ {state, form|null, label}；非法返回 null。 */
export function resolveTarget(to, form) {
  if (typeof to !== 'string' || !to.trim()) return null;
  const t = to.trim();
  if (STATE_SET.has(t)) {
    const f = form === undefined || form === null ? null : String(form);
    if (f !== null && !FORM_SET.has(f)) return null;
    return { state: t, form: f, label: t };
  }
  const alias = DELIVERY_STATE_ALIASES[t];
  if (alias) {
    if (form !== undefined && form !== null && String(form) !== alias.form) return null; // 别名已固定形态，不接受冲突 form
    return { state: alias.state, form: alias.form, label: t };
  }
  return null;
}

/**
 * 九态转移纯函数（不改输入、无副作用）。
 * @returns {ok:true, from, to, state, form, label, idempotent, reason} | {ok:false, error:{code,message}}
 * 非法转移 code='delivery.illegal_transition'（HTTP 层映射 409），非法输入 code='delivery.invalid_input'（400）。
 */
export function transition(from, to, { form = undefined, reason = null } = {}) {
  if (!validState(from)) return fail('delivery.invalid_input', '非法起始状态：' + String(from));
  const target = resolveTarget(to, form);
  if (!target) return fail('delivery.invalid_input', '非法目标状态/形态：' + String(to));
  if (target.state === from) {
    return { ok: true, from, to: target.label, state: from, form: target.form, label: target.label, idempotent: true, reason: typeof reason === 'string' ? reason : null };
  }
  const allowed = DELIVERY_TRANSITIONS[from] || [];
  if (!allowed.includes(target.state)) {
    return fail('delivery.illegal_transition', '非法转移：' + from + ' → ' + target.label, { from, to: target.label, allowed: [...allowed] });
  }
  return { ok: true, from, to: target.label, state: target.state, form: target.form, label: target.label, idempotent: false, reason: typeof reason === 'string' ? reason : null };
}

/** 四态（L3 呈现 decision）→ 九态映射（含形态）；非法 decision fail-closed。 */
export function mapDecisionToState(decision, { reason = '' } = {}) {
  const m = DELIVERY_DECISION_MAP[decision];
  if (!m) return fail('delivery.invalid_input', '非法呈现决策：' + String(decision), { decision: String(decision) });
  return {
    ok: true,
    decision,
    state: m.state,
    form: m.form,
    label: m.label,
    formLabel: m.form ? DELIVERY_FORM_LABEL[m.form] || m.form : null,
    reason: typeof reason === 'string' ? reason : '',
    rule: '九态演示（规则版）：四态→九态映射（push_reform=push+形态 reform）',
  };
}

export function isTerminal(state) {
  return TERMINAL_STATES.includes(state);
}
export function needsReconcile(state) {
  return RECONCILE_STATES.includes(state);
}

// ---------------- 投递记录 JSON 域（与 sceneContext/createSceneStore 同模式；迁移 016 预留 SQLite） ----------------
export const DELIVERY_STORE_VERSION = 1;

export function deliveryStatePath(env = process.env) {
  return env.TOMORROW_DELIVERY_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'delivery-states.json');
}

// ---------- 并发写锁 + 原子写（与 feedback.js 同模式：O_EXCL 锁 + PID/stale 清理 + tmp/fsync/rename） ----------
function isStaleLock(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    const pid = parseInt(raw, 10);
    if (!Number.isInteger(pid) || pid <= 0) return true;
    try { process.kill(pid, 0); return false; } catch (e) { return e && e.code === 'ESRCH'; }
  } catch (_) {
    return true;
  }
}

function withWriteLock(filePath, fn) {
  const lockPath = filePath + '.lock';
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let fd = null;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      break;
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      if (isStaleLock(lockPath)) {
        try { fs.unlinkSync(lockPath); } catch (_) {}
        continue;
      }
      const until = Date.now() + 5;
      while (Date.now() < until) { /* 短暂等待锁释放 */ }
    }
  }
  if (fd === null) throw new Error('state store busy (lock held)');
  try {
    try { fs.writeFileSync(fd, String(process.pid), 'utf8'); } catch (_) {}
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
    try { fs.unlinkSync(lockPath); } catch (_) {}
  }
}

function atomicWrite(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx');
    fs.writeFileSync(fd, JSON.stringify(value), 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { if (fd !== null) fs.closeSync(fd); } catch (_) {}
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

export function createDeliveryStore({ filePath = deliveryStatePath(), now = Date.now } = {}) {
  const ts = () => (typeof now === 'function' ? now() : now);
  const read = () => {
    if (!fs.existsSync(filePath)) return { version: DELIVERY_STORE_VERSION, records: [] };
    const s = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!s || s.version !== DELIVERY_STORE_VERSION || !Array.isArray(s.records)) throw new Error('invalid delivery store');
    for (const r of s.records) {
      if (!r || typeof r.actor !== 'string' || !validState(r.state) || typeof r.taskId !== 'string') throw new Error('invalid delivery record');
    }
    return s;
  };
  const write = (s) => { atomicWrite(filePath, s); return { ok: true }; };
  return {
    filePath,
    /** 记录当前投递状态（同 actor+taskId 覆盖；写前不做转移校验——调用方须先 transition()）。 */
    save({ actor, taskId, state, form = null, label = null, reason = null }) {
      if (!actor || !taskId || !validState(state)) return fail('delivery.invalid_input', 'actor/taskId/state 无效');
      if (form !== null && !FORM_SET.has(form)) return fail('delivery.invalid_input', '非法形态：' + String(form));
      try {
        return withWriteLock(filePath, () => {
          const s = read();
          const rec = { actor, taskId, state, form, label: label || state, reason: typeof reason === 'string' ? reason : null, updatedAt: new Date(ts()).toISOString() };
          const i = s.records.findIndex((x) => x.actor === actor && x.taskId === taskId);
          if (i >= 0) s.records[i] = rec; else s.records.push(rec);
          write(s);
          return { ok: true, record: rec };
        });
      } catch (e) {
        return fail('delivery.storage_error', '投递记录写入失败：' + String((e && e.message) || e));
      }
    },
    get(actor, taskId) {
      const s = read();
      return s.records.find((x) => x.actor === actor && x.taskId === taskId) || null;
    },
    list(actor) {
      const s = read();
      return s.records.filter((x) => x.actor === actor);
    },
    remove(actor, taskId) {
      try {
        return withWriteLock(filePath, () => {
          const s = read();
          const before = s.records.length;
          s.records = s.records.filter((x) => !(x.actor === actor && x.taskId === taskId));
          if (s.records.length === before) return { ok: false, ...fail('delivery.not_found', '投递记录不存在') };
          write(s);
          return { ok: true, removed: true };
        });
      } catch (e) {
        return fail('delivery.storage_error', '投递记录删除失败：' + String((e && e.message) || e));
      }
    },
  };
}

export const DELIVERY = Object.freeze({
  DELIVERY_STATES,
  DELIVERY_FORMS,
  DELIVERY_TRANSITIONS,
  transition,
  resolveTarget,
  mapDecisionToState,
  isTerminal,
  needsReconcile,
  createDeliveryStore,
});

// ---------------- feed 接线：feed 卡片四态 decision → 九态投递状态（B1b #51 九态投递映射） ----------------
// 纯函数（无副作用）。输入 {verdict, suppressed}：
//   verdict 为四态 give_now / give_brief / later / skip（兼容 J 层 keep / reform / defer / drop 口径，由调用方按需归一）；
//   suppressed 为屏蔽链压住标记（卡片级）。
// 映射（feed 端点呈现口径）：give_now→push / give_brief→pending / later→deferred_dnd /
//   skip 或 suppressed→suppressed / 无 judgment→unknown。
const FEED_J_VERDICT = Object.freeze({ keep: 'give_now', reform: 'give_brief', defer: 'later', drop: 'skip' });

export function feedToDeliveryState(input) {
  const j = input && typeof input === 'object' ? input : {};
  const raw = j.verdict === undefined || j.verdict === null
    ? (j.decision === undefined || j.decision === null ? '' : String(j.decision))
    : String(j.verdict);
  const verdict = FEED_J_VERDICT[raw] || raw;
  const suppressed = j.suppressed === true;
  if (suppressed) return 'suppressed';
  // J1（cc 2026-12-06）：skip 有两种来源，Today 口径区分（orig-L5 §16-17：drop 不给→no_delivery；suppressed 专指屏蔽/禁提压住）。
  // 用户自己的忽略/不感兴趣/静音/主题屏蔽/反馈降档（judgment.code = user_* / suppressed / feedback_*）→ suppressed；
  // 判断层自己判「不值得给」（低价值、重复、过期等）→ no_delivery。没给 code 的旧调用方保持原口径。
  if (verdict === 'skip') {
    const code = typeof j.code === 'string' ? j.code : '';
    return !code || /^(?:user_|suppress|feedback_|muted)/i.test(code) ? 'suppressed' : 'no_delivery';
  }
  if (verdict === 'give_now') return 'push';
  if (verdict === 'give_brief') return 'pending';
  if (verdict === 'later') return 'deferred_dnd';
  return 'unknown';
}
