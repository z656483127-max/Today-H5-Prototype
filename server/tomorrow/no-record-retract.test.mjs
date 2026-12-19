// 卡 05 复核 H05：「刚说的这个别记」→ 回复前撤回本对话上一轮生成、还在待确认的候选；
// 自带内容的「别记这个：…」只管这一句，不撤上一轮；别的会话、窗口外的候选不动。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retract-'));
process.env.TOMORROW_EXTRACT_PATH = path.join(dir, 'extract-pending.json');
const { addPending, listAllPending, retractLatestTurnPending } = await import('./extractStore.js');
const { noRecordRefersBack } = await import('./memory/autoCommit.js');

test('只有不带内容的「别记」才指上一句', () => {
  for (const t of ['刚说的这个别记', '这条别记了', '别记', '忘掉']) assert.equal(noRecordRefersBack(t), true, t);
  for (const t of ['别记这个：我今天面试挂了', '不要记我住哪', '我最近在看房', '记一下明天交房租']) assert.equal(noRecordRefersBack(t), false, t);
});

test('撤回本对话最近一轮的待确认候选；更早的轮、别的会话保留', () => {
  addPending('u1', [{ text: '他在上海工作', certainty: 'stated' }], { originText: '我在上海工作', conversationId: 'c1', turnId: 't1' });
  addPending('u1', [{ text: '他最近在看房', certainty: 'stated' }], { originText: '我最近在看房', conversationId: 'c1', turnId: 't2' });
  addPending('u1', [{ text: '他养了一只猫', certainty: 'stated' }], { originText: '我养了一只猫', conversationId: 'c2', turnId: 't9' });
  const r = retractLatestTurnPending('u1', 'c1');
  assert.deepEqual(r.removed, ['他最近在看房']);
  const left = listAllPending('u1').map((p) => p.text).sort();
  assert.deepEqual(left, ['他养了一只猫', '他在上海工作']);
  assert.deepEqual(retractLatestTurnPending('u1', 'c-none').removed, []);
  assert.deepEqual(retractLatestTurnPending('u1', 'c1', { now: Date.now() + 3600e3 }).removed, [], '窗口外不撤');
});
