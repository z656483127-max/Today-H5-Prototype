// 反馈学习层第三步：回复风格用上口味——「有帮助/不对（太啰嗦/太打扰/内容有误/判断不对）」+ 他直接说的「太长了/详细点」
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { replyStyleOf, replyStyleText } from './replyStyle.js';
import { prepareReply } from './chat/reply.js';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const day = (d) => new Date(NOW - d * 86400e3).toISOString();
const down = (reasons, d = 1) => ({ kind: 'rating', rating: 'down', reasons, createdAt: day(d) });

test('信号够才出提示：太啰嗦 2 次 → 先给结论 3 句内；只 1 次不出；他说「详细点」更多 → 说透', () => {
  assert.deepEqual(replyStyleOf([down(['too_verbose'])], [], { now: NOW }).hints, []);
  const s = replyStyleOf([down(['too_verbose']), down(['too_verbose', 'too_intrusive'])], [], { now: NOW });
  assert.match(s.hints[0], /先给结论，一般 3 句以内/);
  const mixed = replyStyleOf([down(['too_verbose'])], [{ text: '太长了', ts: day(1) }], { now: NOW });
  assert.equal(mixed.hints.length, 1, '反馈 1 次 + 他亲口说 1 次 = 2 次');
  const long = replyStyleOf([], [{ text: '详细点', ts: day(1) }, { text: '展开说说', ts: day(2) }], { now: NOW });
  assert.match(long.hints[0], /说透/);
  const old = replyStyleOf([down(['too_verbose'], 90), down(['too_verbose'], 91)], [], { now: NOW });
  assert.deepEqual(old.hints, [], '60 天前的不算');
  const essay = replyStyleOf([], [{ text: '我觉得这本书写得太长了，但是结构很好，人物刻画也很细腻，结尾那段尤其让我难忘，推荐给你', ts: day(1) }, { text: '太长了', ts: day(1) }], { now: NOW });
  assert.deepEqual(essay.hints, [], '长文里偶然出现的词不算');
});

test('太打扰 / 内容有误 / 判断不对 各 ≥2 次各出一条；没信号注入为空', () => {
  const s = replyStyleOf([down(['too_intrusive']), down(['too_intrusive']), down(['fact_error']), down(['fact_error']), down(['wrong_judgment']), down(['wrong_judgment'])], [], { now: NOW });
  assert.equal(s.hints.length, 3);
  assert.match(replyStyleText(s), /别追问他没问的[\s\S]*不确定的别说死[\s\S]*先用一句话确认/);
  assert.equal(replyStyleText(replyStyleOf([], [], { now: NOW })), '');
});

test('注入：学到的口味进系统提示的风格段，带同一条守卫；没有时提示逐字不变；人格档位与口味可叠加', () => {
  const history = [{ role: 'user', content: '帮我想想周末去哪' }];
  const base = prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: true });
  const same = prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: true, learnedStyle: '' });
  assert.equal(same.messages[0].content, base.messages[0].content);
  const text = replyStyleText(replyStyleOf([down(['too_verbose']), down(['too_verbose'])], [], { now: NOW }));
  const on = prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: true, learnedStyle: text });
  assert.match(on.messages[0].content, /【他的说话口味[\s\S]*先给结论[\s\S]*守卫：以上只改变你的表达方式/);
  const src = fs.readFileSync(new URL('./chat/context.js', import.meta.url), 'utf8');
  assert.match(src, /const learnedStyle = replay \? '' : readLearnedStyle\(actor\)/);
});
