// generate.test.mjs —— TCK 生成缝（任务卡⑨）：选题空/无素材 → 422，闸门+打包真跑，同内容同指纹。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateCard, cardIdOf, pickTopic, dayStamp } from './generate.mjs';
import { readZip } from './zip.mjs';

const ACTOR = 'demo-operator';
const NOW = new Date('2026-12-07T12:00:00.000Z');
const qaFact = (id, text) => ({ id, source: 'conversation', kind: 'qa', text, occurredAt: '2026-12-07T01:00:00.000Z', ref: { conversationId: 'main', messageId: id.split(':')[2] }, meta: { role: 'user' } });
const facts = [qaFact('conv:main:m1', '今天要交周报，帮我列个要点')];

test('无素材 → 422 no_facts；素材全空 → 422 no_topic（选题允许返回空）', async () => {
  const empty = await generateCard({ actor: ACTOR, now: NOW, facts: [] });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'tck.no_facts');
  assert.equal(empty.status, 422);
  const blank = await generateCard({ actor: ACTOR, now: NOW, facts: [{ ...qaFact('conv:main:m1', '   '), text: '   ' }] });
  assert.equal(blank.ok, false);
  assert.equal(blank.code, 'tck.no_topic');
  assert.equal(blank.status, 422);
});

test('真跑闸门+打包：合法产物 6 文件、hash 64 位、同内容同指纹（同 actor 同日幂等）', async () => {
  const first = await generateCard({ actor: ACTOR, now: NOW, facts });
  assert.equal(first.ok, true, JSON.stringify(first.errors ?? first));
  assert.equal(first.hash.length, 64);
  assert.equal(first.cardId, cardIdOf(ACTOR, NOW));
  assert.equal(first.manifest.id, first.cardId);
  assert.equal(first.manifest.name, '今天要交周报，帮我列个要点'.slice(0, 24));
  const files = readZip(first.zip);
  assert.deepEqual([...files.keys()], ['format.json', 'manifest.json', 'widget.mjs', 'widget.css', 'widget.properties.css', 'integrity.json']);
  const again = await generateCard({ actor: ACTOR, now: NOW, facts });
  assert.equal(again.hash, first.hash, '同内容同指纹');
  const otherDay = await generateCard({ actor: ACTOR, now: new Date('2026-12-08T12:00:00.000Z'), facts });
  assert.notEqual(otherDay.cardId, first.cardId, '不同本地日不同 id');
});

test('写卡不过闸门 → 502 stage=gate；写卡为空 → 502 tck.empty_source', async () => {
  const bad = await generateCard({ actor: ACTOR, now: NOW, facts, write: () => 'export default function C(){ return <div>hi</div>; }' });
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 502);
  assert.equal(bad.stage, 'gate');
  const none = await generateCard({ actor: ACTOR, now: NOW, facts, write: () => '' });
  assert.equal(none.ok, false);
  assert.equal(none.code, 'tck.empty_source');
});

test('选题占位：最新 qa 优先；无 qa 退回第一条', () => {
  assert.equal(pickTopic(facts, {}).title, '今天要交周报，帮我列个要点'.slice(0, 24));
  const memoryOnly = [{ ...facts[0], kind: 'memory', id: 'mem:f1' }];
  assert.equal(pickTopic(memoryOnly, {}).title, '今天要交周报，帮我列个要点'.slice(0, 24));
  assert.equal(pickTopic([{ ...facts[0], text: '  ' }], {}), null);
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(dayStamp(NOW)));
});
