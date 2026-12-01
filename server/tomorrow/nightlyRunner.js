// Nightly execution has one commit point: memory facts, histories and committed run
// receipts are atomically replaced together. The separate runs file is a prepared
// journal only; its presence never proves that a memory write succeeded.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { persistStateAtomic } from './feedback.js';
import { appendMemoryVersion, currentAffirmedFacts, validateMemoryHistories } from './memory.js';
import { nightlyRebuildPlan, MAX_PER_TOPIC } from './nightlyRebuild.js';

const WINDOWS = ['morning', 'evening', 'night'];
const validText = value => typeof value === 'string' && !!value.trim();
const fail = (code, message) => ({ ok: false, code: 'nightly.' + code, message });
const copy = value => structuredClone(value);
const byId = rows => [...rows].sort((a, b) => a.factId.localeCompare(b.factId));
const sameRows = (left, right) => isDeepStrictEqual(byId(left), byId(right));
const owned = (state, actor) => state.facts.filter(fact => fact.actor === actor);
const histories = (state, actor) => (state.histories || []).filter(row => row.actor === actor);

function paths() {
  const memory = path.resolve(process.env.TOMORROW_MEMORY_PATH ||
    path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'memory.json'));
  const journal = path.resolve(process.env.TOMORROW_NIGHTLY_RUNS_PATH || path.join(path.dirname(memory), 'nightly-runs.json'));
  const names = [memory, memory + '.lock', journal, journal + '.lock'].map(name =>
    process.platform === 'win32' ? name.toLowerCase() : name);
  if (new Set(names).size !== names.length) throw new Error('记忆与运行日志路径不能重叠');
  return { memory, journal };
}

function readJson(file, empty) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return empty(); throw error; }
}

function validFact(fact) {
  return fact && validText(fact.factId) && validText(fact.actor) && typeof fact.text === 'string' &&
    Number.isInteger(fact.version) && fact.version > 0;
}

function validateHistoryImage(facts, rows) {
  validateMemoryHistories({ histories: rows });
  for (const row of rows || []) {
    const fact = facts.find(item => item.actor === row.actor && item.factId === row.factId);
    const tail = row.versions.at(-1);
    if (!fact || !tail || tail.version !== fact.version || tail.text !== fact.text || tail.title !== fact.title) {
      throw new Error('记忆与版本历史镜像不一致');
    }
  }
}

function readMemory(file) {
  const state = readJson(file, () => ({ version: 1, facts: [] }));
  if (state?.version !== 1 || !Array.isArray(state.facts) || state.facts.some(fact => !validFact(fact)) ||
    new Set(state.facts.map(fact => fact.factId)).size !== state.facts.length ||
    (state.histories !== undefined && (!Array.isArray(state.histories) || state.histories.some(row =>
      !validText(row?.actor) || !validText(row?.factId) || !Array.isArray(row?.versions))))) {
    throw new Error('记忆存储格式无效');
  }
  if (state.nightlyRuns !== undefined && (!Array.isArray(state.nightlyRuns) || state.nightlyRuns.some(row =>
    !validText(row?.actor) || !validText(row?.key) || !validText(row?.run?.id) || !validText(row?.run?.rollbackToken) ||
    !['committed', 'rolled_back'].includes(row.status) || !Array.isArray(row.before) || !Array.isArray(row.after) ||
    [...row.before, ...row.after].some(fact => !validFact(fact) || fact.actor !== row.actor) ||
    !Array.isArray(row.beforeHistories) || !Array.isArray(row.afterHistories) ||
    [...row.beforeHistories, ...row.afterHistories].some(item => item?.actor !== row.actor || !validText(item?.factId))))) {
    throw new Error('夜间运行回执格式无效');
  }
  validateHistoryImage(state.facts, state.histories);
  for (const row of state.nightlyRuns || []) {
    validateHistoryImage(row.before, row.beforeHistories);
    validateHistoryImage(row.after, row.afterHistories);
  }
  return state;
}

function readJournal(file) {
  const state = readJson(file, () => ({ version: 1, prepared: [] }));
  if (state?.version !== 1 || !Array.isArray(state.prepared) || state.prepared.some(row =>
    !validText(row?.id) || !validText(row?.actor) || !validText(row?.rollbackToken) || !validText(row?.key))) {
    throw new Error('夜间运行日志格式无效');
  }
  return state;
}

