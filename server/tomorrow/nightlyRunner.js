import { evaluateCondition } from './conditionEngine.js';
// Nightly execution has one commit point: memory facts, histories and committed run
// receipts are atomically replaced together. The separate runs file is a prepared
// journal only; its presence never proves that a memory write succeeded.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { persistStateAtomic } from './feedback.js';
import { withFileLock } from './fileLock.js';
import { appendMemoryVersion, currentAffirmedFacts, memoryEvidenceAt, renderMemoryMarkdown, validateMemoryHistories } from './memory.js';
// E0 第 2 批（2026-12-11）：夜间整理不再自己开文件读写 memory.json，改走同一个存储后端——
// 「事实 + 版本史 + 回执」在 sqlite 模式下是一个事务提交，dual 下先写 JSON（真相）再对齐库。
import { createMemoryBackend, memoryPath } from './memory/backend.js';
import { nightlyRebuildPlan, MAX_PER_TOPIC } from './nightlyRebuild.js';

import { buildNightlyInference } from './readModels/nightlyEvidence.js';
import { checkMemoryWrite } from './memory/writePermission.js';
// L2 关系时效：夜间维护也是「写关系失效」的入口（到期收口 / 同类唯一配偶称谓去重），不掉在抽取入口一处。
import { createRelationStore } from './relationGraph.js';

const WINDOWS = ['morning', 'evening', 'night'];
const validText = value => typeof value === 'string' && !!value.trim();
const fail = (code, message) => ({ ok: false, code: 'nightly.' + code, message });
const copy = value => structuredClone(value);
const byId = rows => [...rows].sort((a, b) => a.factId.localeCompare(b.factId));
const sameRows = (left, right) => isDeepStrictEqual(byId(left), byId(right));
const owned = (state, actor) => state.facts.filter(fact => fact.actor === actor);
const histories = (state, actor) => (state.histories || []).filter(row => row.actor === actor);
const imageHash = (facts, history) => createHash('sha256').update(JSON.stringify([facts, history])).digest('hex');

// Save only changed rows. Their original positions preserve the order used by
// next night's topic compression, even when a source disappeared entirely.
function positions(rows, ids) {
  return rows.flatMap((row, i) => ids.has(row.factId) ? [i] : []);
}

function restoreRows(current, touched, previous, indices) {
  const unchanged = current.filter(row => !touched.has(row.factId));
  if (indices.length !== previous.length || indices.some((n, i) =>
    !Number.isSafeInteger(n) || n < 0 || n >= unchanged.length + previous.length || (i && n <= indices[i - 1]))) {
    throw new Error('夜间回滚位置镜像无效');
  }
  let old = 0, kept = 0;
  return Array.from({ length: unchanged.length + previous.length }, (_, i) =>
    indices[old] === i ? previous[old++] : unchanged[kept++]);
}

