import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { baselineLines, classify, compareBaseline, completeTarget, inspectEdges, root, scan, target, targetOptions } from './fiveLayers.mjs';
import { importEdges } from './importGraph.mjs';

test('批次预算显式选择统计范围，最终门禁仍校验两张图', () => {
  assert.deepEqual(targetOptions([]), { limit: 40, scope: 'both' });
  assert.deepEqual(targetOptions(['80']), { limit: 80, scope: 'both' });
  assert.deepEqual(targetOptions(['80', '--scope', 'originalScope']), { limit: 80, scope: 'originalScope' });
  for (const args of [['NaN'], ['-1'], ['80', '--scope'], ['80', '--scope', 'other']]) {
    assert.equal(targetOptions(args), null);
  }
});

test('聊天、日历、语音与画像的七个 HTTP 入口只依赖入口服务、呈现和公共契约', () => {
  const graph = importEdges(root);
  const routes = ['chat', ...['calendar', 'profile', 'atlas', 'voice/asr', 'voice/tts', 'voice/notes'].map(s => 'tomorrow/' + s)];
  const allowed = new Set([4, 5, 'infrastructure', 'shared-contract']);
  for (const name of routes) {
    const file = 'app/api/' + name + '/route.js';
    const dependencies = graph.get(file);
    assert.ok(dependencies?.size, file + ' 必须有可追踪的本地服务');
    for (const dep of dependencies) {
      assert.ok(allowed.has(classify(dep, true)), file + ' -> ' + dep);
      assert.ok(!/^server\/tomorrow\/voice(?:Http|Notes)\.js$/.test(dep), file + ' 不应绕回旧语音入口');
    }
  }
});

test('五层回归：全局跨级依赖按逐边清单只减不增', t => {
  const result = scan();
  assert.deepEqual(result.unclassified, [], '新增运行时模块需要归层');
  assert.deepEqual(result.contractImports, [], '共享值契约新增了对业务或 UI 模块的依赖');
  const known = readFileSync(new URL('./legacy-cross-edges.txt', import.meta.url), 'utf8')
    .split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  assert.equal(new Set(known).size, known.length, '重复的基线边');
  const diff = compareBaseline(known, baselineLines(result));
  assert.deepEqual(diff.added, [], '新增违规边须消除，逐条审核清单可查历史边');
  assert.deepEqual(diff.removed, [], '请从清单删除已经消除的边');
  t.diagnostic('原范围补图 ' + result.originalScope.length + '，完整运行时 ' + result.complete.length +
    '。目标 ≤' + target + '（完整运行时棘轮基线 ≤' + completeTarget + '）；可用 node server/tomorrow/archtest/fiveLayers.mjs --target 独立验收。');
});

test('收敛门禁：原范围跨级 ≤40 写死，完整运行时只减不增', () => {
  const result = scan();
  assert.ok(result.originalScope.length <= target,
    '原范围跨级 ' + result.originalScope.length + ' 条 > 目标 ' + target + '：新增跨级依赖须消除');
  assert.ok(result.complete.length <= completeTarget,
    '完整运行时跨级 ' + result.complete.length + ' 条 > 棘轮基线 ' + completeTarget +
    '：只允许逐批下调 completeTarget，不允许回升');
});

test('五层反例：新增边不能以同时删除另一条抵消', () => {
  const from = 'app/api/tomorrow/example/route.js';
  const a = 'server/tomorrow/feedback.js', b = 'server/tomorrow/messageStore.js';
  const before = inspectEdges(new Map([[from, new Set([a])]]));
  const after = inspectEdges(new Map([[from, new Set([b])]]));
  const diff = compareBaseline(baselineLines(before), baselineLines(after));
  assert.equal(before.originalScope.length, after.originalScope.length);
  assert.deepEqual(diff.added, ['originalScope', 'complete'].map(p => p + ' L5->L3 ' + from + ' -> ' + b));
  assert.deepEqual(diff.removed, ['originalScope', 'complete'].map(p => p + ' L5->L3 ' + from + ' -> ' + a));
});

test('五层反例：未登记模块、伪共享依赖及历史归类盲点均能识别', () => {
  const from = 'app/api/tomorrow/example/route.js', store = 'server/tomorrow/authn/ownerStore.js';
  const candidate = 'server/tomorrow/application/newFeature.js', contract = 'server/tomorrow/contracts/cardFeedback.js';
  const result = inspectEdges(new Map([[from, new Set([store])], [candidate, new Set()], [contract, new Set([store])]]));
  assert.deepEqual(result.unclassified, [candidate]);
  assert.deepEqual(result.contractImports, [contract + ' -> ' + store]);
  assert.deepEqual(result.complete, ['L5->L3 ' + from + ' -> ' + store]);
  assert.deepEqual(result.originalScope, []);
});

test('共享码表无浏览器注册与 HTTP 操作实现', () => {
  for (const file of ['lib/contracts/messageReactions.cjs', 'server/tomorrow/contracts/cardFeedback.js',
    'server/tomorrow/contracts/feedbackAxes.js', 'server/tomorrow/contracts/layoutSuggestions.js',
    'server/tomorrow/contracts/scenes.js', 'server/tomorrow/contracts/capacity.js',
    'server/tomorrow/contracts/memoryStrength.js']) {
    assert.equal(classify(file), 'shared-contract');
    const source = readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(source, /\b(?:window|document|fetch)\s*[.(]|\bfeedbackAction\s*:|\/api\/tomorrow\//);
  }
});
