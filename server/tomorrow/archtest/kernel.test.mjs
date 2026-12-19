// 调度内核「不断点」静态核对（cc 2026-12-08，AGENT-ROLES §6.3/§7）：
//   ① 登记表 ↔ 入口双向一致：kernel/jobs.js 每种作业的 entry 文件里必须真的经 runJob/runJobSync('<kind>') 进入；
//      代码里每处 runJob('<kind>') 都必须是登记过的作业、且该文件在它的 entry 里（不许绕开登记表私接）。
//   ② 模型调用面封闭：直接拿模型调用能力的模块（lib/llm、judge/modelAccess、judge/roleModel、ports/model、ports/structuredModel）
//      都要在 MODEL_CALLERS 里写明归属——主控对话回合（chat），或某种内核作业；新增一个没登记的直连 = 失败（先登记再接）。
//   ③ 作业的角色必须是角色登记表里的角色。
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { importEdges, runtimeSources } from './importGraph.mjs';
import { JOBS, LANES, WRITE_SCOPES, jobFlag } from '../kernel/jobs.js';
import { resolveRole } from '../judge/roleModel.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));

const MODEL_MODULES = new Set(['lib/llm.js', 'server/tomorrow/judge/modelAccess.js', 'server/tomorrow/judge/roleModel.js', 'server/ports/model.js', 'server/ports/structuredModel.js']);

// 归属：'port'（模型能力本身/转出口）、'chat'（主控对话回合内的调用）、'status'（只读模型状态不调用）、'legacy'（旧版 demo，不在在用路由上）、
// 或若干内核作业名（用 | 分隔）——这些模块的调用都发生在对应作业的 runJob 里。
export const MODEL_CALLERS = Object.freeze({
  'server/ports/model.js': 'port',
  'server/ports/structuredModel.js': 'port',
  'server/tomorrow/judge/modelAccess.js': 'port',
  'server/tomorrow/judge/roleModel.js': 'port',
  'server/tomorrow/readModels/capabilities.js': 'status',
  'app/api/state/route.js': 'status',
  'server/tomorrow/chat/reply.js': 'chat',
  'server/tomorrow/judge/semanticJudgement.js': 'chat', // 任务卡 20261217-02：主控·语义判断子任务（聊天回合内，P1 影子期只记录）
  'server/tomorrow/skills/engine.js': 'chat',
  'server/tomorrow/chat/admission.js': 'memory.extract|memory.maintain|memory.reconcile|memory.gloss',
  'server/tomorrow/memoryExtract.js': 'memory.extract',
  'server/tomorrow/memory/summaryService.js': 'memory.profile',
  'server/tomorrow/memory/diaryService.js': 'memory.diary',
  'server/tomorrow/memory/fileReader.js': 'memory.file',
  'server/tomorrow/agentTasks/executor.js': 'task.run',
  'server/tomorrow/readModels/proactiveShadow.js': 'proactive.shadow',
  'server/tomorrow/readModels/reminderVoice.js': 'proactive.voice', // 二总融合 M4：到点提醒主控补一句（只读，模板兜底）
  'server/tomorrow/readModels/verifier.js': 'verify.check',
  'server/tomorrow/judge/cardTopics.js': 'content.tck|content.cards',
  'server/tomorrow/readModels/tckGeneration.js': 'content.tck|content.cards',
  'server/tomorrow/judge/classify/labelProducer.js': 'content.tck|content.cards',
  'server/tomorrow/patternL2.js': 'content.insight',
  'server/tomorrow/fourSelf.js': 'content.insight',
  'server/tomorrow/riskL3.js': 'content.insight',
  'server/tomorrow/powerPressure.js': 'content.insight',
  'server/tomorrow/judge/layoutSuggestions.js': 'content.insight',
  'server/tomorrow/readModels/x9Ideas.js': 'content.insight',
  // P1 复盘/统计（2026-12-12）：周报/月报「打开时生成」= content.review 内核作业（L3 报告生成服务，规则版兜底不依赖模型）。
  'server/tomorrow/review/reportService.js': 'content.review',
  'lib/cards.js': 'legacy',
  'lib/memory.js': 'legacy',
});
const NON_JOB = new Set(['port', 'chat', 'status', 'legacy']);

const callsOf = (src) => [...src.matchAll(/\brunJob(?:Sync)?\(\s*['"]([\w.]+)['"]/g)].map((m) => m[1]);

test('登记表 → 入口：每种作业的 entry 文件都经 runJob/runJobSync 进入', () => {
  for (const [kind, spec] of Object.entries(JOBS)) {
    assert.ok(Array.isArray(spec.entry) && spec.entry.length, kind + ' 没有入口');
    for (const file of spec.entry) {
      const src = readFileSync(path.join(root, file), 'utf8');
      assert.ok(callsOf(src).includes(kind), `${file} 没有经 runJob('${kind}') 进入（登记了却没接上 = 断点）`);
    }
  }
});

test('入口 → 登记表：代码里每处 runJob 都是登记过的作业，且文件在它的 entry 里', () => {
  const seen = [];
  for (const file of runtimeSources(root)) {
    if (file.startsWith('server/tomorrow/kernel/')) continue;
    for (const kind of callsOf(readFileSync(path.join(root, file), 'utf8'))) {
      seen.push(kind);
      assert.ok(JOBS[kind], `${file} 调了没登记的作业 ${kind}`);
      assert.ok(JOBS[kind].entry.includes(file), `${file} 调了 ${kind}，但不在它的 entry 里（先在 kernel/jobs.js 登记入口）`);
    }
  }
  assert.deepEqual([...new Set(seen)].sort(), Object.keys(JOBS).sort(), '每种作业至少有一个真实入口');
});

test('模型调用面封闭：直连模型能力的模块都写明归属（主控回合或某种内核作业）', () => {
  const edges = importEdges(root);
  const direct = [...edges].filter(([file, to]) => [...to].some((t) => MODEL_MODULES.has(t))).map(([file]) => file).sort();
  const unknown = direct.filter((f) => !MODEL_CALLERS[f]);
  assert.deepEqual(unknown, [], '新增的模型直连没有登记归属：先在 kernel/jobs.js 登记作业并经 runJob 调用，再把模块写进 MODEL_CALLERS');
  for (const [file, owner] of Object.entries(MODEL_CALLERS)) {
    assert.ok(edges.has(file), 'MODEL_CALLERS 里的文件已不存在：' + file);
    if (NON_JOB.has(owner)) continue;
    for (const kind of owner.split('|')) assert.ok(JOBS[kind], `${file} 归属的作业 ${kind} 没登记`);
  }
});

test('作业的角色、车道、写权限都是登记过的值', () => {
  for (const [kind, spec] of Object.entries(JOBS)) {
    if (spec.role !== null) assert.doesNotThrow(() => resolveRole(spec.role, spec.task), kind + ' 的角色/任务 ' + spec.role + '.' + spec.task + ' 不在角色登记表');
    else assert.equal(spec.model, false, kind + '：不归任何角色的作业不能调模型');
    assert.ok(LANES[spec.lane], kind + ' 的车道不存在');
    assert.ok(spec.writes.every((w) => WRITE_SCOPES[w]), kind + ' 的写权限不在 WRITE_SCOPES');
    assert.ok(Number.isFinite(spec.priority) && typeof spec.model === 'boolean');
    assert.ok(!spec.writes.includes('push') || spec.role === 'chat', kind + '：只有主控能对用户说话');
    assert.equal(jobFlag(kind), spec.flag, kind + ' 登记的开关 ' + spec.flag + ' 不在 jobFlag 全集里（内核会忽略它）');
  }
});
