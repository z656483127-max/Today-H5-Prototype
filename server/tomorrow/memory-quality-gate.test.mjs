// 第三轮 P0-quality（2026-12-14）：只记陈述性自述——问句/寒暄/纯请求不直写（问句保留待确认，寒暄/垃圾不进馆）。
// 事故回归：AUTO_COMMIT=1 下「我睡得好不好」「你好」「我是做什么工作的」被自动抽取/直写进生产 facts。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  autoCommitEligible, splitForCommit, isJunkFact,
  isQuestionLike, isGreetingOrAck, isRequestLike, isExplicitRemember,
} from './memory/autoCommit.js';
import { sideSemanticGate } from './memory/sideSemanticGate.js';

const fact = (text, extra = {}) => ({ text, type: 'fact', subject: 'self', certainty: 'stated', source: '对话抽取（模型 · 待确认）', ...extra });

test('P0-quality 非陈述判定：问句（含 A 不 A/疑问词/问号）、寒暄、纯请求', () => {
  for (const t of ['我睡得好不好', '我是做什么工作的', '我住在哪个城市', '我有什么忌口', '我是不是太胖了？', '今天天气怎么样', '你吃了吗', '我几点睡觉', '我妈妈生日什么时候', '请问我住哪', '我住哪', '我有没有车', '在吗']) {
    assert.equal(isQuestionLike(t), true, '问句：' + t);
  }
  for (const t of ['我对花生过敏', '我周五要交季度报告', '我喜欢喝美式', '我搬到上海了', '我老婆叫王丽', '我是产品经理', '我什么都能吃', '哪怕下雨我也去', '我不吃辣', '今年减到60公斤']) {
    assert.equal(isQuestionLike(t), false, '陈述不是问句：' + t);
  }
  for (const t of ['你好', '您好', '早上好', '晚上好', '在吗', '谢谢', '嗯嗯', '好的', '知道了', 'hello', 'Hi', '哈哈哈哈']) {
    assert.equal(isGreetingOrAck(t), true, '寒暄/应答：' + t);
  }
  for (const t of ['你好，我叫张三', '我对花生过敏', '我喜欢喝美式', '早安，我昨晚上没睡好']) assert.equal(isGreetingOrAck(t), false, '非纯寒暄：' + t);
  for (const t of ['帮我查一下明天天气', '提醒我明天交房租', '请帮我看看这个文件', '告诉我几点开会', '帮我做一份周报']) assert.equal(isRequestLike(t), true, '请求：' + t);
  for (const t of ['我周五要交季度报告', '我答应过：以后不主动给你推餐厅了', '我女儿让我帮她买书', '我对芒果过敏']) assert.equal(isRequestLike(t), false, '非请求：' + t);
  assert.equal(isExplicitRemember('记住：我喜欢喝美式'), true);
  assert.equal(isExplicitRemember('帮我记一下：我的车牌是沪K88888'), true);
  assert.equal(isExplicitRemember('帮我查一下明天天气'), false);
});

