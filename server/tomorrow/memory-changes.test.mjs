// 基座补全 #3（2026-12-11）：最近因他的新说法过时的记忆 →【最近变了】，模型接得上新情况。
import test from 'node:test';
import assert from 'node:assert/strict';
import { recentChanges } from './memory/recentChanges.js';
import { prepareReply } from './chat/reply.js';

const NOW = Date.UTC(2026, 11, 11, 4);
const DAY = 86400000;
const gone = (id, text, said, ago, extra = {}) => ({ factId: id, actor: 'u1', text, expiresAt: NOW - ago, supersededBy: 'statement', supersededNote: { text: said, at: NOW - ago, reason: 'r' }, ...extra });

test('只挑 14 天内、因他的话过时、未被删/否认/高敏的，最新在前，最多 3 条', () => {
  const facts = [
    gone('a', '下周去上海出差', '上海不去了，改去杭州', DAY),
    gone('b', '在字节上班', '我跳槽到网易了', 3 * DAY),
    gone('c', '养了一只猫', '猫送人了', 20 * DAY),
    gone('d', '每天跑步', '最近不跑了', 0.1 * DAY),
    gone('e', '血压高', '血压正常了', DAY, { sensitivity: 'high' }),
    { factId: 'f', actor: 'u1', text: '喜欢咖啡', expiresAt: null },
    { ...gone('g', '老婆叫小美', 'x', DAY), supersededBy: 'merge' },
    gone('h', '周五聚餐', '聚餐取消', 2 * DAY),
  ];
  const r = recentChanges(facts, { now: NOW });
  assert.deepEqual(r.items.map((x) => x.factId), ['d', 'a', 'h']);
  assert.match(r.text, /^【最近变了】/);
  assert.match(r.text, /以前：下周去上海出差；昨天他说「上海不去了，改去杭州」/);
  assert.match(r.text, /以前：每天跑步；今天他说/);
  assert.doesNotMatch(r.text, /血压|猫|小美|咖啡/);
});

test('撤回过（restore 后不再 supersededBy）/ 没有变化 → 不出这一段', () => {
  assert.equal(recentChanges([{ factId: 'x', text: 't', expiresAt: null, restoredNote: {} }], { now: NOW }).text, '');
  assert.equal(recentChanges([], { now: NOW }).text, '');
});

test('prepareReply：给了 changesText 才进提示词；不给时提示词不变', () => {
  const history = [{ role: 'user', content: '帮我想想周末干嘛' }];
  const text = recentChanges([gone('a', '下周去上海出差', '上海不去了，改去杭州', DAY)], { now: NOW }).text;
  const sys = (x) => String(x.messages?.[0]?.content || '');
  const off = prepareReply({ history, noTools: true });
  const on = prepareReply({ history, noTools: true, changesText: text });
  assert.doesNotMatch(sys(off), /最近变了/);
  assert.match(sys(on), /【最近变了】[\s\S]*改去杭州/);
});
