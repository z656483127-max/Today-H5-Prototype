// H3 影子回流测试：同主题降级/异主题隔离/过期失效/撤回恢复/dismiss 不进影子（口径 EXP-H3）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFeedbackStore } from './feedback.js';
import { normalizeTopicText, topicKey, topicTextOfTask, shadowFor, SHADOW_VERSION, DEFAULT_SHADOW_TTL_MS } from './feedbackShadow.js';

function tmpStore(now) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h3-'));
  return { store: createFeedbackStore({ filePath: path.join(dir, 'state.json'), now }), dir };
}

const T0 = Date.parse('2026-11-27T10:00:00Z');
const taskA = { result: { items: [{ what: '把合作方案发给王总确认' }] }, description: '明天下午把合作方案发给王总确认' };
const taskB = { result: { items: [{ what: '把合作方案发给王总确认' }] }, description: '后天把合作方案发给王总确认' };
const taskOther = { result: { items: [{ what: '给财务报预算' }] }, description: '下周给财务报预算' };

test('规范化：同类两次输入同主题（时间表达被剥离）', () => {
  assert.equal(normalizeTopicText('明天下午把合作方案发给王总确认'), normalizeTopicText('后天把合作方案发给王总确认'));
  assert.equal(topicKey(topicTextOfTask(taskA)), topicKey(topicTextOfTask(taskB)));
  assert.notEqual(topicKey(topicTextOfTask(taskA)), topicKey(topicTextOfTask(taskOther)));
});

test('联系方式数字被剥离：换电话仍是同主题', () => {
  assert.equal(normalizeTopicText('联系王总 13800001234'), normalizeTopicText('联系王总 13911112222'));
});

test('同主题 not_interested 在有效期内 → 建议降级（影子，不改呈现）', () => {
  const { store } = tmpStore(() => T0);
  const r = store.recordFeedback({ feedbackId: 'fb-1', taskId: 't1', theme: topicKey(topicTextOfTask(taskA)), kind: 'not_interested', actor: 'demo' });
  assert.equal(r.ok, true);
  const s = shadowFor({ store, actor: 'demo', task: taskB, now: T0 + 1000 });
  assert.equal(s.version, SHADOW_VERSION);
  assert.equal(s.downgraded, true);
  assert.deepEqual(s.matchedFeedbackIds, ['fb-1']);
  assert.equal(s.expiresAt, new Date(T0 + DEFAULT_SHADOW_TTL_MS).toISOString());
});

test('异主题不降级（作用域隔离）', () => {
  const { store } = tmpStore(() => T0);
  store.recordFeedback({ feedbackId: 'fb-1', taskId: 't1', theme: topicKey(topicTextOfTask(taskA)), kind: 'not_interested', actor: 'demo' });
  const s = shadowFor({ store, actor: 'demo', task: taskOther, now: T0 + 1000 });
  assert.equal(s.downgraded, false);
});

test('不同 actor 不降级', () => {
  const { store } = tmpStore(() => T0);
  store.recordFeedback({ feedbackId: 'fb-1', taskId: 't1', theme: topicKey(topicTextOfTask(taskA)), kind: 'not_interested', actor: 'demo' });
  const s = shadowFor({ store, actor: 'other', task: taskB, now: T0 + 1000 });
  assert.equal(s.downgraded, false);
});

test('超过 TTL → 不降级', () => {
  const { store } = tmpStore(() => T0);
  store.recordFeedback({ feedbackId: 'fb-1', taskId: 't1', theme: topicKey(topicTextOfTask(taskA)), kind: 'not_interested', actor: 'demo' });
  const s = shadowFor({ store, actor: 'demo', task: taskB, now: T0 + DEFAULT_SHADOW_TTL_MS + 1 });
  assert.equal(s.downgraded, false);
  assert.equal(s.reason, 'no_active_shadow_feedback');
});

test('dismiss 不进影子（只作用于单卡）', () => {
  const { store } = tmpStore(() => T0);
  store.recordFeedback({ feedbackId: 'fb-1', taskId: 't1', theme: topicKey(topicTextOfTask(taskA)), kind: 'dismiss', actor: 'demo' });
  const s = shadowFor({ store, actor: 'demo', task: taskB, now: T0 + 1000 });
  assert.equal(s.downgraded, false);
});

test('撤回（删除反馈）→ 恢复不降级', () => {
  const { store } = tmpStore(() => T0);
  const r = store.recordFeedback({ feedbackId: 'fb-1', taskId: 't1', theme: topicKey(topicTextOfTask(taskA)), kind: 'not_interested', actor: 'demo' });
  assert.equal(r.ok, true);
  assert.equal(shadowFor({ store, actor: 'demo', task: taskB, now: T0 + 1000 }).downgraded, true);
  const rev = store.revokeFeedback({ feedbackId: 'fb-1', actor: 'demo' });
  assert.equal(rev.ok, true);
  assert.equal(shadowFor({ store, actor: 'demo', task: taskB, now: T0 + 1000 }).downgraded, false);
});

test('无主题文本 → no_topic 且不降级', () => {
  const { store } = tmpStore(() => T0);
  const s = shadowFor({ store, actor: 'demo', task: { result: { items: [{ what: '！' }] }, description: '...' }, now: T0 });
  assert.equal(s.downgraded, false);
  assert.equal(s.reason, 'no_topic');
});

test('业务编号和数量保持主题区分',()=>{
 assert.notEqual(topicKey('审核订单1001'),topicKey('审核订单1002'));
 assert.notEqual(topicKey('采购3台设备'),topicKey('采购5台设备'));
 assert.equal(topicKey('明天14:00整理方案'),topicKey('后天15:00整理方案'));
});
test('反馈未来时间及TTL边界不生效',()=>{
 const {store}=tmpStore(()=>T0);
 store.recordFeedback({feedbackId:'future',taskId:'t1',theme:topicKey(topicTextOfTask(taskA)),kind:'not_interested',actor:'demo'});
 assert.equal(shadowFor({store,actor:'demo',task:taskB,now:T0-1}).downgraded,false);
 assert.equal(shadowFor({store,actor:'demo',task:taskB,now:T0+DEFAULT_SHADOW_TTL_MS}).downgraded,false);
 assert.equal(shadowFor({store,actor:'demo',task:taskB,now:T0,ttlMs:0}).downgraded,false);
});
test('缺身份和非法时钟不扩大反馈作用域',()=>{
 const {store}=tmpStore(()=>T0);
 for(const context of [{actor:''},{actor:'demo',now:NaN},{actor:'demo',ttlMs:Infinity}]){
  const result=shadowFor({store,task:taskB,now:T0,...context});
  assert.equal(result.downgraded,false);
  assert.equal(result.reason,'invalid_shadow_context');
 }
});

