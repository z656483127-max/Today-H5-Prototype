// suppression.js — B1b #62 屏蔽机制链条（规则版，OWN）
//
// 概念依据：B1 §6b.1「屏蔽的机制链条」四步（B1:464-467）：
//   1 观测（挂断/频繁拒接 → 被动记录）2 标记（打上疑似低价值）3 拦截（下次同类直接挡在外面）
//   4 可查可改（保留可查看、可编辑）——「它替我挡，但不能替我决定永远挡」。
//
// 本模块只做规则版机制：
//   - suppression rule 表：{ id, actor, scope:'task'|'theme'|'global', taskId?, topic?, reason, ttlMs, createdAt, expiresAt, revokedAt }
//     · scope=task：只挡指定 taskId；scope=theme：挡同主题；scope=global：挡全部（可带 topic 限定）
//     · ttl 强制有上限（默认 7 天、最多 30 天）——屏蔽不得变成"永久决定"；revokedAt 支持撤回/可查可改
//   - checkSuppression(rules, target)：task > theme > global 优先级匹配，返回命中规则与撤回入口
//   - applySuppressionChain(items, rules)：把候选逐条过链（观测→标记→拦截→可查可改），只标注、不改原对象，
//     被挡条目仍保留 viewable/revocable（第 4 步，不静默删除）
//   - createSuppressionStore：JSON 域规则表（actor 级），供端点建/撤/改；迁移 017 为 SQLite 预留（与 014 同模式）
//
// 诚实口径：规则版演示（不推断"拒接形态"心理结构，B1:472-474 需真实数据）；不冒充 user_state。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const SUPPRESSION_SCOPES = Object.freeze(['task', 'theme', 'global']);
export const SUPPRESSION_STORE_VERSION = 1;
export const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7d
export const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30d：不允许"永久屏蔽"

const REASON_MAX = 200;
const TOPIC_MAX = 120;

function fail(code, message, extra = {}) {
  return { ok: false, error: { code, message, ...extra } };
}
function str(v) { return typeof v === 'string' ? v.trim() : ''; }

/** 校验并规范化一条规则输入；非法返回 {ok:false,error}。 */
export function normalizeRule(input, { actor, now = Date.now, ttlDefault = DEFAULT_TTL_MS } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('suppression.invalid_input', '规则必须是对象');
  const scope = str(input.scope) || 'theme';
  if (!SUPPRESSION_SCOPES.includes(scope)) return fail('suppression.invalid_input', 'scope 仅支持 ' + SUPPRESSION_SCOPES.join('/'));
  const reason = str(input.reason);
  if (!reason) return fail('suppression.invalid_input', '必须给出屏蔽理由（为什么不给）');
  if (reason.length > REASON_MAX) return fail('suppression.invalid_input', '理由过长（最多 ' + REASON_MAX + ' 字）');
  const topic = str(input.topic);
  if (topic.length > TOPIC_MAX) return fail('suppression.invalid_input', 'topic 过长（最多 ' + TOPIC_MAX + ' 字）');
  const taskId = str(input.taskId);
  if (scope === 'task' && !taskId) return fail('suppression.invalid_input', 'scope=task 需要 taskId');
  if (scope === 'theme' && !topic) return fail('suppression.invalid_input', 'scope=theme 需要 topic');
  let ttlMs = input.ttlMs === undefined || input.ttlMs === null ? ttlDefault : Number(input.ttlMs);
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return fail('suppression.invalid_input', 'ttlMs 必须是正数（毫秒）');
  if (ttlMs > MAX_TTL_MS) return fail('suppression.invalid_input', 'ttlMs 超过上限 30 天：屏蔽不能永久（可撤回但必须有期）');
  const nowMs = typeof now === 'function' ? now() : now;
  const id = str(input.id) || 'sup-' + randomUUID().slice(0, 12);
  return {
    ok: true,
    rule: {
      id,
      actor,
      scope,
      taskId: scope === 'task' ? taskId : null,
      topic: scope === 'global' ? (topic || null) : topic,
      reason,
      ttlMs,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
      revokedAt: null,
    },
  };
}

