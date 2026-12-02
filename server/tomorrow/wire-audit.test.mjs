// Task C（lead）：同一 runId/taskId 对象链 + G13 五屏落点审计（不修改 A/B 业务文件）
// 用途：为 A/B 集成提供同对象 ID 的成功/拒绝/失败/重复/刷新 基线测试；核对 G13 五屏在四入口的落点。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { acceptRun, confirmRun, cancelRun, retryRun, runIdOf } = await import('./runService.js');
const { planTaskId } = await import('./planService.js');

function clear() { for (const t of store.tasks.list({ limit: 500 })) store.tasks.remove(t.id); }

test('同对象链：runId → taskId 由同一 operationId 派生稳定', () => {
  const opId = 'op-wire-1';
  const runId = runIdOf(opId);
  const taskId = planTaskId(opId);
  assert.equal(runId.slice(0, 4), 'run-');
  assert.equal(taskId.slice(0, 5), 'plan-');
  assert.notEqual(runId, taskId, 'run 与 task 不同前缀');
  // 确定性：同一 opId 两次派生一致
  assert.equal(runIdOf(opId), runId);
  assert.equal(planTaskId(opId), taskId);
});

test('成功路径：确认 → run.taskId === taskId === artifactId（成果体 result_json）', async () => {
  clear();
  const opId = 'op-wire-success';
  const a = acceptRun(store, { text: '明天上午整理项目方案，下午联系供应商确认报价', operationId: opId, actor: 'alice' });
  assert.equal(a.ok, true);
  const r = await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'alice' });
  assert.equal(r.ok, true);
  const taskId = planTaskId(opId);
  assert.equal(r.run.taskId, taskId, 'run.taskId === taskId');
  assert.equal(r.task.id, taskId, 'task.id === taskId');
  assert.equal(r.task.result && r.task.result.sourceText, '明天上午整理项目方案，下午联系供应商确认报价', 'artifactId(成果体)持久且同源');
  assert.equal(r.task.result.runId, a.run.id, '成果体回写 runId');
});

test('拒绝路径：cancel → run.cancelled，不建任务', async () => {
  clear();
  const opId = 'op-wire-reject';
  const a = acceptRun(store, { text: '明天下午联系供应商确认报价', operationId: opId, actor: 'alice' });
  const c = cancelRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(c.ok, true);
  assert.equal(c.run.status, 'cancelled');
  assert.equal(store.tasks.get(planTaskId(opId)), null, '拒绝不建任务');
});

test('失败路径：failed → retry → previewing → 再确认成功', async () => {
  clear();
  const opId = 'op-wire-fail';
  const a = acceptRun(store, { text: '明天上午开会', operationId: opId, actor: 'alice' });
  store.runs.updateStatus({ id: a.run.id, status: 'failed', error: 'injected' });
  const rt = retryRun(store, { runId: a.run.id, actor: 'alice' });
  assert.equal(rt.ok, true);
  assert.equal(rt.run.status, 'previewing');
  const r = await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'alice' });
  assert.equal(r.ok, true);
  assert.equal(r.run.taskId, planTaskId(opId));
});

test('重复路径：重复确认幂等，同一 taskId，不重复执行', async () => {
  clear();
  const opId = 'op-wire-dup';
  const a = acceptRun(store, { text: '明天上午整理项目方案', operationId: opId, actor: 'alice' });
  const r1 = await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'alice' });
  const r2 = await confirmRun(store, { draftVersion:1, runId: a.run.id, actor: 'alice' });
  assert.equal(r1.task.id, r2.task.id);
  assert.equal(r2.duplicate, true);
  assert.equal(store.tasks.list({ limit: 500 }).filter((t) => t.id === r1.task.id).length, 1);
});

test('刷新路径：读回 run 状态与 taskId 一致', () => {
  clear();
  const opId = 'op-wire-refresh';
  const a = acceptRun(store, { text: '明天上午整理项目方案，晚上复盘', operationId: opId, actor: 'alice' });
  const got = store.runs.get(a.run.id);
  assert.equal(got.status, 'previewing');
  assert.equal(got.text, '明天上午整理项目方案，晚上复盘');
  assert.equal(got.operationId, opId);
});

test('自审修复：重复受理同样返回 draft（客户端不误回退聊天）', () => {
  clear();
  const opId = 'op-wire-dup-draft';
  const a1 = acceptRun(store, { text: '明天上午整理项目方案', operationId: opId, actor: 'alice' });
  assert.ok(a1.draft && a1.draft.title, '首次受理返回 draft');
  const a2 = acceptRun(store, { text: '明天上午整理项目方案', operationId: opId, actor: 'alice' });
  assert.equal(a2.duplicate, true);
  assert.ok(a2.draft && a2.draft.title, '重复受理必须同样返回 draft');
});

test('G13 五屏落点审计：四入口 + 对应路由/服务存在', () => {
  const checks = [
    ['左对话·输入→预览', 'components/ChatPanel.jsx', ['planPreview', '整理预览']],
    ['今天·判断卡片', 'app/(shell)/today/page.jsx', ['feedList', '行动清单']],
    ['任务·成果与处置', 'app/(shell)/tasks/page.jsx', ['tasksList', 'disposition', '成果']],
    ['记忆·显式偏好', 'app/(shell)/memory/page.jsx', ['prefsList', '显式偏好']],
    ['路由·Run 受理', 'app/api/tomorrow/plan/route.js', ['previewPlan(session.actor']],
    ['路由·Run 确认/取消', 'app/api/tomorrow/plan/confirm/route.js', ['decidePlan(session.actor']],
    ['服务·Run 受理、确认、取消', 'server/tomorrow/application/plans.js', ['acceptConfiguredRun(', 'confirmRun(', 'cancelRun(']],
    ['路由·Run 读回', 'app/api/tomorrow/runs/[runId]/route.js', ['readbackRun']],
    ['路由·今日呈现', 'app/api/tomorrow/feed/route.js', ['readTodayFeed(v.actor']],
    ['服务·今日投递', 'server/tomorrow/application/feed.js', ['readJudgedFeed(input, brakeReviews)', 'feedResponse(']],
    ['读模型·今日上下文及判断', 'server/tomorrow/readModels/feed.js', ['buildDecideContext(', 'decideFeed(tasks, ctx)']],
    ['判断·单一入口（偏好简洁同口径）', 'server/tomorrow/judge/decide.js', ['judge4', "includes('简洁')"]],
  ];
  for (const [name, rel, markers] of checks) {
    const fp = path.join(ROOT, rel.replace(/\//g, path.sep));
    assert.ok(fs.existsSync(fp), name + ' 文件缺失: ' + rel);
    const content = fs.readFileSync(fp, 'utf8');
    for (const m of markers) {
      assert.ok(content.includes(m), name + ' 缺少标记: ' + m + ' @ ' + rel);
    }
  }
});