// Match createMemoryStore's O_EXCL lock protocol, including its empty lock files.
// Never steal a lock based on age; a busy memory writer must cause fail-closed.
function locked(files, callback) {
  const held = [];
  try {
    for (const file of files) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const lock = file + '.lock';
      const fd = fs.openSync(lock, 'wx');
      held.push({ fd, lock });
    }
    return callback();
  } catch (error) {
    return fail('storage_error', error.code === 'EEXIST' ? '记忆或运行日志正在修改，请稍后重试' : '夜间存储失败：' + error.message);
  } finally {
    for (const { fd, lock } of held.reverse()) {
      try { fs.closeSync(fd); } catch {}
      try { fs.unlinkSync(lock); } catch {}
    }
  }
}

function atomic(file, state) {
  const result = persistStateAtomic(file, state);
  if (!result.ok) throw new Error(result.message || '原子写入失败');
}

function inWindow(now, window) {
  const hour = new Date(now).getHours();
  return window === 'morning' ? hour >= 6 && hour < 12 :
    window === 'evening' ? hour >= 18 && hour < 22 : hour >= 22 || hour < 6;
}

function compatible(first, extra) {
  const keys = ['scope', 'theme', 'taskId'];
  return ![first.certainty, extra.certainty].includes('denied') &&
    (first.certainty || 'stated') === (extra.certainty || 'stated') &&
    (first.subject || 'self') === (extra.subject || 'self') &&
    (first.type || 'fact') === (extra.type || 'fact') && keys.every(key => first[key] === extra[key]);
}

function executePlan(state, actor, now, plan) {
  const before = owned(state, actor);
  const expire = new Set(plan.expire), compress = new Set(plan.compress), refresh = new Set(plan.refresh);
  if (before.some(fact => fact.certainty === 'denied' && (expire.has(fact.factId) || compress.has(fact.factId)))) {
    return fail('unsafe_plan', '计划会移除否定依据，需先由用户明确纠正，未执行');
  }
  const next = new Map(before.map(fact => [fact.factId, copy(fact)]));
  const affirmedIds = new Set(currentAffirmedFacts(before).map(fact => fact.factId));
  const changed = new Map();
  const groups = new Map();
  for (const fact of before) {
    const topic = String(fact.theme || fact.domain || '').trim();
    if (topic) { if (!groups.has(topic)) groups.set(topic, []); groups.get(topic).push(fact); }
    if (refresh.has(fact.factId) && !expire.has(fact.factId) && !compress.has(fact.factId)) {
      next.get(fact.factId).lastRefreshedAt = now;
      changed.set(fact.factId, 'nightly_refresh');
    }
  }
  for (const group of groups.values()) {
    if (group.length <= MAX_PER_TOPIC) continue;
    const first = group[0];
    for (const extra of group.slice(MAX_PER_TOPIC)) {
      // Expired text must not be copied into a fresh fact and thereby revived.
      if (expire.has(extra.factId)) continue;
      if (expire.has(first.factId) || !affirmedIds.has(first.factId) || !affirmedIds.has(extra.factId) || !compatible(first, extra)) {
        return fail('unsafe_plan', '压缩依据的归属、有效期或事实性质不一致，需人工核对，未执行');
      }
      const target = next.get(first.factId);
      const merged = target.text + '；' + extra.text;
      if (merged.length > 1000) return fail('unsafe_plan', '压缩后正文超过记忆长度上限，未截断原文，未执行');
      target.text = merged;
      changed.set(first.factId, 'nightly_compress');
    }
  }
  const removed = new Set([...expire, ...compress]);
  const built = [];
  for (const [factId, op] of changed) {
    if (removed.has(factId)) continue;
    const fact = next.get(factId), previous = before.find(row => row.factId === factId);
    fact.version = previous.version + 1;
    const stamp = Math.max(now, Date.parse(previous.updatedAt || previous.createdAt) || now);
    fact.updatedAt = new Date(stamp).toISOString();
    appendMemoryVersion(state, fact, op, previous);
    built.push({ factId });
  }
  state.facts = state.facts.flatMap(fact => fact.actor !== actor ? [fact] : removed.has(fact.factId) ? [] : [next.get(fact.factId)]);
  if (state.histories) state.histories = state.histories.filter(row => row.actor !== actor || !removed.has(row.factId));
  return { ok: true, built };
}