export function isRuleActive(rule, now = Date.now) {
  if (!rule || rule.revokedAt) return false;
  const nowMs = typeof now === 'function' ? now() : now;
  const exp = new Date(rule.expiresAt).getTime();
  return Number.isFinite(exp) && exp > nowMs;
}

export function ruleRevocable(rule) {
  return { kind: 'suppression', id: rule.id, method: 'DELETE', path: '/api/tomorrow/suppression/' + encodeURIComponent(rule.id), note: '撤回该屏蔽规则（保留记录，可查可改）' };
}

function matches(rule, target) {
  if (rule.scope === 'task') return rule.taskId === target.taskId;
  if (rule.scope === 'theme') return Boolean(rule.topic) && (rule.topic === target.theme || rule.topic === target.topic);
  if (rule.scope === 'global') return !rule.topic || rule.topic === target.theme || rule.topic === target.topic;
  return false;
}

/**
 * 屏蔽检查（第 3 步拦截）：规则优先级 task > theme > global；只认未撤回未过期规则。
 * @returns {ok:true, blocked, rule, reason, scope, ruleId, expiresAt, revocable}
 */
export function checkSuppression(rules, target, { now = Date.now } = {}) {
  const list = Array.isArray(rules) ? rules : [];
  const t = target && typeof target === 'object' ? target : {};
  const active = list.filter((r) => isRuleActive(r, now) && matches(r, { taskId: t.taskId || t.id || null, theme: t.theme || null, topic: t.topic || null }));
  const byScope = (s) => active.find((r) => r.scope === s) || null;
  const hit = byScope('task') || byScope('theme') || byScope('global');
  if (!hit) return { ok: true, blocked: false, rule: null, reason: null, scope: null, ruleId: null, expiresAt: null, revocable: null };
  return {
    ok: true,
    blocked: true,
    rule: hit,
    reason: hit.reason,
    scope: hit.scope,
    ruleId: hit.id,
    expiresAt: hit.expiresAt,
    revocable: ruleRevocable(hit),
  };
}

/**
 * 屏蔽链（四步，纯函数）：观测(observed) → 标记(marked) → 拦截(blocked) → 可查可改(viewable/revocable)。
 * 只返回带标注的新对象（不修改入参）；被挡条目仍保留可查看入口，不静默删除。
 */
export function applySuppressionChain(items, rules, { now = Date.now } = {}) {
  const list = Array.isArray(items) ? items : [];
  const out = [];
  const chain = { observed: list.length, marked: 0, blocked: 0, viewable: 0 };
  for (const item of list) {
    if (!item || typeof item !== 'object') { out.push(item); continue; }
    const target = { id: item.id, taskId: item.taskId || item.id || null, theme: item.theme || null, topic: item.topic || null };
    const chk = checkSuppression(rules, target, { now });
    if (!chk.blocked) { out.push({ ...item }); continue; }
    chain.marked += 1;
    chain.blocked += 1;
    chain.viewable += 1;
    out.push({
      ...item,
      suppressed: true,
      state: 'suppressed',
      deliveryState: 'suppressed',
      reason: [str(item.reason), '屏蔽链：' + chk.reason].filter(Boolean).join('；'),
      suppression: { ruleId: chk.ruleId, scope: chk.scope, reason: chk.reason, expiresAt: chk.expiresAt, revocable: chk.revocable },
      chainStep: 3,
    });
  }
  return { ok: true, items: out, chain };
}

// ---------------- 规则表 JSON 域（迁移 017_suppression_rules.sql 预留 SQLite 统一落库） ----------------
export function suppressionStatePath(env = process.env) {
  return env.TOMORROW_SUPPRESSION_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'suppression-rules.json');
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

