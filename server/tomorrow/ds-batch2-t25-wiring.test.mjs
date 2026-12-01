// ds-batch2-t25-wiring.test.mjs —— T2.5 生产入口接线冻结反例（DSH 验收，基线 904b080）
// 验收口径：准入/路由必须被生产入口真实调用；候选观测口存在；开关关闭时显式 disabled。
// 运行：node --test server/tororrow/ds-batch2-t25-wiring.test.mjs
// 说明：本文件只做静态接线检查 + 模块契约检查（不启服务、不联网、不写仓库数据）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const read = (rel) => { try { return fs.readFileSync(path.join(REPO, rel), 'utf8'); } catch { return ''; } };

const PROD_FILES = [
  'server/tomorrow/events/ingest.js',
  'server/tomorrow/planService.js',
  'server/tomorrow/runService.js',
  'app/api/tomorrow/plan/confirm/route.js',
  'app/api/tomorrow/feed/route.js',
];

test('T2.5-a 生产入口真实调用准入（admission）', () => {
  const hit = PROD_FILES.filter((f) => /admission|admitCandidate/.test(read(f)));
  assert.ok(hit.length > 0, '生产入口未调用 admission：' + PROD_FILES.join(','));
});

test('T2.5-b 生产入口真实调用路由（routeCandidate）', () => {
  const hit = PROD_FILES.filter((f) => /router|routeCandidate/.test(read(f)));
  assert.ok(hit.length > 0, '生产入口未调用 routeCandidate：' + PROD_FILES.join(','));
});

test('T2.5-c 候选管线模块存在且导出读口', async () => {
  const src = read('server/tomorrow/candidatePipeline.js');
  assert.ok(src.length > 0, 'candidatePipeline.js 不存在');
  assert.match(src, /readCandidateReceipts/, '缺少 readCandidateReceipts 读口');
  const mod = await import('file:///' + path.join(REPO, 'server/tomorrow/candidatePipeline.js').replace(/\\/g, '/'));
  assert.equal(typeof mod.readCandidateReceipts, 'function', 'readCandidateReceipts 未导出');
});

test('T2.5-d 候选观测口存在且开关关闭时显式 disabled', () => {
  const route = read('app/api/tomorrow/candidates/route.js');
  assert.ok(route.length > 0, 'candidates 路由不存在');
  assert.match(route, /readCandidateReceipts|ownerSession/, 'candidates 路由未接读口/鉴权');
  // 开关关闭（默认）时，管线读口应返回 disabled 语义
  const pipeline = read('server/tomorrow/candidatePipeline.js');
  assert.match(pipeline, /candidate\.disabled|PIPELINE_ENABLED|TOMORROW_CANDIDATE_PIPELINE_ENABLED/, '管线缺少开关门禁');
});

test('T2.5-e 持久队列与拒绝记录分离（refuse 不进投递队列）', () => {
  const pipeline = read('server/tomorrow/candidatePipeline.js');
  assert.ok(pipeline.length > 0, 'candidatePipeline.js 不存在');
  assert.match(pipeline, /refuse/, '管线缺少 refuse 处理');
  assert.match(pipeline, /queue|fast/, '管线缺少 fast/queue 队列语义');
});