export function runNightlyReflection(input = {}) {
  const { actor, now, window } = input || {};
  if (!validText(actor)) return fail('invalid_actor', '需要有效账号');
  if (!WINDOWS.includes(window)) return fail('invalid_window', '需要 morning、evening 或 night 时间窗');
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) return fail('invalid_input', 'now 必须是有效毫秒时间戳');
  if (!inWindow(now, window)) return fail('out_of_window', '当前不在指定反思时间窗内，未执行');
  try {
    const { memory, journal } = paths();
    return locked([memory, journal], () => {
      const state = readMemory(memory), log = readJournal(journal);
      const key = JSON.stringify([actor, now, window]);
      const previous = (state.nightlyRuns || []).find(row => row.key === key);
      if (previous) return { ok: true, run: { ...copy(previous.run), built: [] }, duplicate: true };
      const before = copy(owned(state, actor)), beforeHistories = copy(histories(state, actor));
      const plan = nightlyRebuildPlan({ facts: before, now });
      const result = executePlan(state, actor, now, plan);
      if (!result.ok) return result;
      const run = { id: 'nightly-' + randomUUID(), window, startedAt: now, finishedAt: now,
        built: result.built, rollbackToken: 'rollback-' + randomUUID() };
      const record = { actor, key, status: 'committed', run, before, beforeHistories,
        after: copy(owned(state, actor)), afterHistories: copy(histories(state, actor)) };
      log.prepared.push({ actor, key, id: run.id, rollbackToken: run.rollbackToken, preparedAt: now });
      atomic(journal, log);
      state.nightlyRuns = [...(state.nightlyRuns || []), record];
      atomic(memory, state);
      return { ok: true, run: copy(run) };
    });
  } catch (error) { return fail('storage_error', '夜间存储失败：' + error.message); }
}

export function rollbackNightly(input = {}) {
  const { actor, rollbackToken } = input || {};
  if (!validText(actor)) return fail('invalid_actor', '需要有效账号');
  if (!validText(rollbackToken)) return fail('rollback_not_found', '没有找到有效回滚记录');
  try {
    const { memory, journal } = paths();
    return locked([memory, journal], () => {
      const state = readMemory(memory), log = readJournal(journal);
      const record = (state.nightlyRuns || []).find(row => row.run.rollbackToken === rollbackToken);
      if (!record || record.status !== 'committed') return fail('rollback_not_found', '没有找到有效回滚记录');
      if (record.actor !== actor) return fail('rollback_forbidden', '不能回滚其他账号的记忆');
      if (!log.prepared.some(row => row.actor === actor && row.id === record.run.id && row.rollbackToken === rollbackToken)) {
        return fail('storage_error', '回滚日志与提交回执不一致，未恢复任何事实');
      }
      if (!sameRows(owned(state, actor), record.after) || !sameRows(histories(state, actor), record.afterHistories)) {
        return fail('rollback_conflict', '运行后记忆已被修改或删除，不能覆盖用户的新决定');
      }
      const beforeIds = new Map(record.before.map(fact => [fact.factId, fact]));
      const afterIds = new Map(record.after.map(fact => [fact.factId, fact]));
      const reverted = [...new Set([...beforeIds.keys(), ...afterIds.keys()])]
        .filter(id => !isDeepStrictEqual(beforeIds.get(id), afterIds.get(id))).length;
      state.facts = [...state.facts.filter(fact => fact.actor !== actor), ...copy(record.before)];
      if (state.histories || record.beforeHistories.length) {
        state.histories = [...(state.histories || []).filter(row => row.actor !== actor), ...copy(record.beforeHistories)];
      }
      record.status = 'rolled_back';
      atomic(memory, state);
      return { ok: true, reverted };
    });
  } catch (error) { return fail('storage_error', '夜间回滚存储失败：' + error.message); }
}
