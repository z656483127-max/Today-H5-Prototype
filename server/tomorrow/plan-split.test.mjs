// 一件事一条任务（cc 2026-12-06 全链审计）：采集刀拆成 N 件事，存储刀此前合成一条任务——
// dueAt 只取最早那件、推送按「任务+天」去重只推第一件、显著度在第一件过点后把整条判成「已过去」。
// 现在：各件事时间不同 → 确认时拆成各自一条任务；时间相同（同一场合的清单）→ 仍是一张清单。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-split-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dir, LEGACY_STORE_DIR: path.join(dir, 'legacy'), P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'), TOMORROW_PLANNER_MODE: 'rule', TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0', SCHEDULER_ENABLED: '0',
});
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
if (process.cwd() !== ROOT) process.chdir(ROOT);

const { storeForOwner } = await import('./authn/ownerStore.js');
const { acceptConfiguredRun, confirmRun, splitDraft } = await import('./runService.js');
const { duePushTargets } = await import('./pushGuardian.js');
const { taskSalience } = await import('./taskSalience.js');
const { generateChecklist } = await import('./rules.js');

const actor = 'split-owner';
const st = storeForOwner(actor);
async function confirmText(op, text) {
  const r = await acceptConfiguredRun(st, { text, operationId: op, actor });
  assert.equal(r.ok, true, JSON.stringify(r));
  return confirmRun(st, { runId: r.run.id, actor, draftVersion: r.draftVersion });
}

test('splitDraft：时间不同才拆；同时间的清单不拆；单件不拆', () => {
  assert.equal(splitDraft(generateChecklist('明天买牛奶，买面包').draft), null);
  assert.equal(splitDraft(generateChecklist('明天下午3点开会').draft), null);
  const parts = splitDraft(generateChecklist('明天上午买菜，下午取快递').draft);
  assert.deepEqual(parts.map((p) => [p.title, p.items.length, p.items[0].when]), [['买菜', 1, '明天上午'], ['取快递', 1, '明天下午']]);
  assert.deepEqual(parts[1].evidence.refs, ['item:0'], '每份子草案的证据引用与自己的事项对齐');
});

test('确认：两件不同时间的事 → 两条任务，各自名字/到期/成果；重复确认不多建', async () => {
  const c = await confirmText('op-split-1', '明天下午3点和老王开会然后晚上8点交报告');
  assert.equal(c.ok, true);
  assert.equal(c.siblingTaskIds.length, 1);
  const main = st.tasks.get(c.run.taskId); const sib = st.tasks.get(c.siblingTaskIds[0]);
  assert.equal(main.name, '跟老王开会'); assert.equal(sib.name, '交报告');
  assert.equal(sib.status, 'succeeded');
  assert.ok(Number(sib.dueAt) > Number(main.dueAt), '交报告的到期在开会之后，不再共用最早那个时间');
  const again = await confirmRun(st, { runId: c.run.id, actor, draftVersion: c.run.draftVersion });
  assert.equal(again.duplicate, true);
  assert.equal(st.tasks.list({ limit: 50 }).filter((t) => /^交报告$/.test(t.name)).length, 1);
});

test('推送与显著度跟着拆：开会过点后，交报告仍是待办、到点各推各的', async () => {
  const c = await confirmText('op-split-2', '后天上午9点开会，下午5点交报告');
  const main = st.tasks.get(c.run.taskId); const sib = st.tasks.get(c.siblingTaskIds[0]);
  const between = Number(main.dueAt) + 3 * 3600e3; // 开会过了 3 小时，报告还没到
  assert.equal(taskSalience(sib, { now: between }).open, true);
  assert.notEqual(taskSalience(sib, { now: between }).phase, 'review', '报告不能因为开会过点被判成已过去');
  const at = (ms) => duePushTargets({ actor, now: ms }).map((r) => r.taskId);
  assert.ok(at(Number(main.dueAt)).includes(main.id));
  assert.ok(at(Number(sib.dueAt)).includes(sib.id), '第二件事到点也进推送候选（此前按任务去重永远推不到）');
});

test('进程在主任务与兄弟任务之间退出：确认不报成功，重试确认时对账并补齐兄弟任务', async () => {
  const r = await acceptConfiguredRun(st, { text: '明天上午10点体检，晚上9点吃药', operationId: 'op-split-3', actor });
  let crashed = false;
  const crashing = { ...st, tasks: { ...st.tasks, create: (t) => { if (/-1$/.test(t.id) && !crashed) { crashed = true; throw new Error('进程退出'); } return st.tasks.create(t); } } };
  await assert.rejects(() => confirmRun(crashing, { runId: r.run.id, actor, draftVersion: r.draftVersion }), /进程退出/);
  const mainId = st.runs.get(r.run.id).taskId;
  assert.equal(st.tasks.get(mainId).status, 'succeeded', '主任务已落');
  assert.equal(st.tasks.get(mainId + '-1'), null, '兄弟任务没来得及建');
  const again = await confirmRun(st, { runId: r.run.id, actor, draftVersion: r.draftVersion });
  assert.equal(again.ok, true);
  assert.equal(st.tasks.get(mainId + '-1')?.name, '吃药', '重试确认补齐兄弟任务');
});

test('聊天里建的提醒落库后收口为已记下（不再永远「排队中」），到期照常', async () => {
  const { settleChatTask } = await import('./application/tasks.js');
  const id = 'task-chat-1';
  st.tasks.create({ id, name: '给妈妈打电话', status: 'queued', taskType: 'plan', createdAt: new Date().toISOString() });
  st.tasks.update(id, { dueAt: Date.parse('2026-12-08T20:00:00+08:00') });
  const r = await settleChatTask(st, id, '给妈妈打电话');
  assert.equal(r.ok, true);
  const t = st.tasks.get(id);
  assert.equal(t.status, 'succeeded');
  assert.equal(Number(t.dueAt), Date.parse('2026-12-08T20:00:00+08:00'));
  assert.equal(taskSalience(t, { now: Date.parse('2026-12-07T10:00:00+08:00') }).open, true, '收口≠办完：仍是待办');
});
