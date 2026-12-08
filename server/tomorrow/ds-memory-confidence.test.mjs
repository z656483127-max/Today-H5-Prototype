// 18 置信度测试：四态基线 + 数值合成（搜索/引用/确认事件增量）+ 衰减到底→归档精华。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createMemoryStore} from './memory.js';
import {synthesizeConfidence, CONFIDENCE_WEIGHTS, CONFIDENCE_FLOOR} from './memory/confidence.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-conf-'));
  return { dir, filePath: path.join(dir, 'memory.json') };
}
const DAY = 86400000;

test('数值合成：四态基线正确；denied=0、taboo=1、无 decay 不衰减', () => {
  assert.equal(synthesizeConfidence({certainty: 'stated'}, 1000), 0.5);
  assert.equal(synthesizeConfidence({certainty: 'confirmed'}, 1000), 0.9);
  assert.equal(synthesizeConfidence({certainty: 'inferred'}, 1000), 0.3);
  assert.equal(synthesizeConfidence({certainty: 'denied'}, 1000), 0);
  assert.equal(synthesizeConfidence({type: 'taboo', certainty: 'stated', decay: 9, lastRefreshedAt: 0}, 1e12), 1);
  assert.equal(synthesizeConfidence({certainty: 'stated', decay: null, lastRefreshedAt: 0}, 1e12), 0.5);
  assert.equal(synthesizeConfidence(null), null);
  assert.equal(synthesizeConfidence({}, 1000), 0.5, '旧数据缺 certainty 按 stated 归一');
});

test('事件增量：搜索（热度复用）+ 引用 + 确认按权重合成并封顶 1', () => {
  const fact = {certainty: 'stated', heat: 10, confidenceBasis: {citations: 2, confirmations: 1}};
  const expected = Math.min(1, 0.5 + 10 * CONFIDENCE_WEIGHTS.search + 2 * CONFIDENCE_WEIGHTS.citation + 1 * CONFIDENCE_WEIGHTS.confirmation);
  assert.equal(synthesizeConfidence(fact, Date.now()), Math.round(expected * 10000) / 10000);
  const saturated = synthesizeConfidence({certainty: 'confirmed', heat: 1000, confidenceBasis: {citations: 100, confirmations: 100}});
  assert.equal(saturated, 1, '增量封顶 1');
});

test('衰减：带 decay 的事实随时间向 0 衰减；刷新时间重置衰减时钟', () => {
  const at = 1700000000000;
  assert.equal(synthesizeConfidence({certainty: 'stated', decay: Math.log(2), lastRefreshedAt: at}, at), 0.5);
  assert.equal(synthesizeConfidence({certainty: 'stated', decay: Math.log(2), lastRefreshedAt: at}, at + 2 * DAY), 0.125);
  const refreshed = synthesizeConfidence({certainty: 'stated', decay: Math.log(2), lastRefreshedAt: at + 2 * DAY}, at + 2 * DAY);
  assert.equal(refreshed, 0.5, '刷新时间重置衰减时钟');
  const decayed = synthesizeConfidence({certainty: 'stated', decay: Math.log(2), lastRefreshedAt: at}, at + 99 * DAY);
  assert.ok(decayed < CONFIDENCE_FLOOR, '衰减到底跌破归档阈值');
});

test('确认事件：save(certainty:confirmed) 记 confirmations+1，置信度达到 1；stated 保存不记', () => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  const f = store.save('a', {text: '我在海淀上班', scope: 'global', certainty: 'confirmed'}).fact;
  assert.equal(f.confidenceBasis.confirmations, 1);
  const got = store.get('a', f.factId).fact;
  assert.equal(got.confidenceBasis.confirmations, 1);
  assert.equal(synthesizeConfidence(got, Date.now()), 1); // 0.9 + 0.1 = 1
  const g = store.save('a', {text: '普通陈述', scope: 'global'}).fact;
  assert.deepEqual(g.confidenceBasis, {});
});

test('引用事件：saveProfile 的 basis 引用给源事实 citations+1（画像引用增量）', () => {
  const { filePath } = setup();
  const store = createMemoryStore({filePath});
  const f = store.save('a', {text: '我喜欢远程办公', scope: 'global'}).fact;
  const profile = {
    actor: 'a', kind: 'userFacts', profileId: 'facts-a', schemaVersion: 'store-profile/1', version: 0,
    updatedAt: new Date().toISOString(), expiresAt: null,
    generatedFrom: { sourceIds: [f.factId], fingerprints: ['ab'.repeat(32)] },
    facts: [{ key: 'work', value: '我喜欢远程办公', basis: [f.factId], certainty: 'stated', updatedAt: new Date().toISOString(), unknown: false }],
    tabooRefs: [],
  };
  const saved = store.saveProfile('a', profile);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const got = store.get('a', f.factId).fact;
  assert.equal(got.confidenceBasis.citations, 1);
  assert.equal(got.confidenceBasis.confirmations, undefined);
});

test('归档精华：衰减到底的事实 sweep 后移入 archive，读路径不再可见；denied 永不归档', () => {
  const { filePath } = setup();
  let clock = 1700000000000;
  const store = createMemoryStore({filePath, now: () => clock});
  const weak = store.save('a', {text: '很久以前的弱记忆', scope: 'global', decay: Math.log(2), lastRefreshedAt: clock}).fact;
  const denied = store.save('a', {text: '被否认的内容', scope: 'global', certainty: 'denied', decay: Math.log(2), lastRefreshedAt: clock}).fact;
  clock += 3 * DAY; // 0.5 · exp(-ln2·3) = 0.0625 < 0.2
  const swept = store.archiveSweep('a');
  assert.equal(swept.ok, true);
  assert.deepEqual(swept.archived, [weak.factId], 'denied 是明确否定依据，必须保留');
  const listed = store.list({actor: 'a', scope: 'global'}).items;
  assert.equal(listed.some(f => f.factId === weak.factId), false, '归档后 list 不可见');
  assert.equal(listed.some(f => f.factId === denied.factId), true);
  const archive = store.archived('a').items;
  assert.equal(archive.length, 1);
  assert.equal(archive[0].factId, weak.factId);
  assert.equal(archive[0].text, '很久以前的弱记忆');
  assert.equal(archive[0].certainty, 'stated');
  assert.equal(archive[0].reason, 'confidence_decayed');
  assert.ok(archive[0].confidence <= CONFIDENCE_FLOOR);
  // 归档持久化：新实例读回同一精华行
  const other = createMemoryStore({filePath, now: () => clock});
  assert.equal(other.archived('a').items.length, 1);
  assert.equal(other.list({actor: 'a', scope: 'global'}).items.length, 1);
});

test('flushHeat 顺带归档巡检：热度落盘与归档同一写事务', () => {
  const { filePath } = setup();
  let clock = 1700000000000;
  const store = createMemoryStore({filePath, now: () => clock});
  const weak = store.save('a', {text: '弱记忆', scope: 'global', decay: Math.log(2), lastRefreshedAt: clock}).fact;
  const hot = store.save('a', {text: '北京天气', scope: 'global'}).fact;
  store.search({actor: 'a', scope: 'global', q: '北京'});
  clock += 3 * DAY;
  const flushed = store.flushHeat();
  assert.equal(flushed.ok, true);
  assert.equal(store.archived('a').items.some(row => row.factId === weak.factId), true);
  const listed = store.list({actor: 'a', scope: 'global'}).items;
  assert.equal(listed.some(f => f.factId === weak.factId), false);
  assert.equal(listed.find(f => f.factId === hot.factId).heat, 1);
});