function paths() {
  const memory = path.resolve(memoryPath());
  const journal = path.resolve(process.env.TOMORROW_NIGHTLY_RUNS_PATH || path.join(path.dirname(memory), 'nightly-runs.json'));
  const names = [memory, journal].flatMap(file => [file, file + '.lock', file + '.lock.reclaim']).map(name =>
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
  validateMemoryHistories({ histories: rows }, new Map(facts.map(fact => [fact.factId, fact])));
}

function readMemory(backend) {
  const state = backend.read();
  if (state?.version !== 1 || !Array.isArray(state.facts) || state.facts.some(fact => !validFact(fact)) ||
    new Set(state.facts.map(fact => fact.factId)).size !== state.facts.length ||
    (state.histories !== undefined && (!Array.isArray(state.histories) || state.histories.some(row =>
      !validText(row?.actor) || !validText(row?.factId) || !Array.isArray(row?.versions))))) {
    throw new Error('记忆存储格式无效');
  }
  if (state.nightlyRuns !== undefined && (!Array.isArray(state.nightlyRuns) || state.nightlyRuns.some(row =>
    !validText(row?.actor) || !validText(row?.key) || !validText(row?.run?.id) || !validText(row?.run?.rollbackToken) ||
    !['committed', 'rolled_back', 'invalidated'].includes(row.status) || !Array.isArray(row.before) || !Array.isArray(row.after) ||
    [...row.before, ...row.after].some(fact => !validFact(fact) || fact.actor !== row.actor) ||
    !Array.isArray(row.beforeHistories) || !Array.isArray(row.afterHistories) ||
    [...row.beforeHistories, ...row.afterHistories].some(item => item?.actor !== row.actor || !validText(item?.factId))))) {
    throw new Error('夜间运行回执格式无效');
  }
  validateHistoryImage(state.facts, state.histories);
  for (const row of state.nightlyRuns || []) {
    validateHistoryImage(row.before, row.beforeHistories);
    validateHistoryImage(row.after, row.afterHistories);
    if (row.delta !== undefined && (!/^[0-9a-f]{64}$/.test(row.delta?.beforeHash) ||
      !/^[0-9a-f]{64}$/.test(row.delta?.afterHash) || !Array.isArray(row.delta?.factPositions) ||
      !Array.isArray(row.delta?.historyPositions))) throw new Error('夜间增量回执格式无效');
  }
  return state;
}

function hasPrepared(log, record) {
  return log.prepared.some(row => row.actor === record.actor && row.key === record.key &&
    row.id === record.run.id && row.rollbackToken === record.run.rollbackToken);
}

function readJournal(file) {
  const state = readJson(file, () => ({ version: 1, prepared: [] }));
  if (state?.version !== 1 || !Array.isArray(state.prepared) || state.prepared.some(row =>
    !validText(row?.id) || !validText(row?.actor) || !validText(row?.rollbackToken) || !validText(row?.key))) {
    throw new Error('夜间运行日志格式无效');
  }
  return state;
}

// Both writers take the memory lock first. Only a positively dead owner is reclaimable.
function locked(backend, journal, callback) {
  try {
    return backend.lock(() => withFileLock(journal, callback));
  } catch (error) {
    return fail('storage_error', error.code === 'EEXIST' ? '记忆或运行日志正在修改，请稍后重试' : '夜间存储失败：' + error.message);
  }
}

function atomic(file, state) {
  const result = persistStateAtomic(file, state);
  if (!result.ok) throw new Error(result.message || '原子写入失败');
}

function inWindow(now, window) {
  return evaluateCondition({ actor: 'scheduler', condition: 'nightly.' + window, now }).satisfied;
}

function compatible(first, extra) {
  const keys = ['scope', 'theme', 'taskId'];
  return ![first.certainty, extra.certainty].includes('denied') &&
    (first.certainty || 'stated') === (extra.certainty || 'stated') &&
    (first.subject || 'self') === (extra.subject || 'self') &&
    (first.source ?? null) === (extra.source ?? null) && (first.domain ?? null) === (extra.domain ?? null) &&
    (first.provenance || 'user_statement') === (extra.provenance || 'user_statement') &&
    (first.expiresAt ?? null) === (extra.expiresAt ?? null) &&
    (first.type || 'fact') === (extra.type || 'fact') && keys.every(key => first[key] === extra[key]);
}

// 夜间执行（cc 2026-12-06 按 Today 原版机制改）：build_up_memory 是独立任务、分组处理、缺失诚实标记（truncated），
// 不因一处数据不齐就整夜停摆。此前任一组「确认 / 随口说」混在一起、或某条否定事实到期，整轮 unsafe_plan →
// 刷新、过期、推断全停，而且每晚都停。现在：不安全的那一组 / 那一条原样跳过（不合并、不删、不洗白否定依据），
// 记进 skipped 并标 truncated，其余照常执行。安全底线不变：否定事实永不被移除或并入，过期正文不复活，
// 不同归属 / 来源 / 有效期 / 确定度不互相合并，超长不截断原文。
function executePlan(state, actor, now, plan) {
  const before = owned(state, actor);
  const skipped = [];
  const deniedIds = new Set(before.filter(fact => fact.certainty === 'denied').map(fact => fact.factId));
  const expire = new Set(plan.expire.filter(id => !deniedIds.has(id)));
  for (const id of plan.expire) if (deniedIds.has(id)) skipped.push({ factId: id, reason: 'denied_kept' });
  const refresh = new Set(plan.refresh);
  const compress = new Set();
  const next = new Map(before.map(fact => [fact.factId, copy(fact)]));
  const affirmedIds = new Set(currentAffirmedFacts(before).map(fact => fact.factId));
  const changed = new Map();
  const groups = new Map();
  for (const fact of before) {
    const topic = String(fact.theme || fact.domain || '').trim();
    if (topic) { if (!groups.has(topic)) groups.set(topic, []); groups.get(topic).push(fact); }
  }
  const planned = new Set(plan.compress);
  for (const [topic, group] of groups) {
    if (group.length <= MAX_PER_TOPIC) continue;
    const first = group[0];
    // Expired text must not be copied into a fresh fact and thereby revived.
    const extras = group.slice(MAX_PER_TOPIC).filter(extra => planned.has(extra.factId) && !expire.has(extra.factId));
    if (!extras.length) continue;
    const unsafe = group.some(fact => deniedIds.has(fact.factId)) || expire.has(first.factId) || !affirmedIds.has(first.factId) ||
      extras.some(extra => !affirmedIds.has(extra.factId) || !compatible(first, extra));
    const merged = [first.text, ...extras.map(extra => extra.text)].join('；');
    if (unsafe || merged.length > 1000) {
      skipped.push({ topic, reason: unsafe ? 'incompatible_group' : 'merged_too_long', factIds: extras.map(extra => extra.factId) });
      continue;
    }
    const target = next.get(first.factId);
    let evidenceAt = memoryEvidenceAt(state, first);
    for (const extra of extras) {
      if (evidenceAt !== memoryEvidenceAt(state, extra)) evidenceAt = null;
      compress.add(extra.factId);
    }
    target.text = merged;
    target.evidenceAt = evidenceAt;
    changed.set(first.factId, 'nightly_compress');
  }
  for (const fact of before) {
    if (refresh.has(fact.factId) && changed.get(fact.factId) === 'nightly_compress') next.get(fact.factId).lastRefreshedAt = now;
    if (refresh.has(fact.factId) && !expire.has(fact.factId) && !compress.has(fact.factId) && !changed.has(fact.factId)) {
      next.get(fact.factId).lastRefreshedAt = now;
      next.get(fact.factId).evidenceAt = memoryEvidenceAt(state, fact);
      changed.set(fact.factId, 'nightly_refresh');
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
  return { ok: true, built, skipped, expired: [...expire], compressed: [...compress] };
}

export function runNightlyReflection(input = {}) {
  const { actor, now, window } = input || {};
  if (!validText(actor)) return fail('invalid_actor', '需要有效账号');
  if (!WINDOWS.includes(window)) return fail('invalid_window', '需要 morning、evening 或 night 时间窗');
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) return fail('invalid_input', 'now 必须是有效毫秒时间戳');
  if (!inWindow(now, window)) return fail('out_of_window', '当前不在指定反思时间窗内，未执行');
  try {
    const { memory, journal } = paths();
    const backend = createMemoryBackend({ filePath: memory });
    return locked(backend, journal, () => {
      const state = readMemory(backend), log = readJournal(journal);
      const key = JSON.stringify([actor, now, window]);
      const previous = (state.nightlyRuns || []).find(row => row.key === key);
      if (previous) {
        if (previous.status === 'rolled_back') return fail('run_rolled_back', '此次运行已回滚，重试不会重新执行');
        if (previous.status === 'invalidated') return fail('run_invalidated', '用户已删除此次运行涉及的记忆，重试不会重新执行');
        if (!hasPrepared(log, previous)) return fail('storage_error', '运行日志与提交回执不一致');
        return { ok: true, run: { ...copy(previous.run), built: [] }, duplicate: true };
      }
      const before = owned(state, actor), beforeHistories = histories(state, actor);
      const plan = nightlyRebuildPlan({ facts: before, now });
      const result = executePlan(state, actor, now, plan);
      if (!result.ok) return result;
      const inference = buildNightlyInference({ state, actor, now });
      if (inference) {
        // U8 记忆写入方权限矩阵：夜间整理不经 store.save（派生记录原子替换），权限仍在同一张表上判——
        // nightly 只许产「我猜的」（certainty=inferred + provenance=nightly_inference + 主体本人 + 全局）。
        const gate = checkMemoryWrite('nightly', {
          intent: 'derive',
          fact: { scope: inference.scope, subject: inference.subject, certainty: inference.certainty, type: inference.type, provenance: inference.provenance },
        });
        if (!gate.ok) return fail('writer_forbidden', gate.message);
        appendMemoryVersion(state, inference, 'nightly_infer');
        state.facts.push(inference);
        result.built.push({ factId: inference.factId });
      }
      // M2（cc 2026-12-06）：对齐 Today build_up_memory —— 记忆构建是独立任务，回执带可追溯元数据：
      // taskType + 本次处理量 + 构建后记忆 Markdown 快照的 sha256（同一份事实可复算，exportedAt 固定为 now）。
      const afterFacts = owned(state, actor);
      const build = { taskType: 'build_up_memory', factsSeen: before.length, expired: result.expired.length,
        compressed: result.compressed.length, refreshed: plan.refresh.length, inferred: inference ? 1 : 0,
        truncated: result.skipped.length > 0, skipped: result.skipped,
        memorySha256: createHash('sha256').update(renderMemoryMarkdown(afterFacts, { actor, exportedAt: new Date(now).toISOString() })).digest('hex') };
      const run = { id: 'nightly-' + randomUUID(), window, startedAt: now, finishedAt: now,
        built: result.built, rollbackToken: 'rollback-' + randomUUID(), build };
      const touched = new Set([...result.expired, ...result.compressed, ...run.built.map(row => row.factId)]);
      const after = owned(state, actor), afterHistories = histories(state, actor);
      const changed = row => touched.has(row.factId);
      const record = { actor, key, status: 'committed', run, ...(inference ? { inferenceId: inference.factId } : {}),
        before: before.filter(changed), beforeHistories: beforeHistories.filter(changed),
        after: after.filter(changed), afterHistories: afterHistories.filter(changed),
        delta: { beforeHash: imageHash(before, beforeHistories), afterHash: imageHash(after, afterHistories),
          factPositions: positions(before, touched), historyPositions: positions(beforeHistories, touched) } };
      // If the last final rename failed, replace that attempt's metadata.
      // A journal may be shared by multiple memory files with identical request keys.
      const memoryFile = process.platform === 'win32' ? memory.toLowerCase() : memory;
      log.prepared = log.prepared.filter(row => row.memoryFile !== memoryFile || row.actor !== actor || row.key !== key);
      log.prepared.push({ actor, key, id: run.id, rollbackToken: run.rollbackToken, preparedAt: now, memoryFile });
      atomic(journal, log);
      state.nightlyRuns = [...(state.nightlyRuns || []), record];
      const write = backend.write(state);
      if (!write.ok) throw new Error(write.message || '记忆写入失败');
      return { ok: true, run: copy(run) };
    });
  } catch (error) { return fail('storage_error', '夜间存储失败：' + error.message); }
}

// C3 调度接线：按入参 now 自动推导三时间窗（morning[6,12) / evening[18,22) / night>=22 或 <6，
// 服务器本地时间，与 runNightlyReflection 的 inWindow 同一口径）并直接执行夜间重建。
// 只按 now 判定、不读墙钟；窗口外 fail-closed 显式 nightly.out_of_window 且不写盘；
// 幂等/版本递增/回滚沿用 runNightlyReflection 的冻结口径（同 actor+now 重复 → duplicate:true、built:[]）。
function windowOf(now) {
  return WINDOWS.find(window => inWindow(now, window)) || null;
}

export function scheduleNightlyReflection(input = {}) {
  const { actor, now } = input || {};
  if (!validText(actor)) return fail('invalid_actor', '需要有效账号');
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) return fail('invalid_input', 'now 必须是有效毫秒时间戳');
  const window = windowOf(now);
  if (!window) return fail('out_of_window', '当前不在任何夜间反思时间窗内（morning 06:00-11:59 / evening 18:00-21:59 / night 22:00-05:59），未执行');
  const result = runNightlyReflection({ actor, now, window });
  if (!result.ok) return result;
  // L2 关系时效：夜间维护顺带写关系失效（到期收口 + 唯一配偶称谓去重）；失败不影响夜间回执。
  try { createRelationStore().maintain(actor, { at: now }); } catch (_) { /* 关系旁路失败不影响记忆重建 */ }
  return { ...result, window, scheduled: { window, at: now } };
}

export function rollbackNightly(input = {}) {
  const { actor, rollbackToken } = input || {};
  if (!validText(actor)) return fail('invalid_actor', '需要有效账号');
  if (!validText(rollbackToken)) return fail('rollback_not_found', '没有找到有效回滚记录');
  try {
    const { memory, journal } = paths();
    const backend = createMemoryBackend({ filePath: memory });
    return locked(backend, journal, () => {
      const state = readMemory(backend), log = readJournal(journal);
      const record = (state.nightlyRuns || []).find(row => row.run.rollbackToken === rollbackToken);
      if (!record || record.status !== 'committed') return fail('rollback_not_found', '没有找到有效回滚记录');
      if (record.actor !== actor) return fail('rollback_forbidden', '不能回滚其他账号的记忆');
      if (!hasPrepared(log, record)) {
        return fail('storage_error', '回滚日志与提交回执不一致，未恢复任何事实');
      }
      const current = owned(state, actor), history = histories(state, actor);
      const delta = record.delta;
      const matches = delta ? imageHash(current, history) === delta.afterHash :
        sameRows(current, record.after) && sameRows(history, record.afterHistories);
      if (!matches) {
        return fail('rollback_conflict', '运行后记忆已被修改或删除，不能覆盖用户的新决定');
      }
      const beforeIds = new Map(record.before.map(fact => [fact.factId, fact]));
      const afterIds = new Map(record.after.map(fact => [fact.factId, fact]));
      const touched = new Set([...beforeIds.keys(), ...afterIds.keys()]);
      if (delta && (!sameRows(current.filter(row => touched.has(row.factId)), record.after) ||
        !sameRows(history.filter(row => touched.has(row.factId)), record.afterHistories))) {
        return fail('storage_error', '运行后镜像校验失败，未恢复任何事实');
      }
      const reverted = [...touched].filter(id => !isDeepStrictEqual(beforeIds.get(id), afterIds.get(id))).length;
      const factsBefore = delta ? restoreRows(current, touched, record.before, delta.factPositions) : record.before;
      const historyBefore = delta ? restoreRows(history, touched, record.beforeHistories, delta.historyPositions) : record.beforeHistories;
      if (delta && imageHash(factsBefore, historyBefore) !== delta.beforeHash) {
        return fail('storage_error', '回滚前镜像校验失败，未恢复任何事实');
      }
      if (touched.size) {
        state.facts = [...state.facts.filter(fact => fact.actor !== actor), ...factsBefore];
        if (state.histories || historyBefore.length) {
          state.histories = [...(state.histories || []).filter(row => row.actor !== actor), ...historyBefore];
        }
      }
      record.status = 'rolled_back';
      record.before = []; record.after = []; record.beforeHistories = []; record.afterHistories = [];
      delete record.delta;
      const write = backend.write(state);
      if (!write.ok) throw new Error(write.message || '回滚写入失败');
      return { ok: true, reverted };
    });
  } catch (error) { return fail('storage_error', '夜间回滚存储失败：' + error.message); }
}

// 凌晨反思对用户可见（cc 2026-12-07，按 Today 原版：记忆可读、可改、可擦——夜里动过什么，第二天要说得出来）。
// 原状：夜间重建只写 memory.json 的 nightlyRuns 回执（运维看得见，用户看不见）——醒来记忆变了却不知道为什么。
// 本函数只读：取该账号最近一次已提交的整理，按「合并了 / 移走了过期的 / 我新猜的（待你确认）/ 没敢动的」说人话。
// 只说文字与条数，不露 rollbackToken / 哈希；回滚的不展示；用户删过其中记忆（作废）的只按条数交代；超过 maxAgeMs（默认 36 小时）视为旧闻不展示。
export function nightlyDigest({ actor, now = Date.now(), maxAgeMs = 36 * 3600 * 1000 } = {}) {
  if (!validText(actor)) return { ok: false, code: 'invalid_actor' };
  let state;
  try { state = readMemory(createMemoryBackend({ filePath: paths().memory })); } catch { return { ok: false, code: 'storage_error' }; }
  const rows = (state.nightlyRuns || []).filter((row) => row && row.actor === actor && (row.status === 'committed' || row.status === 'invalidated') && row.run);
  const last = rows.sort((a, b) => (b.run.finishedAt || 0) - (a.run.finishedAt || 0))[0];
  if (!last || now - (last.run.finishedAt || 0) > maxAgeMs) return { ok: true, digest: null };
  const textOf = (id, side) => { const f = (last[side] || []).find((x) => x.factId === id); return f ? String(f.text || '').slice(0, 60) : null; };
  const live = new Map(owned(state, actor).map((f) => [f.factId, f]));
  const b = last.run.build || {};
  const afterById = new Map((last.after || []).map((f) => [f.factId, f]));
  const at = last.run.finishedAt || now;
  const expired = []; const merged = [];
  // executePlan：过期的与被并入的副本都从记忆里移除（不在 after 里）；合并目标留着、正文变成「甲；乙」
  for (const f of last.before || []) {
    const a = afterById.get(f.factId);
    if (!a) { const exp = typeof f.expiresAt === 'number' ? f.expiresAt : Date.parse(f.expiresAt); if (f.expiresAt != null && exp <= at) expired.push(String(f.text || '').slice(0, 60)); }
    else if (a.text !== f.text) merged.push(String(a.text || '').slice(0, 60));
  }
  // 推断还在（没过期、没被点过对/不对）才列出，供记忆页点「对 / 不对」
  const inf = last.inferenceId ? live.get(last.inferenceId) : null;
  const inferred = inf && (inf.expiresAt == null || inf.expiresAt > now) ? [{ factId: inf.factId, text: String(inf.text || '').slice(0, 80) }] : [];
  const skipped = Array.isArray(b.skipped) ? b.skipped.length : 0;
  const parts = [];
  if (merged.length || b.compressed) parts.push('把重复的说法合并了 ' + (merged.length || b.compressed) + ' 处');
  if (expired.length || b.expired) parts.push('移走了 ' + (expired.length || b.expired) + ' 条已过期的');
  if (inferred.length) parts.push('新想到 1 条，等你确认');
  else if (b.inferred) parts.push('新想到的 1 条你已经处理过了');
  if (skipped) parts.push('有 ' + skipped + ' 组拿不准，原样没动');
  const line = parts.length ? '昨晚我整理了一遍记忆：' + parts.join('，') + '。' : '昨晚我过了一遍记忆，没有需要改的。';
  return { ok: true, digest: { runId: last.run.id, at: new Date(last.run.finishedAt).toISOString(), line, merged, expired, inferred, skipped, factsSeen: b.factsSeen ?? null } };
}
