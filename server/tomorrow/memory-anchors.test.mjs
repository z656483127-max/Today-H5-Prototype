// W3 记忆锚点 + 判断留痕 + 记忆质量（2026-12-14）：
//   1) GET /api/tomorrow/memory/:id/anchors：来源原话/时间/版本链/why/关联工作/coverage + owner 404
//   2) GET /api/tomorrow/judgments：从 memory changelog/tasks/task_events/runs/agent-tasks/run-ledger/schedule events/work-artifacts/verifier 归集
//   3) GET /api/tomorrow/memory/quality：统计/pending/重复候选/主题规则 before-after
//   4) 垃圾抽取过滤（isJunkFact / splitForCommit / extractStore.addPending）
//   5) 主题保守规则 + 幂等回填（只写标签，不改正文/版本）
//   6) MERGE：规则合并 mergeDuplicates 在临时副本可跑（失效不删除/可撤回/锚点可见）
// 全部隔离数据目录/临时 store，不碰主仓 data、不联网、不调模型。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMemoryStore } from './memory.js';
import { isJunkFact, splitForCommit } from './memory/autoCommit.js';
import { ruleTopicFor } from './memory/topics.js';
import { memoryAnchorsFor } from './application/memoryAnchors.js';
import { memoryQualityFor, applyRuleTopics } from './application/memoryQuality.js';
import { collectJudgments, JUDGMENT_KINDS } from './application/judgments.js';
import { recordJudgment, readJudgmentLog, judgmentLogPath } from './judgmentLog.js';
import { GET as getAnchors } from '../../app/api/tomorrow/memory/[id]/anchors/route.js';
import { GET as getQuality } from '../../app/api/tomorrow/memory/quality/route.js';
import { GET as getJudgments } from '../../app/api/tomorrow/judgments/route.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-anchors-test-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_EXTRACT_PATH = path.join(dir, 'extract-pending.json');
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
process.env.TOMORROW_AUTHN_ENABLED = '0';
after(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const iso = (ms) => new Date(ms).toISOString();
const clock = (start = Date.parse('2026-12-14T02:00:00Z')) => { let t = start; return () => (t += 1000); };
const OK = { ok: true, actor: 'u1', headers: {} };
const session = (actor) => ({ ok: true, actor, headers: {} });
const denied = () => ({ ok: false, response: Response.json({ object: 'error', code: 'demo.unauthorized' }, { status: 401 }) });
const emptyDeps = { events: [], memoryEvents: [], memoryFiles: [], tasks: [], runs: [], workArtifacts: [], projects: [] };

// ────────────────────────────────────────────────────────────────────────────────────────────
// 1) 锚点读口
// ────────────────────────────────────────────────────────────────────────────────────────────
test('锚点：精确原话/时间/文件来源/启发式/版本链/why/关联工作/coverage；owner 隔离 404', async () => {
  const store = createMemoryStore({ filePath: path.join(dir, 'anchors-memory.json'), now: clock(), fts: false });
  const save = (actor, text, extra = {}) => store.save(actor, { text, scope: 'global', certainty: 'stated', ...extra }).fact;

  const fChat = save('u1', '我对花生过敏', { source: '对话 · 你说的', timeContext: { kind: 'habit', label: '长期' } });
  const tChat = Date.parse(fChat.createdAt);
  const events = [
    { actor: 'u1', text: '记住：我对花生过敏', at: iso(tChat - 300), conversationId: 'main', messageId: 'msg-1', turnId: 'turn-1' },
    { actor: 'u2', text: '记住：我对花生过敏', at: iso(tChat - 200), conversationId: 'other-conv', messageId: 'msg-x', turnId: 'turn-x' },
  ];
  const fUnknown = save('u1', '我住在上海');
  const fLabel = save('u1', '我养了一只猫', { source: '对话抽取 · 你确认的' });
  const fFuzzy = save('u1', '用户的爸爸喜欢钓鱼，周末常去城郊的湖。');
  let memoryFiles = [];
  const fFile = save('u1', '我对花粉过敏', { source: '文件 · note.txt' });
  memoryFiles = [{ actor: 'u1', fileId: 'mf-1', name: 'note.txt', factIds: [fFile.factId], createdAt: iso(Date.parse(fFile.createdAt) - 500) },
    { actor: 'u2', fileId: 'mf-other', name: 'x.txt', factIds: [fFile.factId], createdAt: iso(tChat) }];
  events.push({ actor: 'u1', text: '我爸爸喜欢钓鱼，周末常去城郊的湖。', at: iso(Date.parse(fFuzzy.createdAt) - 500), conversationId: 'main', messageId: 'msg-fuzzy', turnId: 'turn-fuzzy' });

  const fUp = save('u1', '我下周三要交季度报告');
  const upRes = store.save('u1', { factId: fUp.factId, version: fUp.version, text: '我下周四要交季度报告', scope: 'global', certainty: 'stated' });
  assert.equal(upRes.ok, true);

  const fOld = save('u1', '我在字节做产品');
  const supAt = Date.parse(fOld.createdAt) + 5000;
  store.supersedeByStatement('u1', [{ factId: fOld.factId, reason: '跳槽到网易' }], { text: '我跳槽到网易了', at: supAt });

  const fTask = save('u1', '周五前交季度报告给王总');
  const settleAt = Date.parse(fTask.createdAt) + 60000;
  store.settleByTask('u1', { taskId: 'task-42', title: '交季度报告', outcome: 'done', matches: (t) => t.includes('王总'), at: settleAt });
  const fTaskResult = save('u1', '下下周要交年度总结');
  const fRunFact = save('u1', '我想准备产品评审');
  const fArt = save('u1', '评审需要三页材料');

  let tasks = [
    { id: 'task-42', ownerId: 'u1', name: '交季度报告', projectId: 'prj-1', createdAt: iso(tChat), result: { memoryRefs: [] } },
    { id: 'task-43', ownerId: 'u1', name: '年度总结', createdAt: iso(tChat), result: { memoryRefs: [fTaskResult.factId] } },
    { id: 'task-44', ownerId: 'u2', name: '别人的任务', projectId: 'prj-9', createdAt: iso(tChat), result: { memoryRefs: [fTask.factId] } },
    { id: 'task-45', ownerId: 'u1', name: '别人的任务', projectId: 'prj-9', createdAt: iso(tChat), result: { memoryRefs: [fTask.factId] } },
  ];
  tasks = tasks.filter((t) => t.id !== 'task-45'); // 仅保留一条别人的任务，测试 owner 隔离
  const runs = [
    { id: 'run-9', actor: 'u1', text: '帮我准备产品评审', memoryRefs: [fRunFact.factId], createdAt: iso(tChat) },
    { id: 'run-10', actor: 'u2', text: '别人的计划', memoryRefs: [fRunFact.factId], createdAt: iso(tChat) },
  ];
  const workArtifacts = [
    { owner: 'u1', hash: 'a'.repeat(64), kind: 'document', template: 'proposal', title: '评审材料', createdAt: iso(tChat), sections: [{ id: 'bg', sourceRefs: [fArt.factId] }], projectId: 'prj-1' },
    { owner: 'u2', hash: 'b'.repeat(64), kind: 'document', template: 'proposal', title: '别人的材料', createdAt: iso(tChat), sections: [{ id: 'bg', sourceRefs: [fArt.factId] }] },
  ];
  const projects = [{ id: 'prj-1', name: '季度交付' }, { id: 'prj-9', name: '别人的项目' }];
  const deps = { store, events, memoryEvents: [{ actor: 'u1', factId: fChat.factId, eventId: 'evt-mem-1', text: '我对花生过敏', at: iso(tChat - 100) }, { actor: 'u2', factId: fChat.factId, eventId: 'evt-mem-x', text: '别人的投影', at: iso(tChat) }], memoryFiles, tasks, runs, workArtifacts, projects };
  const anchor = (actor, id, extra = {}) => memoryAnchorsFor(actor, id, { ...deps, ...extra });
  const route = (actor, id, extraDeps = {}) => getAnchors(new Request('http://local/api/tomorrow/memory/' + id + '/anchors'), { params: { id } },
    { ownerSession: () => session(actor), anchors: (a, i) => memoryAnchorsFor(a, i, { ...deps, ...extraDeps }) });

  // — 精确原话 + 投影 + 时间上下文 + 版本链 + 文件/工作隔离 —
  const aChat = anchor('u1', fChat.factId);
  assert.equal(aChat.ok, true);
  assert.equal(aChat.body.object, 'memoryAnchors');
  assert.equal(aChat.body.fact.factId, fChat.factId);
  assert.equal(aChat.body.fact.text, '我对花生过敏');
  assert.equal(aChat.body.fact.topic, null);
  assert.equal(aChat.body.fact.goal, false);
  assert.equal(aChat.body.fact.type, 'fact');
  assert.equal(aChat.body.fact.certainty, 'stated');
  assert.equal(aChat.body.fact.sensitivity, null);
  assert.equal(aChat.body.fact.createdAt, fChat.createdAt);
  assert.equal(aChat.body.fact.updatedAt, fChat.updatedAt);
  assert.equal(aChat.body.fact.evidenceAt, fChat.evidenceAt);
  assert.equal(aChat.body.fact.superseded, false);
  assert.equal(aChat.body.anchors.why, null);
  assert.equal(aChat.body.fact.why, undefined);
  assert.deepEqual(aChat.body.anchors.timeContext, { kind: 'habit', label: '长期' });
  const chatSrc = aChat.body.anchors.sources.find((s) => s.match === 'exact');
  assert.ok(chatSrc, '应有精确原话锚点');
  assert.equal(chatSrc.kind, 'chat');
  assert.equal(chatSrc.quote, '记住：我对花生过敏');
  assert.equal(chatSrc.conversationId, 'main');
  assert.equal(chatSrc.messageId, 'msg-1');
  assert.equal(chatSrc.turnId, 'turn-1');
  assert.equal(chatSrc.label, '对话 · 你说的');
  assert.ok(!aChat.body.anchors.sources.some((s) => s.messageId === 'msg-x'), '别人的对话事件不纳入');
  const proj = aChat.body.anchors.sources.find((s) => s.kind === 'memory' && s.match === 'projection');
  assert.ok(proj && proj.eventId === 'evt-mem-1' && proj.quote === '我对花生过敏', '投影事件作为记忆事件来源');
  assert.ok(!aChat.body.anchors.sources.some((s) => s.eventId === 'evt-mem-x'), '别人的投影不纳入');
  assert.equal(aChat.body.coverage.sources, 'complete');
  assert.equal(aChat.body.coverage.versions, 'complete');
  assert.equal(aChat.body.coverage.workRefs, 'complete');
  assert.deepEqual(aChat.body.anchors.versions.map((v) => v.op), ['create']);
  assert.equal(aChat.body.anchors.versions[0].text, '我对花生过敏');
  assert.ok(aChat.body.coverage.notes.some((n) => /精确匹配/.test(n)), '注明原话是匹配证据而非外键');
  assert.ok(aChat.body.coverage.notes.some((n) => /events\/routines/.test(n)), '注明事件/例程无外键未纳入');

  // — 无来源、无事件 → unknown（不编 quote） —
  const aUnknown = anchor('u1', fUnknown.factId);
  assert.deepEqual(aUnknown.body.anchors.sources, []);
  assert.equal(aUnknown.body.coverage.sources, 'unknown');
  assert.ok(aUnknown.body.coverage.notes.some((n) => /没有来源标签/.test(n)));

  // — 只有来源标签（无消息匹配）→ partial —
  const aLabel = anchor('u1', fLabel.factId);
  assert.equal(aLabel.body.coverage.sources, 'partial');
  assert.deepEqual(aLabel.body.anchors.sources.map((s) => [s.kind, s.label, s.quote]), [['chat', '对话抽取 · 你确认的', undefined]]);

  // — 启发式原话匹配 → 带 match:fuzzy 且 coverage partial + note —
  const aFuzzy = anchor('u1', fFuzzy.factId);
  const fuzzySrc = aFuzzy.body.anchors.sources.find((s) => s.kind === 'chat');
  assert.equal(fuzzySrc.match, 'fuzzy');
  assert.equal(fuzzySrc.quote, '我爸爸喜欢钓鱼，周末常去城郊的湖。');
  assert.equal(fuzzySrc.messageId, 'msg-fuzzy');
  assert.equal(aFuzzy.body.coverage.sources, 'partial');
  assert.ok(aFuzzy.body.coverage.notes.some((n) => /启发式/.test(n)));

  // — 文件来源：memory-files factIds 反查 fileId → complete —
  const aFile = anchor('u1', fFile.factId);
  const fileSrc = aFile.body.anchors.sources.find((s) => s.kind === 'file');
  assert.ok(fileSrc);
  assert.equal(fileSrc.fileId, 'mf-1');
  assert.equal(fileSrc.name, 'note.txt');
  assert.equal(aFile.body.coverage.sources, 'complete');

  // — 版本链：update 旧值→新值（历史里 create + update） —
  const aUp = anchor('u1', fUp.factId);
  assert.deepEqual(aUp.body.anchors.versions.map((v) => [v.op, v.text]), [['create', '我下周三要交季度报告'], ['update', '我下周四要交季度报告']]);
  assert.equal(aUp.body.coverage.versions, 'complete');

  // — statement 取代：why / superseded / 版本链 supersede 行 —
  const aOld = anchor('u1', fOld.factId);
  assert.equal(aOld.body.fact.superseded, true);
  assert.equal(aOld.body.fact.supersededBy, 'statement');
  assert.equal(aOld.body.fact.why, '跳槽到网易');
  assert.equal(aOld.body.anchors.why, '跳槽到网易');
  const supRow = aOld.body.anchors.versions.at(-1);
  assert.equal(supRow.op, 'supersede');
  assert.equal(supRow.by, 'statement');
  assert.equal(supRow.why, '跳槽到网易');
  assert.equal(supRow.version, 1);

  // — 任务联动 + 关联工作（task_link / task.result.memoryRefs / runs.memoryRefs / artifact.sourceRefs / project） + owner 隔离 —
  const aTask = anchor('u1', fTask.factId);
  assert.equal(aTask.body.fact.superseded, true);
  assert.equal(aTask.body.fact.supersededBy, 'task');
  assert.match(aTask.body.anchors.why, /任务「交季度报告」已完成/);
  const taskRef = aTask.body.anchors.workRefs.find((r) => r.kind === 'task' && r.id === 'task-42');
  assert.ok(taskRef && taskRef.title === '交季度报告' && taskRef.via === 'memory.task_link');
  const projRef = aTask.body.anchors.workRefs.find((r) => r.kind === 'project' && r.id === 'prj-1');
  assert.ok(projRef && projRef.title === '季度交付');
  assert.ok(!aTask.body.anchors.workRefs.some((r) => r.id === 'task-44' || r.id === 'prj-9'), '别人的任务/项目不纳入');
  assert.equal(aTask.body.anchors.versions.at(-1).op, 'supersede');
  assert.equal(aTask.body.anchors.versions.at(-1).by, 'task');

  const aTaskResult = anchor('u1', fTaskResult.factId);
  assert.ok(aTaskResult.body.anchors.workRefs.some((r) => r.kind === 'task' && r.id === 'task-43' && r.via === 'task.result.memoryRefs'));

  const aRun = anchor('u1', fRunFact.factId);
  assert.deepEqual(aRun.body.anchors.workRefs.map((r) => [r.kind, r.id, r.via]), [['event', 'run-9', 'runs.memoryRefs']]);
  assert.ok(!aRun.body.anchors.workRefs.some((r) => r.id === 'run-10'), '别人的计划运行不纳入');

  const aArt = anchor('u1', fArt.factId);
  const artRef = aArt.body.anchors.workRefs.find((r) => r.kind === 'artifact');
  assert.ok(artRef && artRef.id === 'a'.repeat(64) && artRef.title === '评审材料' && artRef.via === 'artifact.sourceRefs');
  assert.ok(aArt.body.anchors.workRefs.some((r) => r.kind === 'project' && r.id === 'prj-1'), '产物挂的项目作为关联工作');
  assert.ok(!aArt.body.anchors.workRefs.some((r) => r.id === 'b'.repeat(64)), '别人的产物不纳入');

  // — 路由：本人 200；他人/不存在/空 id → 404；未登录 → 401；存储失败 → 503 —
  const rOwn = await route('u1', fChat.factId);
  assert.equal(rOwn.status, 200);
  assert.equal((await rOwn.json()).object, 'memoryAnchors');
  for (const [actor, id] of [['u2', fChat.factId], ['u1', 'fact-does-not-exist'], ['u1', '']]) {
    const r = await route(actor, id);
    assert.equal(r.status, 404, actor + ' ' + id);
    const j = await r.json();
    assert.equal(j.object, 'error');
    assert.equal(j.code, 'memory.not_found');
    assert.equal(JSON.stringify(j).includes('花生'), false, '404 不回显事实原文');
  }
  const rDenied = await getAnchors(new Request('http://local/api/tomorrow/memory/x/anchors'), { params: { id: fChat.factId } }, { ownerSession: denied });
  assert.equal(rDenied.status, 401);
  const r503 = await getAnchors(new Request('http://local/api/tomorrow/memory/x/anchors'), { params: { id: fChat.factId } },
    { ownerSession: () => session('u1'), anchors: () => ({ ok: false, code: 'storage_error', message: 'down' }) });
  assert.equal(r503.status, 503);
  assert.equal((await r503.json()).code, 'memory.storage_error');
});

test('锚点：已合并/已恢复条目的版本链（supersede by merge / restore）与 MERGE 规则合并可跑', () => {
  const store = createMemoryStore({ filePath: path.join(dir, 'merge-memory.json'), now: clock(), fts: false });
  const a = store.save('u-m', { text: '用户计划带爸妈去杭州泡温泉', scope: 'global', certainty: 'stated' }).fact;
  const b = store.save('u-m', { text: '用户计划冬天带父母去杭州泡温泉', scope: 'global', certainty: 'stated' }).fact;
  const normal = store.save('u-m', { text: '我对花生过敏', scope: 'global', certainty: 'stated' }).fact;
  const merged = store.mergeDuplicates('u-m', { at: Date.parse(b.createdAt) + 1000 });
  assert.ok(merged.ok && merged.merged.length >= 1, '规则合并 mergeDuplicates 在临时 store 上可跑');
  const droppedId = merged.merged[0].dropped; const keptId = merged.merged[0].kept;
  assert.notEqual(droppedId, normal.factId);
  const dropped = store.profileSnapshot('u-m').state.facts.find((f) => f.factId === droppedId);
  assert.equal(dropped.supersededBy, 'merge');
  assert.match(dropped.supersededNote.reason, /是同一件事，合并成一条/);
  const live = store.list({ actor: 'u-m', scope: 'global' }).items;
  assert.equal(live.length, 2, '合并后留 2 条（信息更全的 + 无关的正常事实）');
  assert.ok(live.some((f) => f.factId === normal.factId), '正常事实不受影响');
  assert.ok(live.some((f) => f.factId === keptId));

  const deps = { store, ...emptyDeps };
  const aDrop = memoryAnchorsFor('u-m', droppedId, deps);
  assert.equal(aDrop.ok, true);
  assert.equal(aDrop.body.fact.superseded, true);
  assert.equal(aDrop.body.fact.supersededBy, 'merge');
  assert.equal(aDrop.body.anchors.why, dropped.supersededNote.reason);
  const last = aDrop.body.anchors.versions.at(-1);
  assert.equal(last.op, 'supersede');
  assert.equal(last.by, 'merge');
  assert.ok(aDrop.body.coverage.versions === 'complete');

  // 撤回（「还是旧的对」）→ 恢复行 + superseded=false + why 说明曾失效
  const back = store.restoreSuperseded('u-m', droppedId);
  assert.equal(back.ok, true);
  const aBack = memoryAnchorsFor('u-m', droppedId, deps);
  assert.equal(aBack.body.fact.superseded, false);
  assert.equal(aBack.body.fact.supersededBy, null);
  assert.match(aBack.body.anchors.why, /^曾失效：.*已恢复/);
  assert.ok(aBack.body.anchors.versions.some((v) => v.op === 'restore'), '恢复在版本链留痕');
});

// ────────────────────────────────────────────────────────────────────────────────────────────
// 2) 判断留痕
// ────────────────────────────────────────────────────────────────────────────────────────────
test('judgments：从 memory/tasks/task_events/runs/agent-tasks/run-ledger/schedule/artifact/verifier 归集真实依据；倒序/过滤/owner 隔离', async () => {
  const store = createMemoryStore({ filePath: path.join(dir, 'judgments-memory.json'), now: clock(Date.parse('2026-12-14T04:00:00Z')), fts: false });
  const f1 = store.save('u1', { text: '我喜欢喝美式', scope: 'global', certainty: 'stated', source: '对话 · 你说的' }).fact;
  const f2 = store.save('u1', { text: '我周五要交季度报告', scope: 'global', certainty: 'stated', source: '对话 · 你说的' }).fact;
  store.save('u1', { factId: f2.factId, version: f2.version, text: '我周五要交季度报告给王总', scope: 'global', certainty: 'stated' });
  const f3 = store.save('u1', { text: '我在字节做产品', scope: 'global', certainty: 'stated' }).fact;
  store.supersedeByStatement('u1', [{ factId: f3.factId, reason: '跳槽到网易' }], { text: '我跳槽到网易了', at: Date.parse(f3.createdAt) + 1000 });
  const fDel = store.save('u1', { text: '要被删掉的记忆', scope: 'global', certainty: 'stated' }).fact;
  store.removeForce('u1', fDel.factId);
  store.save('u2', { text: '别人的秘密记忆', scope: 'global', certainty: 'stated' });

  const T = Date.parse('2026-12-14T05:00:00Z');
  const tasks = [
    { id: 'task-1', ownerId: 'u1', name: '交季度报告', status: 'succeeded', disposition: 'done', createdAt: iso(T), updatedAt: iso(T + 5000), completedAt: iso(T + 5000), dueAt: T + 86400000, duePrecision: 'day', projectId: 'prj-1', result: { sourceText: '我周五要交季度报告', evidence: { sourceText: '我周五要交季度报告' } } },
    { id: 'task-2', ownerId: 'u1', name: '取消掉的安排', status: 'canceled', disposition: 'cancelled', createdAt: iso(T - 60000), updatedAt: iso(T + 1000) },
    { id: 'task-9', ownerId: 'u2', name: '别人的任务', status: 'succeeded', disposition: 'done', createdAt: iso(T), updatedAt: iso(T + 9000), result: { sourceText: '别人的原话' } },
  ];
  const taskEvents = [
    { id: 'te-1', attempt_id: 'att-1', kind: 'finished', title: '执行完成', detail: null, at: iso(T + 7000), task_id: 'task-1', name: '交季度报告', status: 'succeeded', owner_id: 'u1' },
    { id: 'te-2', attempt_id: 'att-2', kind: 'claimed', title: '认领任务', at: iso(T + 6000), task_id: 'task-1', name: '交季度报告', status: 'succeeded', owner_id: 'u1' },
  ];
  const runs = [
    { id: 'run-1', actor: 'u1', text: '帮我把季度报告拆成待办', status: 'succeeded', plannerMode: 'rule', taskId: 'task-1', resultRef: 'task-1', memoryRefs: [f2.factId], createdAt: iso(T - 30000) },
    { id: 'run-2', actor: 'u1', text: '我不想做的计划', status: 'cancelled', plannerMode: 'rule', memoryRefs: [], createdAt: iso(T - 45000) },
    { id: 'run-9', actor: 'u2', text: '别人的计划', status: 'succeeded', plannerMode: 'rule', createdAt: iso(T - 1000) },
  ];
  const agentTasks = [
    { taskId: 'at-1', actor: 'u1', name: 'Rust 发布公告调研', kind: 'research', status: 'succeeded', createdAt: iso(T - 120000), updatedAt: iso(T + 2000), finishedAt: iso(T + 2000), steps: [{ kind: 'web_search', text: '搜索 → 8 条' }], result: { text: '报告正文摘要' } },
    { taskId: 'at-2', actor: 'u1', name: '失败的后台任务', kind: 'generic', status: 'failed', createdAt: iso(T - 130000), updatedAt: iso(T + 3000), finishedAt: iso(T + 3000), steps: [], error: '模型不可用' },
    { taskId: 'at-9', actor: 'u2', name: '别人的后台任务', kind: 'generic', status: 'succeeded', createdAt: iso(T), updatedAt: iso(T), steps: [] },
  ];
  const runLedger = [
    { runId: 'turn-pass', actor: 'u1', surface: 'chat', startedAt: iso(T - 5000), updatedAt: iso(T - 5000), steps: [{ n: 1, name: 'quality', ok: true }], ok: 1, fail: 0, costYuan: 0 },
    { runId: 'turn-fail', actor: 'u1', surface: 'chat', startedAt: iso(T - 8000), updatedAt: iso(T + 100), steps: [{ n: 1, name: 'memory_search', ok: false, code: 'memory.search_unavailable', ms: 5 }, { n: 2, name: 'quality', ok: true, ms: 20 }], ok: 1, fail: 1, costYuan: 0 },
    { runId: 'turn-other', actor: 'u2', surface: 'chat', startedAt: iso(T), updatedAt: iso(T), steps: [{ name: 'task_create', ok: true }], ok: 1, fail: 0, costYuan: 0 },
  ];
  const scheduleEvents = [
    { id: 'cal-1', owner_id: 'u1', title: '上课', start: iso(T + 3600000), end: null, allDay: false, location: 'A 教室', reminders: [10], repeat: null, createdAt: iso(T - 20000) },
    { id: 'cal-9', owner_id: 'u2', title: '别人的日程', start: iso(T + 3600000), reminders: [], createdAt: iso(T) },
  ];
  const workArtifacts = [
    { owner: 'u1', hash: 'a'.repeat(64), kind: 'document', template: 'proposal', title: '季度报告草案', sourcesCount: 3, gaps: [{ sectionId: 'pricing', need: '报价' }], docId: 'doc-1', docVersion: 2, projectId: 'prj-1', taskId: 'task-1', createdAt: iso(T - 10000), sections: [{ id: 'bg', sourceRefs: [f1.factId] }] },
    { owner: 'u2', hash: 'b'.repeat(64), kind: 'document', template: 'proposal', title: '别人的产物', sourcesCount: 1, gaps: [], createdAt: iso(T), sections: [] },
  ];
  const verifierRows = [
    { actor: 'u1', at: iso(T - 4000), target: 'agent_task', taskId: 'at-1', sources: 3, verdict: { supported: false, unsupported: ['某细节无依据'], note: '多数有据' }, error: null },
    { actor: 'u2', at: iso(T), target: 'agent_task', taskId: 'at-9', sources: 1, verdict: { supported: true, unsupported: [], note: 'ok' }, error: null },
  ];
  const deps = { store, tasks, taskEvents, runs, agentTasks, runLedger, scheduleEvents, workArtifacts, verifierRows, logEntries: [] };
  const res = collectJudgments('u1', { ...deps, limit: 500 });
  assert.equal(res.ok, true);
  const body = res.body;
  assert.equal(body.object, 'judgments');
  assert.equal(body.kind, null);
  assert.equal(body.count, body.items.length);
  assert.equal(body.total, body.items.length);
  for (const k of JUDGMENT_KINDS) assert.equal(typeof body.counts[k], 'number');
  assert.ok(body.counts.memory >= 5, 'memory 条数 ' + body.counts.memory);
  assert.ok(body.counts.task >= 8, 'task 条数 ' + body.counts.task);
  assert.equal(body.counts.event, 1);
  assert.equal(body.counts.artifact, 1);
  assert.equal(body.counts.claim, 0);
  assert.equal(body.counts.route, 0, 'route 是 P1-E 新增 kind，logEntries 为空时为 0');
  assert.equal(body.counts.verifier, 1);
  // 倒序
  for (let i = 1; i < body.items.length; i++) assert.ok(Date.parse(body.items[i - 1].at) >= Date.parse(body.items[i].at), '按时间倒序');
  // 结构最小字段
  for (const it of body.items) {
    assert.equal(typeof it.at, 'string'); assert.ok(JUDGMENT_KINDS.includes(it.kind));
    assert.equal(typeof it.summary, 'string'); assert.ok(it.summary.length > 0);
    assert.equal(typeof it.refs, 'object'); assert.ok(Array.isArray(it.basis)); assert.equal(typeof it.source, 'string');
    assert.equal(Object.hasOwn(it, 'actor'), false);
  }
  const has = (kind, re) => body.items.some((it) => it.kind === kind && re.test(it.summary));
  const one = (kind, re) => body.items.find((it) => it.kind === kind && re.test(it.summary));
  // memory：create / update（旧→新）/ superseded（why）/ deleted（不留原文）
  const create = one('memory', /^记住：我喜欢喝美式/);
  assert.ok(create && create.refs.factId === f1.factId && create.basis.some((b) => /来源：对话 · 你说的/.test(b)));
  const upd = one('memory', /^更正记忆：/);
  assert.ok(upd && upd.refs.factId === f2.factId);
  assert.ok(upd.basis.some((b) => b === '旧：我周五要交季度报告') && upd.basis.some((b) => b === '新：我周五要交季度报告给王总'));
  const sup = one('memory', /^记忆过时：我在字节做产品/);
  assert.ok(sup && sup.basis.some((b) => b === '依据：跳槽到网易') && sup.basis.some((b) => /当时说法：我跳槽到网易了/.test(b)));
  const del = one('memory', /^删除了一条记忆/);
  assert.ok(del && del.refs.factId === undefined && del.basis.includes('原因：user_forget'));
  assert.equal(JSON.stringify(body.items.filter((x) => x.kind === 'memory')).includes('要被删掉的记忆'), false, '删除不留原文');
  assert.equal(JSON.stringify(body.items).includes('别人的秘密记忆'), false, '别人的记忆不纳入');
  // task：创建/完成/取消/后台执行/计划/agent-task/ledger
  const tCreate = one('task', /^建了任务：交季度报告$/);
  assert.ok(tCreate && tCreate.refs.taskId === 'task-1' && tCreate.basis.some((b) => /原话：我周五要交季度报告/.test(b)) && tCreate.basis.some((b) => /到期：/.test(b)));
  assert.ok(has('task', /^完成了任务：交季度报告$/));
  assert.ok(has('task', /^取消了任务：取消掉的安排$/));
  assert.ok(has('task', /^后台任务执行完成：交季度报告$/));
  const planned = one('task', /^计划运行：帮我把季度报告拆成待办/);
  assert.ok(planned && planned.refs.runId === 'run-1' && planned.refs.taskId === 'task-1' && planned.basis.some((b) => /引用记忆：1 条/.test(b)));
  assert.ok(has('task', /^计划运行：我不想做的计划（已取消）$/));
  assert.ok(has('task', /^后台任务完成：Rust 发布公告调研$/));
  assert.ok(has('task', /^后台任务失败：失败的后台任务$/));
  const ledger = one('task', /^运行\(chat\)：2 步 · 失败 1/);
  assert.ok(ledger && ledger.refs.runId === 'turn-fail' && ledger.source === 'run-ledger.json' && ledger.basis.some((b) => /memory_search:fail\(memory\.search_unavailable\)/.test(b)));
  assert.equal(has('task', /^运行\(chat\)：1 步$/), false, '纯 quality:true 通过轮次不逐条列');
  assert.equal(JSON.stringify(body.items).includes('别人的计划'), false);
  assert.equal(JSON.stringify(body.items).includes('别人的后台任务'), false);
  assert.equal(JSON.stringify(body.items).includes('别人的任务'), false);
  // event / artifact / verifier
  const ev = one('event', /^建了日程：上课$/);
  assert.ok(ev && ev.refs.eventId === 'cal-1' && ev.basis.some((b) => /提醒：提前 10 分钟/.test(b)) && ev.source === 'tomorrow_schedule_events');
  const art = one('artifact', /^生成文档：季度报告草案$/);
  assert.ok(art && art.refs.artifactId === 'a'.repeat(64) && art.refs.taskId === 'task-1' && art.refs.docId === 'doc-1');
  assert.ok(art.basis.includes('模板：proposal') && art.basis.includes('来源：3 条') && art.basis.includes('缺口：1 项') && art.basis.some((b) => /v2/.test(b)));
  const ver = one('verifier', /^检查员抽查：报告有 1 处无依据$/);
  assert.ok(ver && ver.refs.agentTaskId === 'at-1' && ver.basis.some((b) => /无依据：某细节无依据/.test(b)) && ver.basis.includes('说明：多数有据'));
  assert.equal(/cal-9|at-9|b{64}|别人的原话|别人的日程/.test(JSON.stringify(body.items)), false, '别人的来源不纳入');
  // limitations
  assert.ok(body.limitations.some((l) => /chat\.claim/.test(l) && /SSE/.test(l)));
  assert.ok(body.limitations.some((l) => /任务改期无独立历史表/.test(l)));
  assert.ok(body.limitations.some((l) => /意图路由/.test(l)));
  // P1-E 起 claim/route 已由聊天管线留痕：旧「claim 0 条 / 路由未落盘」文案不得再出现。
  assert.ok(body.limitations.some((l) => /chat\.claim/.test(l) && /judgments\.json/.test(l)));
  assert.ok(body.limitations.some((l) => /意图路由/.test(l) && /intent\.route/.test(l)));
  assert.equal(body.limitations.some((l) => /claim 0 条|未落盘/.test(l)), false);

  // kind 过滤 + limit + 总数
  const memOnly = collectJudgments('u1', { ...deps, kind: 'memory', limit: 2 });
  assert.equal(memOnly.body.kind, 'memory');
  assert.equal(memOnly.body.count, 2);
  assert.ok(memOnly.body.total >= 5);
  assert.ok(memOnly.body.items.every((it) => it.kind === 'memory'));
  const bad = collectJudgments('u1', { ...deps, kind: 'not-a-kind' });
  assert.equal(bad.ok, false); assert.equal(bad.code, 'invalid_input');

  // 路由：kind/limit 透传；非法 kind 400；未登录 401
  const rOk = getJudgments(new Request('http://local/api/tomorrow/judgments?kind=task&limit=3'), {},
    { ownerSession: () => session('u1'), judgments: (actor, o) => collectJudgments(actor, { ...deps, ...o }) });
  assert.equal(rOk.status, 200);
  const jOk = await rOk.json();
  assert.equal(jOk.object, 'judgments'); assert.equal(jOk.kind, 'task'); assert.equal(jOk.count, 3); assert.ok(jOk.items.every((it) => it.kind === 'task'));
  const rBad = getJudgments(new Request('http://local/api/tomorrow/judgments?kind=nope'), {}, { ownerSession: () => session('u1'), judgments: () => ({ ok: true, body: {} }) });
  assert.equal(rBad.status, 400);
  assert.equal((await rBad.json()).code, 'demo.invalid_input');
  const rDenied = getJudgments(new Request('http://local/api/tomorrow/judgments'), {}, { ownerSession: denied });
  assert.equal(rDenied.status, 401);
});

test('judgmentLog：recordJudgment 独立 hook 可写可读（owner 隔离），并自动并入 judgments；env 指向临时目录', async () => {
  assert.equal(judgmentLogPath({ STORE_DATA_DIR: dir }), path.join(dir, 'judgments.json'));
  const rec = recordJudgment('j1', { kind: 'claim', summary: '聊天里纠正了无依据的完成态声明', refs: { turnId: 'turn-7', factId: 'fact-x' }, basis: ['chat.claim: artifact_unbacked corrected', '依据：本轮没有产物落库'], source: 'chat.claim' });
  assert.equal(rec.ok, true);
  assert.equal(rec.item.at, rec.item.at && new Date(rec.item.at).toISOString());
  assert.equal(rec.item.source, 'chat.claim');
  recordJudgment('j2', { kind: 'verifier', summary: '别人的判断', source: 'other' });
  const own = readJudgmentLog('j1');
  assert.equal(own.ok, true);
  assert.equal(own.items.length, 1);
  assert.equal(own.items[0].summary, '聊天里纠正了无依据的完成态声明');
  assert.equal(Object.hasOwn(own.items[0], 'actor'), false);
  assert.equal(readJudgmentLog('j2').items.length, 1);
  assert.equal(readJudgmentLog('nobody').items.length, 0);
  // 非法 kind / 空 summary → 拒绝且不写
  assert.equal(recordJudgment('j1', { kind: 'nope', summary: 'x' }).ok, false);
  assert.equal(recordJudgment('j1', { kind: 'claim', summary: '   ' }).ok, false);
  assert.equal(readJudgmentLog('j1').items.length, 1);
  // P1-E：新增 kind=route 可写可读，并入同一读口。
  const routeRec = recordJudgment('j1', { kind: 'route', summary: '意图路由 → event（ak7-event-time；高置信）', refs: { target: 'events.create', reasonCode: 'ak7-event-time' }, basis: ['规则：ak7-event-time'], source: 'chat.route' });
  assert.equal(routeRec.ok, true);
  assert.equal(readJudgmentLog('j1').items.length, 2);
  // 并入 judgments（其它来源用空数组注入；留痕读默认走 env 临时目录）
  const store = createMemoryStore({ filePath: path.join(dir, 'jlog-memory.json'), now: clock(), fts: false });
  store.save('j1', { text: '我住在上海', scope: 'global', certainty: 'stated' });
  const res = collectJudgments('j1', { store, ...emptyDeps, logEntries: undefined });
  assert.equal(res.ok, true);
  assert.equal(res.body.counts.claim, 1);
  assert.equal(res.body.counts.route, 1);
  const claim = res.body.items.find((it) => it.kind === 'claim');
  assert.equal(claim.summary, '聊天里纠正了无依据的完成态声明');
  assert.equal(claim.refs.turnId, 'turn-7');
  assert.deepEqual(claim.basis, ['chat.claim: artifact_unbacked corrected', '依据：本轮没有产物落库']);
  assert.equal(claim.source, 'chat.claim');
  const route = res.body.items.find((it) => it.kind === 'route');
  assert.equal(route.summary, '意图路由 → event（ak7-event-time；高置信）');
  assert.equal(route.refs.target, 'events.create');
  assert.equal(route.source, 'chat.route');
  assert.ok(!JSON.stringify(res.body.items).includes('别人的判断'));
});

// ────────────────────────────────────────────────────────────────────────────────────────────
// 3) 记忆质量 + 主题规则 + 幂等回填
// ────────────────────────────────────────────────────────────────────────────────────────────
test('quality：total/themed/unlabeled/types/pending/duplicateGroups/mergeCandidates/topicRules；applyRuleTopics 只写标签且幂等', async () => {
  const qstore = createMemoryStore({ filePath: path.join(dir, 'quality-memory.json'), now: clock(Date.parse('2026-12-14T03:00:00Z')), fts: false });
  const add = (text, extra = {}) => qstore.save('q1', { text, scope: 'global', certainty: 'stated', ...extra }).fact;
  const f1 = add('我喜欢喝美式', { topic: '饮食' });
  const f2 = add('我对花生过敏');
  const f3 = add('我下周三要交季度报告');
  const f4 = add('用户需在2026年12月16日（下周三）前提交季度报告');
  const f5 = add('我今年要减到60公斤', { type: 'goal' });
  const f6 = add('别再提年会', { type: 'taboo' });
  qstore.save('other', { text: '别人的记忆', scope: 'global', certainty: 'stated' });
  fs.writeFileSync(process.env.TOMORROW_EXTRACT_PATH, JSON.stringify({ version: 1, pending: [
    { actor: 'q1', id: 'p1', text: '年会的事了', type: 'taboo' },
    { actor: 'q1', id: 'p2', text: '什么来着', type: 'fact' },
    { actor: 'other', id: 'p3', text: '别人的候选', type: 'fact' },
  ] }));

  const before = memoryQualityFor('q1', { store: qstore });
  assert.equal(before.ok, true);
  const b = before.body;
  assert.equal(b.object, 'memoryQuality');
  assert.equal(b.total, 6);
  assert.equal(b.themed, 1);
  assert.equal(b.unlabeled, 5);
  assert.equal(b.unlabeledRatio, 0.1667);
  assert.deepEqual(b.types, { fact: 4, goal: 1, taboo: 1, preference: 0 });
  assert.equal(b.pendingCount, 2);
  assert.equal(b.active.total, 6);
  assert.equal(b.active.themed, 1);
  assert.equal(b.duplicateGroups.length, 1, '规则阈值 0.6 能认出季度报告那对重复');
  assert.deepEqual([...b.duplicateGroups[0].factIds].sort(), [f3.factId, f4.factId].sort());
  assert.ok(b.duplicateGroups[0].sim >= 0.6);
  assert.ok(Array.isArray(b.mergeCandidates), '模型候选对是只读列表（可为空）');
  for (const p of b.mergeCandidates) assert.ok(p.sim >= 0.3 && p.sim < 0.6);
  assert.equal(b.topicRules.wouldLabel, 4);
  assert.equal(b.topicRules.themedAfter, 5);
  assert.equal(b.topicRules.unlabeledAfter, 1);
  assert.equal(b.topicRules.unlabeledRatioAfter, 0.8333);
  assert.deepEqual(b.topicRules.byTopic, { 健康运动: 2, 工作: 2 });
  assert.ok(b.notes.some((n) => /topicRules/.test(n)));
  assert.ok(b.notes.some((n) => /MERGE/.test(n)));

  // 路由前：只读（store 里 topic 未被改）
  assert.equal(qstore.profileSnapshot('q1').state.facts.filter((f) => f.topic).length, 1, 'GET 统计不改盘');
  const rQ = getQuality(new Request('http://local/api/tomorrow/memory/quality'), {},
    { ownerSession: () => session('q1'), quality: () => memoryQualityFor('q1', { store: qstore }) });
  assert.equal(rQ.status, 200);
  assert.equal((await rQ.json()).object, 'memoryQuality');
  const rQD = getQuality(new Request('http://local/api/tomorrow/memory/quality'), {}, { ownerSession: denied });
  assert.equal(rQD.status, 401);
  const rQ503 = getQuality(new Request('http://local/api/tomorrow/memory/quality'), {}, { ownerSession: () => session('q1'), quality: () => ({ ok: false, code: 'storage_error', message: 'x' }) });
  assert.equal(rQ503.status, 503);

  // 幂等回填：只写 topic/topicAt/topicText；text/version/updatedAt 不变；第二次 0 条
  const snapBefore = new Map(qstore.profileSnapshot('q1').state.facts.map((f) => [f.factId, f]));
  const r1 = applyRuleTopics('q1', { store: qstore, now: Date.parse('2026-12-14T06:00:00Z') });
  assert.equal(r1.ok, true);
  assert.equal(r1.wouldLabel, 4);
  assert.equal(r1.labeled.length, 4);
  const factsAfter = qstore.profileSnapshot('q1').state.facts;
  for (const f of factsAfter) {
    if (!snapBefore.has(f.factId)) continue;
    const old = snapBefore.get(f.factId);
    assert.equal(f.text, old.text, '正文不变');
    assert.equal(f.version, old.version, '版本不变');
    assert.equal(f.updatedAt, old.updatedAt, 'updatedAt 不变');
    assert.equal(f.evidenceAt, old.evidenceAt, 'evidenceAt 不变');
  }
  const topicOf = (id) => factsAfter.find((f) => f.factId === id).topic;
  assert.equal(topicOf(f1.factId), '饮食');
  assert.equal(topicOf(f2.factId), '健康运动');
  assert.equal(topicOf(f3.factId), '工作');
  assert.equal(topicOf(f4.factId), '工作');
  assert.equal(topicOf(f5.factId), '健康运动');
  assert.equal(topicOf(f6.factId), undefined);
  const r2 = applyRuleTopics('q1', { store: qstore, now: Date.parse('2026-12-14T06:10:00Z') });
  assert.equal(r2.ok, true);
  assert.equal(r2.wouldLabel, 0);
  assert.equal(r2.labeled.length, 0, '幂等：第二次不再写');
  const after = memoryQualityFor('q1', { store: qstore }).body;
  assert.equal(after.themed, 5);
  assert.equal(after.unlabeled, 1);
  assert.equal(after.topicRules.wouldLabel, 0);
  assert.equal(after.topicRules.themedAfter, 5);
  assert.equal(after.duplicateGroups.length, 1, '回填主题不影响重复检测');
});

test('topics 保守规则表：常见生活/工作/健康/学习/财务/出行/家庭命中；无把握/垃圾留空', () => {
  const cases = {
    '我对花生过敏': '健康运动', '我周五要交季度报告': '工作', '我喜欢喝美式': '饮食',
    '我每天早上7点起床，晚上11点前睡觉': '健康运动', '我搬到上海了': '居住生活', '我老婆叫王丽': '家人朋友',
    '我每周三晚上练拳击': '健康运动', '2026年12月15日9点要上课': '学习成长', '我存钱买房': '钱和消费',
    '我的车是白色比亚迪': '居住生活', '王丽最爱郁金香': '兴趣爱好', '我喜欢蓝色': '兴趣爱好',
    '我答应过：以后不主动给你推餐厅了': '饮食', '用户希望提醒要早点发，不要发得太晚。': '日程安排',
    '用户的医生姓林。': '健康运动', '我养了一只叫麦冬的布偶猫，今年六岁': '居住生活',
    '用户想去兵马俑参观。': '出行旅行', '我的工牌号是 A-778': '工作', '李经理相关事项由用户负责催办': '工作',
    '用户的妻子是王丽': '家人朋友', '我今年要减到60公斤': '健康运动',
    '用户的爸爸喜欢钓鱼，周末常去城郊的湖。': '兴趣爱好',
  };
  for (const [text, topic] of Object.entries(cases)) assert.equal(ruleTopicFor(text), topic, text);
  for (const text of ['用户的名字是阿岚。', '用户给自己定了一个暗号，叫蓝鲸七号。', '年会的事了', '什么来着', '别推荐了', '今天天气不错', '']) assert.equal(ruleTopicFor(text), null, text);
});

// ────────────────────────────────────────────────────────────────────────────────────────────
// 4) 垃圾抽取过滤
// ────────────────────────────────────────────────────────────────────────────────────────────
test('垃圾过滤：碎片/纯时间/纯称呼/测试残留 → 垃圾；正常事实保留；splitForCommit 与 addPending 都不进记忆', async () => {
  const junk = ['年会的事了', '什么来着', '别推荐了', '嗯', '嗯嗯', '好的', '知道了', '谢谢', '明天下午三点', '下周三', '2026年12月15日', '王总', '我老婆', '产品经理', '哈哈哈', '好好好', '测试一下记住我喜欢喝美式', '冒烟测试：我住在北京', '测试口令是青柠七号', 'GA26测试，我每周四晚上打羽毛球', '   ', '的'];
  for (const t of junk) assert.equal(isJunkFact(t), true, '应判垃圾：' + t);
  const keep = ['我对花生过敏', '我周五要交季度报告', '我喜欢喝美式', '我喜欢喝美式不加糖', '我每天早上7点起床，晚上11点前睡觉', '我搬到上海了', '我老婆叫王丽', '我是产品经理', '我住在上海', '我每周三晚上练拳击', '2026年12月15日9点要上课', '我存钱买房', '王丽最爱郁金香', '我养了一只叫豆丁的橘猫，三岁了', '用户公司年会定在2027年1月18日，地点在苏州金鸡湖', '我答应过：以后不主动给你推餐厅了', '测试主题', '样例主题', '备份样例', '恢复后新增', '前项通过', '今年减到60公斤', '每周三晚上打羽毛球', '我离婚了', '我不吃辣', '提醒我明天买辣条', 'A1住在杭州'];
  for (const t of keep) assert.equal(isJunkFact(t), false, '正常事实必须保留：' + t);

  const fact = (text, extra = {}) => ({ text, type: 'fact', subject: 'self', certainty: 'stated', source: '对话抽取（模型 · 待确认）', ...extra });
  const { commit, pending } = splitForCommit([
    fact('我对花生过敏'), fact('我周五要交季度报告'), fact('我喜欢喝美式'),
    fact('年会的事了'), fact('什么来着'), fact('明天下午三点'), fact('王总'), fact('测试一下记住我喜欢喝美式'), fact('冒烟测试：我住在北京'), fact('哈哈哈'),
  ], '随便说点');
  assert.deepEqual([...commit, ...pending].map((f) => f.text), ['我对花生过敏', '我周五要交季度报告', '我喜欢喝美式']);
  assert.equal(commit.length, 3, '正常 stated 事实仍直写');
  assert.equal(pending.length, 0, '垃圾既不直写也不进待确认');

  // 实际候选落库点 extractStore.addPending（真实抽取带 originText）：垃圾不入队，正常入队
  const { addPending, listPending, clearPending } = await import('./extractStore.js');
  clearPending('g1');
  const r = addPending('g1', [fact('年会的事了', { type: 'taboo' }), fact('什么来着'), fact('明天下午三点'), fact('测试一下记住我喜欢喝美式'), fact('我对花生过敏'), fact('我周五要交季度报告')], { originText: '别再提年会的事了。测试一下记住我喜欢喝美式。' });
  assert.equal(r.ok, true);
  assert.equal(r.added, 2);
  assert.equal(r.dropped, 4);
  assert.deepEqual(listPending('g1').map((p) => p.text).sort(), ['我对花生过敏', '我周五要交季度报告'].sort());
  // 兼容：不带 originText 的内部/夹具调用不筛（保持旧语义；现有 extractStore/t25 测试锁住）
  const legacy = addPending('g2', [{ text: '恢复后新增' }]);
  assert.deepEqual(legacy, { ok: true, added: 1 });
  assert.equal(listPending('g2')[0].text, '恢复后新增');
  clearPending('g1'); clearPending('g2');
});
