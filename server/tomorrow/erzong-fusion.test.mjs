// 二总融合 M1–M4（2026-12-19，docs/erzong/SPEC-01）：分层装配 / 工作集 / 轮次快照 / 到点提醒进主控。
// 开关全关时请求逐字不变；开关开时各自按规格工作，任何失败都回落到原行为。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { systemPrompt } from '../../lib/prompts.js';
import { prepareReply } from './chat/reply.js';
import { assemblePersona, coreSlot, SCENE_RULES, PROMPT_LAYERS_VERSION } from './chat/promptLayers.js';
import { buildWorkingSet, WORKING_SET_HEAD, WORKING_SET_SLOTS } from './chat/workingSet.js';
import { turnSnapshotOf, turnSnapshotText, TURN_SNAPSHOT_PREFIX } from './events/turnSnapshot.js';
import { voiceGate, parseVoice, voiceForNotification, voiceDueNotifications } from './application/reminderVoice.js';
import { recordNotifications, listNotifications, revokeNotifications } from './workDeliveryStore.js';

const history = [{ role: 'user', content: '今天有点累' }];
const sys = (r) => String(r.messages[0].content);
function withEnv(patch, fn) {
  const old = {};
  for (const k of Object.keys(patch)) { old[k] = process.env[k]; if (patch[k] == null) delete process.env[k]; else process.env[k] = patch[k]; }
  try { return fn(); } finally { for (const k of Object.keys(patch)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
}

// ── M1 分层装配 ───────────────────────────────────────────────
test('M1 开关关：系统提示与原人设逐字一致，不带分层信息', () => {
  const r = withEnv({ TOMORROW_LAYERED_PROMPT: null }, () => prepareReply({ history, noTools: true }));
  assert.ok(r.ok);
  assert.ok(sys(r).startsWith(systemPrompt()));
  assert.ok(!sys(r).includes('Tomorrow 的边界'));
  assert.equal(r.promptLayers, undefined);
});

test('M1 开关开：核心人格在前、场景规则紧跟其后，返回版本与哈希', () => {
  const r = withEnv({ TOMORROW_LAYERED_PROMPT: '1' }, () => prepareReply({ history, noTools: true, workMeta: { actor: 'u1' } }));
  assert.ok(r.ok);
  assert.ok(sys(r).startsWith(systemPrompt() + '\n\n' + SCENE_RULES));
  assert.equal(r.promptLayers.version, PROMPT_LAYERS_VERSION);
  assert.equal(r.promptLayers.core.source, 'persona');
  assert.match(r.promptLayers.hash, /^[0-9a-f]{16}$/);
});

test('M1 核心人格文件只给白名单账号；换了核心也保留 Tomorrow 的记忆规则', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-'));
  const file = path.join(dir, 'core.txt');
  fs.writeFileSync(file, '你是一个合成测试用的核心人格。');
  const env = { TOMORROW_CORE_PROMPT_FILE: file, TOMORROW_CORE_PROMPT_ACTORS: 'vip, other' };
  const vip = assemblePersona({ persona: systemPrompt(), actor: 'vip', env });
  assert.ok(vip.persona.startsWith('你是一个合成测试用的核心人格。'));
  assert.ok(vip.persona.includes('## 记忆'), '记忆规则一节跟着走');
  assert.ok(vip.persona.includes(SCENE_RULES));
  assert.equal(vip.layers.core.source, 'file');
  const plain = assemblePersona({ persona: systemPrompt(), actor: 'stranger', env });
  assert.ok(plain.persona.startsWith(systemPrompt()));
  assert.equal(plain.layers.core.reason, 'not_whitelisted');
  assert.equal(coreSlot('vip', { ...env, TOMORROW_CORE_PROMPT_FILE: path.join(dir, 'missing.txt') }).reason, 'unreadable');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── M2 工作集 ────────────────────────────────────────────────
test('M2 空工作集：6 个槽位都在、空槽写「无」', () => {
  const ws = buildWorkingSet({});
  const lines = ws.text.split('\n');
  assert.equal(lines[0], WORKING_SET_HEAD);
  for (const [, label] of WORKING_SET_SLOTS) assert.ok(lines.includes(label + '：无'), label);
  assert.equal(Object.keys(ws.hashes).length, 6);
});

test('M2 按来源填槽：身份/承诺/偏好/最近/待办/本轮证据；来源 id 不进文本', () => {
  const now = Date.UTC(2026, 11, 19, 4, 0);
  const iso = (ms) => new Date(ms).toISOString();
  const ws = buildWorkingSet({
    nowMs: now,
    facts: [
      { factId: 'f1', text: '女儿叫小满', type: 'fact', theme: '家人朋友', createdAt: iso(now - 30 * 864e5) },
      { factId: 'f2', text: '不吃香菜', type: 'preference', createdAt: iso(now - 2 * 864e5) },
      { factId: 'f3', text: '最近在准备搬家', type: 'fact', theme: '其他', createdAt: iso(now - 3600e3) },
      { factId: 'f4', text: '答应每天提醒他喝水', subject: 'agent', type: 'fact', createdAt: iso(now - 864e5 * 5) },
    ],
    reminders: [{ id: 'e1', title: '交房租', atText: '12-20 09:00' }],
    tasks: [{ id: 't1', name: '整理纸箱', dueText: '明天' }],
    evidence: [{ text: '刚记住：不吃香菜', ref: 'fact:f2' }],
  });
  const line = (label) => ws.text.split('\n').find((l) => l.startsWith(label + '：'));
  assert.match(line('身份关系'), /女儿叫小满/);
  assert.match(line('承诺'), /答应每天提醒他喝水/);
  assert.match(line('承诺'), /交房租（12-20 09:00提醒）/);
  assert.match(line('当前偏好'), /不吃香菜/);
  assert.match(line('最近24小时'), /最近在准备搬家/);
  assert.ok(!/女儿叫小满/.test(line('最近24小时')), '一个月前的不算最近');
  assert.match(line('待办待确认'), /整理纸箱（明天）/);
  assert.match(line('本轮证据'), /刚记住：不吃香菜/);
  assert.ok(!/fact:|task:|event:/.test(ws.text), '来源 id 只进哈希，不进给模型的文本');
});

test('M2 工作集进系统提示的动态尾段（在人设之后），开关关时不带', () => {
  const ws = buildWorkingSet({ tasks: [{ id: 't1', name: '整理纸箱' }] });
  const on = prepareReply({ history, noTools: true, workingSet: ws });
  const text = sys(on);
  assert.ok(text.indexOf(WORKING_SET_HEAD) > text.indexOf(systemPrompt().slice(0, 40)));
  assert.equal(on.promptLayers.workingSet.hash, ws.hash);
  const off = prepareReply({ history, noTools: true });
  assert.ok(!sys(off).includes(WORKING_SET_HEAD));
});

// ── M3 轮次快照 ──────────────────────────────────────────────
test('M3 轮次快照只有版本/哈希/计数/工具名，不含原话与回复正文', () => {
  const ws = buildWorkingSet({ tasks: [{ id: 't1', name: '私密任务名' }] });
  const reply = { promptLayers: { version: 'layers-v1', core: { source: 'persona', hash: 'a'.repeat(16) }, sceneHash: 'b'.repeat(16), hash: 'c'.repeat(16), workingSet: { version: ws.version, hash: ws.hash, hashes: ws.hashes, counts: ws.counts } },
    intent: { intent: 'task', decision: 'act', routeId: 'ak7-task' } };
  const snap = turnSnapshotOf({ turnId: 't-1', conversationId: 'c-1', reply, tools: [{ name: 'task_create' }], receipts: [{ kind: 'event' }, { kind: 'event' }], mode: 'real', chars: 12, startedAt: 1000, at: 1600, usage: { prompt_tokens: 900, completion_tokens: 40, prompt_cache_hit_tokens: 800 } });
  assert.equal(snap.prompt.workingSet.counts.pending, 1);
  assert.deepEqual(snap.tools, ['task_create']);
  assert.deepEqual(snap.receipts, { event: 2 });
  assert.equal(snap.ms, 600);
  assert.deepEqual(snap.tokens, { in: 900, out: 40, cached: 800 });
  const text = turnSnapshotText(snap);
  assert.ok(text.startsWith(TURN_SNAPSHOT_PREFIX));
  assert.ok(!text.includes('私密任务名'));
  assert.equal(turnSnapshotOf({ turnId: 't-1', reply, at: 5 }).hash, turnSnapshotOf({ turnId: 't-1', reply, at: 5 }).hash, '同输入同哈希');
});

// ── M4 到点提醒进主控 ────────────────────────────────────────
const NOW = Date.UTC(2026, 11, 19, 4, 0, 0);
const item = (over = {}) => ({ id: 'n1', owner: 'u1', kind: 'reminder', refId: 'e1', title: '交房租', text: '到点提醒：交房租', fireAt: new Date(NOW - 5000).toISOString(), ...over });

test('M4 门控：作废/已问过/超 24 小时/未到点/非提醒类都不问主控', () => {
  assert.equal(voiceGate(item(), NOW), null);
  assert.equal(voiceGate(item({ revokedAt: new Date(NOW).toISOString() }), NOW), 'revoked');
  assert.equal(voiceGate(item({ voice: { decision: 'PASS' } }), NOW), 'already');
  assert.equal(voiceGate(item({ fireAt: new Date(NOW - 25 * 3600e3).toISOString() }), NOW), 'stale');
  assert.equal(voiceGate(item({ fireAt: new Date(NOW + 60e3).toISOString() }), NOW), 'not_due');
  assert.equal(voiceGate(item({ kind: 'brief' }), NOW), 'kind');
});

test('M4 解析：合规一句 → SAY；空 → PASS；带钟点/声称办了/超长/非 JSON → 不合规（走模板）', () => {
  assert.deepEqual(parseVoice('{"say":"顺手把这个月水电也看一眼","why":"他在搬家"}'), { decision: 'SAY', say: '顺手把这个月水电也看一眼', why: '他在搬家' });
  assert.equal(parseVoice('{"say":"","why":"普通提醒"}').decision, 'PASS');
  assert.equal(parseVoice('{"say":"记得 9点 前交","why":"x"}'), null);
  assert.equal(parseVoice('{"say":"我已经帮你交了","why":"x"}'), null);
  assert.equal(parseVoice(JSON.stringify({ say: '很'.repeat(41), why: 'x' })), null);
  assert.equal(parseVoice('好的'), null);
});

test('M4 超时 / 模型失败 / 演示模式 → FALLBACK（提醒照模板发，不漏）', async () => {
  const slow = () => new Promise(() => {});
  const t = await voiceForNotification(item(), { actor: 'u1', complete: slow, timeoutMs: 30 });
  assert.equal(t.decision, 'FALLBACK'); assert.equal(t.reason, 'timeout');
  assert.equal((await voiceForNotification(item(), { actor: 'u1', complete: async () => ({ ok: false }) })).reason, 'model_error');
  assert.equal((await voiceForNotification(item(), { actor: 'u1', complete: async () => ({ ok: true, mocked: true, content: '{"say":"x"}' }) })).reason, 'mock');
  assert.equal((await voiceForNotification(item(), { actor: 'u1', complete: async () => { throw new Error('boom'); } })).reason, 'model_error');
});

function tempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-'));
  return { dir, env: { ...process.env, TOMORROW_WORK_NOTIFICATIONS_PATH: path.join(dir, 'work-notifications.json'), TOMORROW_REMINDER_VOICE: '1' } };
}
const okReconcile = () => ({ ok: true, revoked: 0 });
const entry = (refId, fireMs, title) => ({ owner: 'u1', kind: 'reminder', refId, fireAt: new Date(fireMs).toISOString(), title, text: '到点提醒：' + title });

test('M4 端到端：该说的补一句并挂到通知上；同一条只问一次；删了的、超 24 小时的不问；开关关不问', async () => {
  const { dir, env } = tempEnv();
  assert.ok(recordNotifications([entry('e1', NOW - 3000, '交房租'), entry('e2', NOW - 2000, '已删的会'), entry('e3', NOW - 26 * 3600e3, '很久以前')], { nowMs: NOW, env }).ok);
  const listed = listNotifications('u1', { env, limit: 10 }).items;
  const gone = listed.find((x) => x.refId === 'e2');
  assert.ok(revokeNotifications('u1', [{ id: gone.id, reason: 'source_deleted' }], { nowMs: NOW, env }).ok);
  const seen = [];
  const complete = async ({ messages }) => { seen.push(messages[1].content); return { ok: true, content: '{"say":"这个月记得留出搬家押金","why":"工作集里有搬家"}' }; };
  const off = await voiceDueNotifications({ now: NOW, env: { ...env, TOMORROW_REMINDER_VOICE: '0' }, actors: ['u1'], complete, reconcile: okReconcile, workingSetText: () => '' });
  assert.equal(off.skipped, 'off');
  const r1 = await voiceDueNotifications({ now: NOW, env, actors: ['u1'], complete, reconcile: okReconcile, workingSetText: () => WORKING_SET_HEAD + '\n最近24小时：在准备搬家' });
  assert.deepEqual({ asked: r1.asked, say: r1.say, errors: r1.errors }, { asked: 1, say: 1, errors: 0 });
  assert.equal(seen.length, 1);
  assert.match(seen[0], /交房租/);
  assert.match(seen[0], /在准备搬家/, '主控看到的是同一份工作集');
  const after = listNotifications('u1', { env, limit: 10, includeRevoked: true }).items;
  const rent = after.find((x) => x.refId === 'e1');
  assert.equal(rent.voice.decision, 'SAY');
  assert.equal(rent.voice.say, '这个月记得留出搬家押金');
  assert.equal(rent.text, '到点提醒：交房租', '模板原文不动');
  assert.equal(after.find((x) => x.refId === 'e2').voice, undefined, '删了的不问');
  assert.equal(after.find((x) => x.refId === 'e3').voice, undefined, '超 24 小时的不问');
  const r2 = await voiceDueNotifications({ now: NOW + 5000, env, actors: ['u1'], complete, reconcile: okReconcile, workingSetText: () => '' });
  assert.equal(r2.asked, 0, '同一条只问一次（24 小时内不重复）');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('M4 主控超时：记 FALLBACK、模板原文不变（推送照模板发）', async () => {
  const { dir, env } = tempEnv();
  recordNotifications([entry('e9', NOW - 1000, '吃药')], { nowMs: NOW, env });
  const r = await voiceDueNotifications({ now: NOW, env, actors: ['u1'], complete: () => new Promise(() => {}), timeoutMs: 20, reconcile: okReconcile, workingSetText: () => '' });
  assert.deepEqual({ asked: r.asked, fallback: r.fallback }, { asked: 1, fallback: 1 });
  const it = listNotifications('u1', { env }).items[0];
  assert.equal(it.voice.decision, 'FALLBACK');
  assert.equal(it.voice.reason, 'timeout');
  assert.equal(it.text, '到点提醒：吃药');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('M4 铃铛读口（views/inbox）：SAY 才带出 voice，PASS/FALLBACK/没有 voice 键集不变', async () => {
  const { mapInboxItem } = await import('./application/uiViews.js');
  const base = { id: 'n1', kind: 'reminder', refId: 'e1', title: '接小满放学', text: '到点提醒：接小满放学', fireAt: new Date(NOW).toISOString(), seenAt: null };
  assert.deepEqual(mapInboxItem({ ...base, voice: { decision: 'SAY', say: '游泳包别忘了', why: 'x', ms: 900 } }).voice, { decision: 'SAY', say: '游泳包别忘了' });
  const plainKeys = Object.keys(mapInboxItem(base));
  assert.ok(!plainKeys.includes('voice'));
  assert.deepEqual(Object.keys(mapInboxItem({ ...base, voice: { decision: 'PASS', say: '' } })), plainKeys);
  assert.deepEqual(Object.keys(mapInboxItem({ ...base, voice: { decision: 'FALLBACK', reason: 'timeout' } })), plainKeys);
});

test('数据安全：注销清除时，带主控补一句（voice）的到点通知按 owner 删干净，别人的保留', async () => {
  const { purgeAdditionalDomains } = await import('./application/ownerPurge.js');
  const { dir, env } = tempEnv();
  const pEnv = { STORE_DATA_DIR: dir, TOMORROW_WORK_NOTIFICATIONS_PATH: env.TOMORROW_WORK_NOTIFICATIONS_PATH };
  recordNotifications([entry('e1', NOW - 1000, '接小满放学'), { ...entry('e2', NOW - 1000, '交电费'), owner: 'u2' }], { nowMs: NOW, env });
  const mine = listNotifications('u1', { env }).items[0];
  const { annotateNotificationVoice } = await import('./workDeliveryStore.js');
  assert.equal(annotateNotificationVoice('u1', mine.id, { decision: 'SAY', say: '游泳包别忘了' }, { env }).changed, 1);
  const res = purgeAdditionalDomains('u1', pEnv).find((r) => r.name === 'work-notifications');
  assert.ok(res && !res.failed, JSON.stringify(res));
  assert.equal(listNotifications('u1', { env, includeRevoked: true }).items.length, 0);
  assert.equal(listNotifications('u2', { env }).items.length, 1);
  assert.ok(!fs.readFileSync(env.TOMORROW_WORK_NOTIFICATIONS_PATH, 'utf8').includes('游泳包'), '补的那句话也随记录删除');
  fs.rmSync(dir, { recursive: true, force: true });
});