test('P0-quality autoCommitEligible：问句/寒暄/请求不直写；从问句/寒暄/请求抽出的候选也不直写；陈述性自述照常', () => {
  // 事故三问句：候选本身是问句 / 原话是问句，都不得直写
  assert.equal(autoCommitEligible(fact('我睡得好不好'), '我睡得好不好'), false);
  assert.equal(autoCommitEligible(fact('我是做什么工作的'), '我是做什么工作的'), false);
  assert.equal(autoCommitEligible(fact('你好'), '你好'), false);
  assert.equal(autoCommitEligible(fact('用户睡眠质量不好'), '我睡得好不好'), false, '问句原话抽出的陈述候选不直写（推断待确认）');
  assert.equal(autoCommitEligible(fact('用户是产品经理'), '我是做什么工作的'), false, '问句原话抽出的陈述候选不直写');
  assert.equal(autoCommitEligible(fact('用户今天心情不错'), '你好'), false, '寒暄原话抽出的候选不直写');
  assert.equal(autoCommitEligible(fact('用户住在杭州'), '帮我查一下杭州'), false, '纯请求原话抽出的候选不直写');
  // 陈述性自述照常（含第三方 other）
  assert.equal(autoCommitEligible(fact('用户住在杭州'), '我住在杭州'), true);
  assert.equal(autoCommitEligible(fact('用户是产品经理'), '我是产品经理'), true);
  assert.equal(autoCommitEligible(fact('我对花生过敏'), '我对花生过敏'), true);
  assert.equal(autoCommitEligible(fact('用户的妻子王丽喜欢郁金香', { subject: 'other' }), '我老婆王丽喜欢郁金香'), true);
  // 明说「记住/记一下」→ 仍是记忆指令，可直写（既有契约不破）
  assert.equal(autoCommitEligible(fact('用户喜欢喝美式'), '记住：我喜欢喝美式'), true);
  assert.equal(autoCommitEligible(fact('用户的车牌是沪K88888'), '帮我记一下：我的车牌是沪K88888'), true);
});

test('P0-quality splitForCommit：问句不直写（保留待确认）；寒暄/垃圾两者都不进；陈述仍直写', () => {
  const q = splitForCommit([fact('我睡得好不好'), fact('我是做什么工作的'), fact('我是不是太胖了？'), fact('你好'), fact('早上好')], '我睡得好不好');
  assert.equal(q.commit.length, 0, '问句/寒暄一条都不直写');
  assert.equal(q.pending.some((f) => f.text === '你好' || f.text === '早上好'), false, '寒暄不进待确认');
  assert.equal(q.pending.filter((f) => /睡得好不好|做什么工作|太胖了/.test(f.text)).length, 3, '问句候选保留待确认（不静默丢给用户确认的机会；既有契约）');
  const ok = splitForCommit([fact('我对花生过敏'), fact('我喜欢喝美式'), fact('我搬到上海了')], '我对花生过敏，我喜欢喝美式，我搬到上海了');
  assert.deepEqual(ok.commit.map((f) => f.text), ['我对花生过敏', '我喜欢喝美式', '我搬到上海了']);
  assert.equal(ok.pending.length, 0);
  // 从问句原话来的陈述候选：不直写（进待确认），不是提交
  const fromQ = splitForCommit([fact('用户睡眠质量不好')], '我睡得好不好');
  assert.equal(fromQ.commit.length, 0, '问句原话候选不直写');
  assert.equal(fromQ.pending.length, 1);
  // 寒暄/应答判垃圾（原本 JUNK_ACK 只覆盖部分；补 早上好/在吗）
  for (const t of ['你好', '早上好', '在吗', '谢谢']) assert.equal(isJunkFact(t), true, '寒暄垃圾：' + t);
  for (const t of ['我对花生过敏', '我周五要交季度报告', '我搬到上海了', '我老婆叫王丽', '我是产品经理', '我什么都能吃', '我睡得好不好']) assert.equal(isJunkFact(t), false, '不误杀：' + t);
});

test('P0-quality sideSemanticGate：侧聊问句/寒暄/纯请求不写；既有陈述/带结论事实照写', () => {
  for (const t of ['我睡得好不好', '你好', '您好', '早上好', '在吗', '谢谢', '帮我查一下明天天气', '我是做什么工作的', '我是做什么工作的？']) {
    assert.equal(sideSemanticGate(t), false, '侧聊不写：' + t);
  }
  for (const t of ['我的发布会定在 12 月 20 日，地点是杭州西溪', '材料截止是今天 15:00，已经过了三个半小时 → 材料还没到位', '我们公司年会定在 1 月 18 日，在苏州金鸡湖 → 记下了。要不要顺便订酒店？', '我对花生过敏', '我搬到上海了']) {
    assert.equal(sideSemanticGate(t), true, '正常事实照写：' + t);
  }
  assert.equal(sideSemanticGate('我睡得好不好 → 你之前说过睡得不好'), false, '问句带结论也不写');
});
