// 双向记忆·它答应过的事（cc 2026-12-07，按 Today【关于我自己】）：抽取口径 + 写入 + 下一个会话注入。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-commit-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { commitmentFrom, rememberCommitment, COMMITMENT_SOURCE } = await import('./application/agentCommitments.js');
const { createMemoryStore } = await import('./memory.js');
const { openChatTurn } = await import('./chat/turn.js');
const { prepareOwnerReply } = await import('./chat/context.js');

test('抽取：用户提了"以后怎么做" + 助手明确答应 → 记；其余一律不记', () => {
  const yes = [
    ['以后回答简短点，别啰嗦', '好，以后我先给结论，再按需展开。', '以后我先给结论，再按需展开'],
    ['下次别用那么多 emoji 了', '收到。下次我只用文字，不加表情。有别的想调的随时说', '下次我只用文字，不加表情'],
    ['以后叫我小林就行', '好的小林，以后我都这么叫你。', '以后我都这么叫你'],
    // 真模型实测原文（2026-12-07 交叉验证）：省主语
    ['以后回答我简短一点，先给结论，别铺垫', '好。以后先给结论，短说。\n\n现在有什么要办的？', '以后先给结论，短说'],
  ];
  for (const [u, r, want] of yes) assert.equal(commitmentFrom(u, r), want, u);
  const no = [
    ['今天好累', '以后我会多关心你的。'],                                   // 用户没提行为要求
    ['以后简短点', '好的，明白。'],                                          // 没有承诺句
    ['以后每天早上提醒我喝水', '好，以后我每天早上提醒你喝水。'],              // 做不到的承诺（定时提醒）不记
    ['以后简短点', '以后我先给结论可以吗？'],                                 // 问句不是承诺
    ['以后说重点', '以后我会'],                                              // 太短
    ['下次再聊这个', '好，下次再说吧。'],                                     // 推托不是承诺
  ];
  for (const [u, r] of no) assert.equal(commitmentFrom(u, r), null, u + ' / ' + r);
});

test('写入 + 下一个会话注入：subject=agent 进【关于我自己】；同一句不重复写', () => {
  const actor = 'commit-owner';
  const a = rememberCommitment(actor, '以后回答简短点', '好，以后我先给结论，再按需展开。');
  assert.equal(a.op, 'create');
  assert.equal(rememberCommitment(actor, '以后回答简短点', '好，以后我先给结论，再按需展开。').op, 'duplicate');
  const facts = createMemoryStore().list({ actor, scope: 'global' }).items;
  assert.equal(facts.length, 1);
  assert.equal(facts[0].subject, 'agent');
  assert.equal(facts[0].source, COMMITMENT_SOURCE);
  const turn = openChatTurn({ actor, conversationId: 'new-conv', turnId: 't1', text: '帮我看看这个方案', signal: new AbortController().signal });
  const reply = prepareOwnerReply({ ...turn, noTools: true });
  const sys = reply.messages[0].content;
  const at = sys.indexOf('【关于我自己】');
  assert.ok(at >= 0, '【关于我自己】这一节终于有内容了');
  assert.ok(sys.indexOf('我答应过：以后我先给结论') > at, sys.slice(at, at + 200));
});

test('接线：runChat 在保存回复前记承诺并把 memory.updated(via=agent_commitment) 收进本轮 receipts，规则档不记', () => {
  const src = fs.readFileSync(new URL('./application/chat.js', import.meta.url), 'utf8');
  const commitIdx = src.indexOf('rememberCommitment(actor, turn.text, text)');
  const saveIdx = src.indexOf('const assistant = turn.saveReply(text, mode, generated.suite || null, receiptCollector.finish())');
  const completedIdx = src.indexOf("emit('turn.completed', { turnId, messageId: assistant.item.id");
  assert.ok(commitIdx > 0 && saveIdx > commitIdx, '先记承诺/收集回执（task-116），再 saveReply 把 receipts 一并落库');
  const guardIdx = src.lastIndexOf("if (mode !== 'rule')", commitIdx);
  assert.ok(guardIdx > 0 && guardIdx < commitIdx, '承诺只在非规则档记');
  const preSave = src.slice(guardIdx, saveIdx);
  assert.match(preSave, /mode !== 'rule'[\s\S]*via: 'agent_commitment'/, '只有真实/模拟回复档记承诺，规则档不记');
  assert.match(preSave, /emitDeferred\(deferredBeforeEmotion\)\('memory\.updated'/, '回执先收进 collector（saveReply 前）');
  assert.match(preSave, /admitMemory\(turn, signal, emitDeferred\(deferredAfterEmotion\), text, \{ holdLock: true \}\)/, 'task-118：auto 直写等待必须在会话锁内完成（saveReply 前不放锁）');
  const admitStart = src.indexOf('async function admitMemory(');
  const admitBody = src.slice(admitStart, src.indexOf('function emitEmotion', admitStart));
  assert.match(admitBody, /const holdLock = admitOptions\.holdLock === true/, 'admitMemory 支持 holdLock 选项（保留旧签名兼容）');
  assert.match(admitBody, /if \(!holdLock\) \{\s*if \(autoCommitEnabled\(\)\) \{ try \{ turn\.release\(\); \}/, '提前放锁只保留在回复/回执已落盘后的收尾路径（非 holdLock）');
  assert.ok(completedIdx > saveIdx, 'turn.completed 仍在回复落盘之后');
  const postComplete = src.slice(completedIdx, completedIdx + 1200);
  assert.match(postComplete, /for \(const \[event, data\] of deferredBeforeEmotion\)/, '真实 SSE 仍在 turn.completed 之后补发（live 时序不变）');
});

test('M-1：同一承诺换个说法不重复堆积；不同承诺照常写', async () => {
  const { sameCommitment } = await import('./application/agentCommitments.js');
  assert.equal(sameCommitment('我答应过：以后先给结论，短说', '以后我先给结论，再按需展开'), true);
  assert.equal(sameCommitment('以后先给结论', '以后都叫你小林'), false);
  const actor = 'commit-m1';
  const a = rememberCommitment(actor, '以后回答简短点', '好，以后先给结论，短说。');
  const b = rememberCommitment(actor, '以后简短点', '好的，以后我先给结论，短一点说。');
  const c = rememberCommitment(actor, '以后叫我小林', '好的，以后我都这么叫你小林。');
  assert.equal(a.op, 'create'); assert.equal(b.op, 'duplicate'); assert.equal(b.factId, a.factId); assert.equal(c.op, 'create');
  const items = createMemoryStore().list({ actor, scope: 'global' }).items.filter((f) => f.subject === 'agent');
  assert.equal(items.length, 2);
});
