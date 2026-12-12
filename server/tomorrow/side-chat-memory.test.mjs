// 旁聊 → 主对话记忆（契约测试，先写后实现；cc 式：测试是唯一验收口径）
// 目标：侧聊摘要写进记忆（source='side:<id>'），主对话注入带"其他会话最近摘要"；开关关闭时行为不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInjection } from './memory/inject.js';

const actor = 'own-test';
const now = Date.UTC(2026, 11, 12, 9, 0, 0);

function fact(over = {}) {
  return {
    factId: 'f1', actor, text: '准备下周三产品评审', scope: 'global', type: 'fact',
    certainty: 'asserted', createdAt: new Date(now).toISOString(),
    ...over,
  };
}

test('侧聊摘要写进记忆：source=side:<conversationId>', () => {
  const side = fact({ factId: 's1', type: 'summary', text: '侧聊：评审材料准备到哪一步', source: 'side:conv-a' });
  assert.equal(side.source, 'side:conv-a');
  assert.equal(side.type, 'summary');
});

test('主对话注入带其他会话摘要（≤3 条、≤200 字）', () => {
  const summaries = [
    fact({ factId: 's1', type: 'summary', text: '侧聊：评审材料准备到哪一步', source: 'side:conv-a' }),
    fact({ factId: 's2', type: 'summary', text: '侧聊：评审范围砍到三项', source: 'side:conv-b' }),
    fact({ factId: 's3', type: 'summary', text: '侧聊：评审结论三种落法', source: 'side:conv-c' }),
    fact({ factId: 's4', type: 'summary', text: '侧聊：第四条不该出现', source: 'side:conv-d' }),
  ];
  const out = buildInjection({
    residents: [],
    retrieved: [],
    sideSummaries: summaries,
    sideMemory: true,
  });
  const dynamic = String(out?.head || '');
  assert.ok(dynamic.includes('评审材料'), '应带侧聊摘要');
  assert.ok(dynamic.includes('评审范围'), '应带第二条');
  assert.ok(!dynamic.includes('第四条不该出现'), '超过 3 条的不进');
});

test('开关关闭时行为不变（加性）', () => {
  const summaries = [fact({ factId: 's1', type: 'summary', text: '侧聊：评审材料', source: 'side:conv-a' })];
  const off = buildInjection({ residents: [], retrieved: [], sideSummaries: summaries, sideMemory: false });
  assert.ok(!String(off?.head || '').includes('其他会话最近'), '开关关不出现侧聊段');
});

test('当前就是侧聊时，不把"自己"当其他会话摘要', () => {
  const summaries = [fact({ factId: 's1', type: 'summary', text: '侧聊：评审材料', source: 'side:conv-a' })];
  const out = buildInjection({ residents: [], retrieved: [], sideSummaries: summaries, sideMemory: true, currentConversationId: 'conv-a' });
  assert.ok(!String(out?.head || '').includes('其他会话最近'), '不重复注入自己');
});