export function createSuppressionStore({ filePath = suppressionStatePath(), now = Date.now } = {}) {
  const ts = () => (typeof now === 'function' ? now() : now);
  const read = () => {
    if (!fs.existsSync(filePath)) return { version: SUPPRESSION_STORE_VERSION, rules: [] };
    const s = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!s || s.version !== SUPPRESSION_STORE_VERSION || !Array.isArray(s.rules)) throw new Error('invalid suppression store');
    for (const r of s.rules) {
      if (!r || typeof r.id !== 'string' || typeof r.actor !== 'string' || !SUPPRESSION_SCOPES.includes(r.scope) || typeof r.reason !== 'string') throw new Error('invalid suppression rule');
    }
    return s;
  };
  const write = (s) => { atomicWrite(filePath, s); return { ok: true }; };
  return {
    filePath,
    create(input) {
      const n = normalizeRule(input, { actor: input && input.actor, now: ts() });
      if (!n.ok) return n;
      try {
        return withWriteLock(filePath, () => {
          const s = read();
          if (s.rules.some((r) => r.id === n.rule.id)) return fail('suppression.conflict', '规则 ID 已存在');
          s.rules.push(n.rule);
          write(s);
          return { ok: true, rule: n.rule, active: isRuleActive(n.rule, ts()) };
        });
      } catch (e) {
        return fail('suppression.storage_error', '规则写入失败：' + String((e && e.message) || e));
      }
    },
    list(actor, { includeRevoked = true } = {}) {
      const s = read();
      const rules = s.rules.filter((r) => r.actor === actor).filter((r) => includeRevoked || isRuleActive(r, ts()));
      return { rules, active: rules.filter((r) => isRuleActive(r, ts())) };
    },
    get(actor, id) {
      const s = read();
      return s.rules.find((r) => r.actor === actor && r.id === id) || null;
    },
    revoke(actor, id) {
      try {
        return withWriteLock(filePath, () => {
          const s = read();
          const r = s.rules.find((x) => x.actor === actor && x.id === id);
          if (!r) return fail('suppression.not_found', '屏蔽规则不存在');
          if (r.revokedAt) return { ok: true, rule: r, alreadyRevoked: true };
          r.revokedAt = new Date(ts()).toISOString();
          write(s);
          return { ok: true, rule: r, revoked: true };
        });
      } catch (e) {
        return fail('suppression.storage_error', '规则撤回失败：' + String((e && e.message) || e));
      }
    },
    update(actor, id, patch = {}) {
      try {
        return withWriteLock(filePath, () => {
          const s = read();
          const r = s.rules.find((x) => x.actor === actor && x.id === id);
          if (!r) return fail('suppression.not_found', '屏蔽规则不存在');
          if (r.revokedAt) return fail('suppression.revoked', '已撤回的规则不可编辑');
          const reason = patch.reason === undefined ? r.reason : str(patch.reason);
          if (!reason || reason.length > REASON_MAX) return fail('suppression.invalid_input', '理由无效');
          let expiresAt = r.expiresAt;
          if (patch.ttlMs !== undefined) {
            const ttl = Number(patch.ttlMs);
            if (!Number.isFinite(ttl) || ttl <= 0 || ttl > MAX_TTL_MS) return fail('suppression.invalid_input', 'ttlMs 必须是 (0,30d] 内的毫秒数');
            expiresAt = new Date(ts() + ttl).toISOString();
            r.ttlMs = ttl;
          }
          r.reason = reason;
          r.expiresAt = expiresAt;
          r.updatedAt = new Date(ts()).toISOString();
          write(s);
          return { ok: true, rule: r };
        });
      } catch (e) {
        return fail('suppression.storage_error', '规则修改失败：' + String((e && e.message) || e));
      }
    },
  };
}

export const SUPPRESSION = Object.freeze({
  SUPPRESSION_SCOPES,
  normalizeRule,
  isRuleActive,
  ruleRevocable,
  checkSuppression,
  applySuppressionChain,
  createSuppressionStore,
});
