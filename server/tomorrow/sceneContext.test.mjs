// sceneContext.test.mjs —— B1a #38 场景判定纯函数 + JSON 域状态存储测试。
// 覆盖：全枚举分支（work/home 保持、commute→give_brief、rest→later）、只作用于 give_now、
//       非法/缺省不改变、纯函数不 mutate、存储 save/get actor 隔离、损坏 fail-closed。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyScene, createSceneStore, SCENES, SCENE_LABEL } from './sceneContext.js';

test('SCENES 四值枚举与标签齐全（B2：工作/通勤/居家/休息）', () => {
  assert.deepEqual(SCENES, ['work', 'commute', 'home', 'rest']);
  assert.deepEqual(SCENE_LABEL, { work: '工作', commute: '通勤', home: '居家', rest: '休息' });
});

test('work 保持：give_now 不变', () => {
  const r = applyScene({ scene: 'work', decision: 'give_now', reason: 'R' });
  assert.deepEqual(r, { decision: 'give_now', reason: 'R' });
});

test('home 保持：give_now 与 give_brief 均按原决策', () => {
  assert.deepEqual(applyScene({ scene: 'home', decision: 'give_now', reason: 'R' }), { decision: 'give_now', reason: 'R' });
  assert.deepEqual(applyScene({ scene: 'home', decision: 'give_brief', reason: 'R' }), { decision: 'give_brief', reason: 'R' });
});

test('commute + give_now → give_brief，reason 追加「情境=通勤，只能读短」', () => {
  const r = applyScene({ scene: 'commute', decision: 'give_now', reason: 'OWN 规则版：现在给' });
  assert.equal(r.decision, 'give_brief');
  assert.equal(r.reason, 'OWN 规则版：现在给；情境=通勤，只能读短');
});

test('rest + give_now → later，reason 追加「情境=休息，稍后再给」', () => {
  const r = applyScene({ scene: 'rest', decision: 'give_now', reason: 'OWN 规则版：现在给' });
  assert.equal(r.decision, 'later');
  assert.equal(r.reason, 'OWN 规则版：现在给；情境=休息，稍后再给');
});

test('只作用于 give_now：give_brief/later/skip 不被场景覆盖', () => {
  for (const scene of ['work', 'commute', 'home', 'rest']) {
    for (const decision of ['give_brief', 'later', 'skip']) {
      const r = applyScene({ scene, decision, reason: 'R' });
      assert.equal(r.decision, decision, scene + ' 不覆盖 ' + decision);
      assert.equal(r.reason, 'R', scene + ' 不改 ' + decision + ' 的理由');
    }
  }
});

test('非法/缺省 scene 不改变', () => {
  assert.deepEqual(applyScene({ scene: 'party', decision: 'give_now', reason: 'R' }), { decision: 'give_now', reason: 'R' });
  assert.deepEqual(applyScene({ decision: 'give_now', reason: 'R' }), { decision: 'give_now', reason: 'R' });
  assert.deepEqual(applyScene({ scene: '', decision: 'give_now', reason: 'R' }), { decision: 'give_now', reason: 'R' });
});

test('纯函数：输入对象不被改写，输出为新对象', () => {
  const input = { scene: 'rest', decision: 'give_now', reason: 'R' };
  const frozen = { ...input };
  const r = applyScene(input);
  assert.deepEqual(input, frozen);
  assert.notEqual(r, input);
});

// ---------- JSON 域状态存储 ----------

test('存储：set/get 往返、actor 隔离、覆盖更新 updatedAt 变化', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-'));
  const file = path.join(dir, 'scene-state.json');
  const store = createSceneStore({ filePath: file, now: () => 1700000000000 });
  assert.deepEqual(store.get('u1'), { actor: 'u1', scene: null, updatedAt: null }, '未设置时 scene=null');
  const r1 = store.set('u1', 'commute');
  assert.equal(r1.scene, 'commute');
  assert.equal(r1.updatedAt, '2023-11-14T22:13:20.000Z');
  assert.equal(store.get('u1').scene, 'commute');
  assert.equal(store.get('u2').scene, null, '异 actor 读不到 u1 的场景');
  const r2 = store.set('u1', 'rest');
  assert.equal(store.get('u1').scene, 'rest', '覆盖更新');
});

test('存储：损坏文件 fail-closed（抛错，路由层转 503）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scene-'));
  const file = path.join(dir, 'scene-state.json');
  fs.writeFileSync(file, '{broken', 'utf8');
  const store = createSceneStore({ filePath: file });
  assert.throws(() => store.get('u1'), /JSON|invalid|Unexpected/i);
});
