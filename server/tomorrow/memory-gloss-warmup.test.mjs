import '../../scripts/test-isolated-store.mjs';
// memory-gloss-warmup.test.mjs —— inf INF-01 验收（2026-12-08）：检索注（gloss）不再因门槛永远不生成。
// 缺陷：两处入口都要求「历史原话总字数 ≥ episodeAllCap/2 = 30000 字」才写注；实测真实历史 232 条/3888 字，
// 门槛差 7.7 倍 → messages.json 800 条消息 gloss=0，检索档/memory_search 的索引增强全是死的。
// 修复：门槛 = min(全量档一半, 预热门槛 3000 字)。历史跨过 3000 字就开始逐句写注（提前于检索档切换）；
// 全量档被调小时门槛跟着提前。TOMORROW_MEMORY_GLOSS_MIN_CHARS 可调（调高省成本）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gloss-warmup-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

const {
  EPISODE_ALL_CAP, EPISODE_GLOSS_MIN_CHARS, episodeAllCap, episodeGlossMinChars, glossGateChars, shouldGlossHistory,
} = await import('./memory/episodes.js');
const { createMessageStore } = await import('./messageStore.js');
const { glossUtterance, maintainMemory } = await import('./chat/admission.js');

const textOf = (n) => '周' + '一'.repeat(40) + '第' + n + '件小事'.repeat(12); // 每条 ~107 字

// 真实历史规模：232 条/3888 字（inf 审计实测 beta05）。取 36 条 × 108 字 = 3888 字。
const REAL_HISTORY_CHARS = 3888;
const realHistory = Array.from({ length: 36 }, (_, i) => ({ text: 'x'.repeat(108), ts: new Date(Date.parse('2026-11-01T00:00:00Z') + i * 864e5).toISOString(), conversationId: 'c' + (i % 4) }));

test('INF-01 门槛口径：默认 3000 字预热门槛；旧 30000 字在真实历史 3888 字下永远达不到', () => {
  assert.equal(EPISODE_ALL_CAP, 60000);
  assert.equal(EPISODE_GLOSS_MIN_CHARS, 3000);
  assert.equal(glossGateChars({}), 3000, '默认：min(60000/2, 3000)');
  assert.equal(episodeAllCap({}), 60000);
  // 旧门槛 = 全量档一半；真实历史 3888 字 < 30000 → 旧代码恒 small_history（这就是缺陷）
  assert.ok(REAL_HISTORY_CHARS < episodeAllCap({}) / 2, '旧门槛 30000 > 真实历史 3888（缺陷成立）');
  assert.ok(REAL_HISTORY_CHARS >= glossGateChars({}), '新门槛 3000 ≤ 真实历史 3888（修复后开始写注）');
  assert.equal(shouldGlossHistory(realHistory), true);
});

test('INF-01 门槛可调：调小/调大/非法值都按安全口径生效；全量档调小时门槛跟着提前', () => {
  assert.equal(glossGateChars({ TOMORROW_MEMORY_GLOSS_MIN_CHARS: '100' }), 100);
  assert.equal(glossGateChars({ TOMORROW_MEMORY_GLOSS_MIN_CHARS: '50000' }), 30000, '仍受 episodeAllCap/2 约束');
  assert.equal(glossGateChars({ TOMORROW_EPISODE_ALL_CAP: '4000' }), 2000, '全量档 4000 → min(2000, 3000)');
  assert.equal(glossGateChars({ TOMORROW_MEMORY_GLOSS_MIN_CHARS: '0' }), 0, '0 = 不等历史，立刻写注');
  assert.equal(episodeGlossMinChars({ TOMORROW_MEMORY_GLOSS_MIN_CHARS: 'bad' }), 3000);
  assert.equal(episodeGlossMinChars({ TOMORROW_MEMORY_GLOSS_MIN_CHARS: '-5' }), 3000);
  assert.equal(shouldGlossHistory([{ text: 'x'.repeat(2999) }]), false, '低于门槛不花模型调用');
  assert.equal(shouldGlossHistory([{ text: 'x'.repeat(3000) }]), true);
});

test('INF-01 独立入口 glossUtterance：真实规模历史 3888 字 → 写注成功（旧代码会 small_history 跳过）', async () => {
  const actor = 'warm-owner-a';
  const messages = createMessageStore();
  realHistory.forEach((e, i) => messages.append({ actor, conversationId: e.conversationId, id: 'h' + i, role: 'user', text: e.text, ts: e.ts }));
  const said = textOf(1);
  const at = Date.parse('2026-12-02T10:00:00+08:00');
  messages.append({ actor, conversationId: 'main', id: 'cur1', role: 'user', text: said, ts: new Date(at).toISOString() });
  let calls = 0;
  const transport = async ({ messages: prompt }) => {
    calls++;
    assert.match(prompt[1].content, new RegExp('他刚说：' + said.slice(0, 6)));
    return { ok: true, content: JSON.stringify({ gloss: '成都出差 12月17号回来 返程' }) };
  };
  const r = await glossUtterance({ actor, text: said, conversationId: 'main', at, env: { TOMORROW_MEMORY_GLOSS_BACKFILL: '0' }, transport, messages });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.updated, true);
  assert.equal(calls, 1);
  assert.equal(messages.userEpisodes({ actor }).find((e) => e.text === said).gloss, '成都出差 12月17号回来 返程');
  // 对照：同一 actor 的历史低于门槛时仍明确跳过（不花成本；保留轻量用户零成本的原设计）
  const callsBefore = calls;
  const skipped = await glossUtterance({ actor, text: said, conversationId: 'main', at, env: { TOMORROW_MEMORY_GLOSS_BACKFILL: '0', TOMORROW_MEMORY_GLOSS_MIN_CHARS: '999999' }, transport, messages });
  assert.equal(skipped.skipped, 'small_history');
  assert.equal(calls, callsBefore, 'small_history 不得调模型');
});

test('INF-01 合并入口 maintainMemory：门槛从 30000 降到 3000 后走检索注分支并落注', async () => {
  const actor = 'warm-owner-b';
  const messages = createMessageStore();
  realHistory.forEach((e, i) => messages.append({ actor, conversationId: e.conversationId, id: 'k' + i, role: 'user', text: e.text, ts: e.ts }));
  const said = textOf(2);
  messages.append({ actor, conversationId: 'side', id: 'cur2', role: 'user', text: said, ts: new Date().toISOString() });
  const store = {
    list: () => ({ ok: true, items: [] }),
    profileSnapshot: () => ({ ok: false }),
    slotSupersedesToReview: () => [],
    labelSensitivity: () => ({ ok: true, labeled: [] }),
    reviewSlotSupersedes: () => ({ ok: true, restored: [] }),
    supersedeByStatement: () => ({ ok: true, superseded: [] }),
  };
  let prompts = 0;
  const transport = async ({ messages: prompt }) => {
    prompts++;
    assert.match(prompt[0].content, /检索注/);
    return { ok: true, content: JSON.stringify({ gloss: '检索注 测试 关键词' }) };
  };
  const out = await maintainMemory({
    actor, text: said, conversationId: 'side', at: Date.now(),
    env: { TOMORROW_MEMORY_STEWARD: '0', TOMORROW_MEMORY_SUPERSEDE: '0', TOMORROW_MEMORY_GLOSS_BACKFILL: '0' },
    transport, store, messages,
  });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.glossed, true);
  assert.equal(prompts, 1);
  assert.equal(messages.userEpisodes({ actor }).find((e) => e.text === said).gloss, '检索注 测试 关键词');
});
