// TCK 今日卡质量（真实 DeepSeek 评测暴露的 8 类问题）：素材时间时区 / 写卡禁忌泄漏 / 同日重复 / 旧相对时间被照抄 /
// 编造用户状态与说教口吻 / 素材标签上卡 / 模板与冷启动卡口吻 / 24 小时内到期任务豁免"已提醒"。模型全部用桩，不发真实请求。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localTimeText } from './businessDay.js';
import { buildTopicPrompt, validateTopics, selectCardTopics, stripRelativeTime, cleanTheme } from './judge/cardTopics.js';
import {
  buildWritePrompt, factCheck, contentLeaks, assistantLeaks, normalizeCnNumerals, tabooHitsIn, templateSource, starterSource, starterCard,
  writeTckCard, generateTckCards, extractCode, factDisplayText, STARTER,
} from './generate/tckCard.js';
import { buildTckb } from '../tck/bundler.mjs';

delete process.env.TOMORROW_BUSINESS_TZ; // 业务时区走默认 Asia/Shanghai

const NOW_TEXT = '2026-12-06 18:30 周日（Asia/Shanghai, UTC+08:00）';
const fact = (id, text, occurredAt, kind = 'qa') => ({ id, source: kind === 'task' ? 'task' : 'conversation', kind, text, occurredAt });
const stub = (...outs) => { let i = 0; const calls = []; return { calls, async complete(a) { calls.push(a); const o = outs[Math.min(i++, outs.length - 1)]; return typeof o === 'function' ? o(a) : o; } }; };
const fakeBuild = async () => ({ ok: true, hash: 'h'.repeat(64), zip: Buffer.from('z'), manifest: { id: 'card.x', name: 'x' } });
/** 最小合规卡片源码（文字可替换），用于桩模型输出。 */
const card = ({ name = '季度复盘 PPT', summary = '季度复盘 PPT', payload = '帮我排一下季度复盘 PPT', body = '季度复盘 PPT' } = {}) => '```tsx\n' + `import { Action, defineManifest, defineSlots, useResolvedSlots } from '@tomorrow/tck';
const slots = defineSlots({ actions: { defaultValue: [{ id: 'continue', label: '接着聊', action: 'chat.composer.fill', payload: { text: ${JSON.stringify(payload)} } }] }, updatedAt: { defaultValue: null } });
export const manifest = defineManifest({ type: 'feed', layout: 'auto-height', id: 'card', name: ${JSON.stringify(name)}, version: '0.1.0', summary: ${JSON.stringify(summary)}, slots });
export default function Card() {
  const { actions } = useResolvedSlots(slots);
  return (<div className="flex size-full flex-col p-4 text-[13px] tck-coarse:text-[16px]"><p className="text-black/60">${body}</p>
    {actions.map((a) => (<Action key={a.id} id={a.id} action={a.action} payload={a.payload}>{a.label}</Action>))}</div>);
}` + '\n```';
const listLines = (s, header) => { const at = s.indexOf(header); if (at < 0) return []; return s.slice(at).split('\n\n')[0].split('\n').filter((l) => l.startsWith('- ')); };

// ---- ① 素材时间按业务时区 ----
test('① 素材时间：localTimeText 按业务时区输出 MM-DD HH:mm；非法时间为空、非法时区回落上海', () => {
  assert.equal(localTimeText('2026-12-06T10:10:00Z'), '12-06 18:10');
  assert.equal(localTimeText('2026-12-06T16:30:00.000Z'), '12-07 00:30', '跨日按业务日');
  assert.equal(localTimeText('2026-12-06T10:10:00Z', 'UTC'), '12-06 10:10');
  assert.equal(localTimeText('2026-12-06T10:10:00Z', 'Not/AZone'), '12-06 18:10');
  assert.equal(localTimeText('not a time'), '');
  assert.equal(localTimeText(undefined), '');
});

test('① 选题/写卡 prompt 与模板卡用业务时区时间，不再出现 UTC 钟点', () => {
  const facts = [fact('conv:m:1', '用户：西湖边的酒店订哪家', '2026-12-06T10:10:00Z'), fact('conv:m:2', '用户：周四交季度 PPT', '2026-12-05T17:30:00Z')];
  const topic = JSON.stringify(buildTopicPrompt({ facts, feedItems: [], nowText: NOW_TEXT }));
  assert.match(topic, /\[conv:m:1\] \(qa · 12-06 18:10\)/);
  assert.match(topic, /\[conv:m:2\] \(qa · 12-06 01:30\)/);
  assert.doesNotMatch(topic, /2026-12-06 10:10|12-05 17:30/);
  const write = JSON.stringify(buildWritePrompt({ topic: { title: 't' }, facts, nowText: NOW_TEXT }));
  assert.match(write, /今天 18:10/); assert.doesNotMatch(write, /2026-12-06 10:10/);
  const src = templateSource({ topic: { title: '季度 PPT' }, facts: [facts[1]] });
  assert.match(src, /"12\/06"/, '模板卡日期按业务时区（UTC 12-05 17:30 = 上海 12-06）');
  assert.doesNotMatch(src, /"12\/05"/);
});

test('① 事实核对：带时区的素材时间只认业务时区钟点（UTC 钟点算编造）；不带时区的按字面', () => {
  const facts = [fact('conv:m:1', '用户：订酒店', '2026-12-06T10:25:00Z')];
  assert.deepEqual(factCheck('<p>今天 18:25 聊过</p>', { facts, nowText: NOW_TEXT }), []);
  assert.deepEqual(factCheck('<p>今天 10:25 聊过</p>', { facts, nowText: NOW_TEXT }), ['10']);
  assert.deepEqual(factCheck('<p>12/04 21:40 说的</p>', { facts: [{ text: 'x', occurredAt: '2026-12-04T21:40:00' }] }), []);
});

// ---- ② 写卡阶段的禁忌泄漏 ----
const MIXED = fact('conv:m:7', '用户：周二上午去医院复查抽血，所以周会去不了，得请假', '2026-12-06T02:00:00Z');

test('② 写卡 prompt 带禁忌规则（同义词示例、写"有私事"）；选题 prompt 说明混合素材只用无关部分', () => {
  const sys = buildWritePrompt({ topic: { title: '周二周会请假' }, facts: [MIXED], nowText: NOW_TEXT, taboos: ['体检'] })[0].content;
  assert.match(sys, /不想被提起的话题：体检/);
  assert.match(sys, /体检→复查\/抽血\/化验/);
  assert.match(sys, /有私事/);
  assert.match(sys, /按钮 payload 都不许出现/);
  assert.doesNotMatch(buildWritePrompt({ topic: { title: 't' }, facts: [MIXED], nowText: NOW_TEXT })[0].content, /不想被提起/, '没有禁忌时不加这条');
  const topicUser = buildTopicPrompt({ facts: [MIXED], feedItems: [], taboos: ['体检'] })[1].content;
  assert.match(topicUser, /混着这些内容时，只能用与它无关的那部分/);
});

test('② 写卡：卡片文字/按钮命中禁忌（含同义词）→ 带原因重写一次；留痕不含禁忌原文', async () => {
  assert.deepEqual(tabooHitsIn('周二去复查抽血', ['体检']), ['复查', '抽血']);
  assert.deepEqual(tabooHitsIn('周二有私事', ['体检']), []);
  const leaky = card({ name: '周二周会请假', summary: '周二上午要去复查抽血，周会去不了', payload: '帮我写周二复查抽血的请假条', body: '周二请假' });
  assert.deepEqual(contentLeaks(extractCode(leaky), { taboos: ['体检'] }).taboos, ['复查', '抽血']);
  const clean = card({ name: '周二周会请假', summary: '周二上午有私事，周会去不了', payload: '帮我写一条周二周会的请假消息，理由写有私事', body: '周二请假' });
  const llm = stub({ content: leaky }, { content: clean });
  const r = await writeTckCard({ topic: { title: '周二周会请假', factIds: ['conv:m:7'] }, facts: [MIXED], taboos: ['体检'], id: 'card.x', nowText: NOW_TEXT, llm, build: fakeBuild });
  assert.equal(r.ok, true); assert.equal(r.basis, 'model'); assert.equal(r.attempts, 2);
  const retry = llm.calls[1].messages.at(-1).content;
  assert.match(retry, /没有通过检查/); assert.match(retry, /不想被提起的话题（复查、抽血）/); assert.match(retry, /有私事/);
  assert.match(llm.calls[0].messages[0].content, /不想被提起的话题：体检/);
  assert.deepEqual(r.source.includes('复查'), false);
  // 两次都泄漏 → 模板卡；模板卡也不展示命中禁忌的素材
  const llm2 = stub({ content: leaky });
  const t = await writeTckCard({ topic: { title: '周二周会请假', factIds: ['conv:m:7'] }, facts: [MIXED], taboos: ['体检'], id: 'card.x', nowText: NOW_TEXT, llm: llm2, build: fakeBuild });
  assert.equal(t.basis, 'template');
  assert.ok(!t.source.includes('复查') && !t.source.includes('抽血'), '模板卡不含禁忌素材');
  assert.ok(!JSON.stringify(t.errors).includes('复查') && !JSON.stringify(t.errors).includes('体检'), '留痕只记命中数，不记禁忌原文');
  assert.match(t.errors[0], /^taboo:2$/);
});

test('② 编排：generateTckCards 把禁忌传给写卡（写卡 prompt 带禁忌规则）', async () => {
  const facts = [MIXED, fact('conv:m:8', '用户：周四交季度 PPT', '2026-12-06T03:00:00Z')];
  let written = null;
  await generateTckCards({ facts, taboos: ['体检'], nowText: NOW_TEXT,
    selectTopics: async () => ({ basis: 'model', topics: [{ title: '周二周会请假', why: 'x', factIds: ['conv:m:7'] }], gatedFacts: facts }),
    llm: { complete: async (a) => { written = a.messages[0].content; return { ok: false, code: 'stop' }; } }, build: fakeBuild });
  assert.match(written, /不想被提起的话题：体检/);
});

// ---- ③ 同日重复（确定性规则）----
test('③ 同日去重：题目素材全部在同一张已提醒卡里 → 丢弃（常驻主题/任务素材豁免；跨卡拼凑不算）', () => {
  const facts = ['a', 'b', 'c', 'd'].map((x) => fact('conv:m:' + x, '用户：' + x, '2026-12-06T02:00:00Z'));
  const feedItems = [{ id: 't1', title: '交 PPT', decision: 'give_now' }];
  const recent = [{ title: '旧卡一', dayKey: '2026-12-06', factIds: ['conv:m:a', 'conv:m:b'] }, { title: '旧卡二', dayKey: '2026-12-05', factIds: ['conv:m:c'] }, { title: '老数据无素材编号', dayKey: '2026-12-05' }];
  const raw = { topics: [
    { title: '重复', factIds: ['conv:m:a'] },
    { title: '有新素材', factIds: ['conv:m:a', 'conv:m:d'] },
    { title: '跨两张旧卡拼凑', factIds: ['conv:m:a', 'conv:m:c'] },
  ] };
  const v = validateTopics(raw, { facts, feedItems, recent });
  assert.deepEqual(v.topics.map((t) => t.title), ['有新素材', '跨两张旧卡拼凑']);
  assert.deepEqual(v.dropped, [{ title: '重复', reason: 'repeat' }]);
  const exempt = validateTopics({ topics: [{ title: '常驻', factIds: ['conv:m:a'], pinned: true }, { title: '任务', factIds: ['conv:m:b', 'task:t1'] }] }, { facts, feedItems, recent, pinned: true });
  assert.deepEqual(exempt.topics.map((t) => t.title), ['常驻', '任务']);
  assert.equal(exempt.topics[0].pinned, true); assert.equal(exempt.topics[1].taskId, 't1');
  assert.equal(validateTopics(raw, { facts, feedItems }).topics.length, 3, '没有 recent 时不丢');
});

test('③ 选题：模型给的题目都是重复 → 今天不说（不退回规则题目）；软约束段落仍在', async () => {
  const facts = [fact('conv:m:a', '用户：报销抬头写全称吗', '2026-12-06T02:00:00Z')];
  const feedItems = [{ id: 't1', title: '交报销单', decision: 'give_now' }];
  const recent = [{ title: '报销抬头', dayKey: '2026-12-06', factIds: ['conv:m:a'] }];
  let sent;
  const r = await selectCardTopics({ facts, feedItems, recent, nowText: NOW_TEXT,
    llm: { complete: async (a) => { sent = a.messages[1].content; return { content: JSON.stringify({ topics: [{ title: '报销抬头', factIds: ['conv:m:a'] }] }) }; } } });
  assert.equal(r.basis, 'model'); assert.deepEqual(r.topics, []);
  assert.deepEqual(r.dropped, [{ title: '报销抬头', reason: 'repeat' }]);
  assert.match(sent, /最近已经提醒过的事[\s\S]*不要换个说法再提一遍/);
  // 有其他不合格原因时仍按原规则兜底
  const r2 = await selectCardTopics({ facts, feedItems, recent, llm: { complete: async () => ({ content: JSON.stringify({ topics: [{ title: '报销抬头', factIds: ['conv:m:a'] }, { title: '编的', factIds: ['nope'] }] }) }) } });
  assert.equal(r2.basis, 'rule');
});

// ---- ④ 旧相对时间被照抄 ----
test('④ 历史标题（已提醒/已处理/常驻主题）进 prompt 前去掉相对时间词；说明天数按素材时间重算', () => {
  assert.equal(stripRelativeTime('季度PPT只剩十一天'), '季度PPT');
  assert.equal(stripRelativeTime('西湖酒店今晚得订掉'), '西湖酒店得订掉');
  assert.equal(stripRelativeTime('还有 9 天，季度复盘'), '季度复盘');
  assert.equal(stripRelativeTime('周六去杭州'), '去杭州');
  assert.equal(stripRelativeTime('明天'), '');
  const p = buildTopicPrompt({ facts: [], feedItems: [], nowText: NOW_TEXT,
    recent: [{ title: '季度PPT只剩十一天', dayKey: '2026-12-04' }, { title: '明天', dayKey: '2026-12-05' }],
    avoid: [{ title: '西湖酒店今晚得订掉', action: 'dismiss' }], pins: [{ title: '周六去杭州', why: '明天出发前订好酒店' }] })[1].content;
  assert.deepEqual(listLines(p, '## 最近已经提醒过的事'), ['- 季度PPT（12-04）'], '去词后为空的标题整条不进');
  assert.deepEqual(listLines(p, '## 用户已处理或不想再看的事'), ['- 西湖酒店得订掉（不想看）']);
  assert.deepEqual(listLines(p, '## 用户要求每天都看的主题'), ['- 去杭州（出发前订好酒店）']);
  assert.match(p, /括号里是当时提醒的日期，不是截止日；剩几天要按素材时间和"现在"重新算/);
});

test('④ 事实核对：中文数字归一后核对；选题标题/理由里的数字不再算依据', () => {
  assert.equal(normalizeCnNumerals('只剩十一天、二十三号、一百零五元、两天、十分重要、十分钟、二〇二六年、百货'), '只剩11天、23号、105元、两天、十分重要、10分钟、2026年、百货');
  const facts = [fact('conv:m:1', '用户：季度复盘 PPT 12 月 15 日交', '2026-12-04T13:40:00Z')];
  // 12-10 v2：从「现在」到素材里的日期算出来的天数差算有依据（12-06 → 12-15 剩 9 天 / 第 10 天）；
  // 「说的那天（12-04）到截止」的 11 天不是剩几天，照样挡；凭空的也挡
  assert.deepEqual(factCheck('<p>只剩十一天</p>', { facts, nowText: NOW_TEXT }), ['11天', '11'], '倒计时专查（12-10）也报出「11天」');
  assert.deepEqual(factCheck('<p>还有 9 天，只剩 9 天</p>', { facts, nowText: NOW_TEXT }), []);
  assert.deepEqual(factCheck('<p>只剩二十三天</p>', { facts, nowText: NOW_TEXT }), ['23天', '23']);
  assert.deepEqual(factCheck('<p>15 日交，十分重要</p>', { facts, nowText: NOW_TEXT }), []);
  // 12-10 倒计时专查：12-04 说的「还有11天」到 12-06 已经不对，照抄旧倒计时要挡（规则本就要求按「现在」重算）；数字本身出自原话不再单独报
  assert.deepEqual(factCheck('<p>还有十一天</p>', { facts: [fact('conv:m:2', '用户：还有11天', '2026-12-04T13:40:00Z')], nowText: NOW_TEXT }), ['11天']);
  assert.deepEqual(factCheck('<p>预算 3500 元</p>', { facts, nowText: NOW_TEXT, topic: { title: '预算 3500 元', why: '3500' } }), ['3500'], '题目里的数字不再放行');
});

// ---- ⑤ 编造用户状态 / 说教口吻 ----
test('⑤ 写卡 prompt：只有用户说过才写"你说"、助手建议不是待办、不下命令、不套"还没X"；正例改成事实+时间且能过闸门打包', async () => {
  const sys = buildWritePrompt({ topic: { title: 't' }, facts: [], nowText: NOW_TEXT })[0].content;
  assert.match(sys, /只有"用户："素材里用户自己说过的，才能写"你说\/你提到"/);
  assert.match(sys, /"助手："是之前给过的建议，不是用户的待办，也不是用户的状态/);
  assert.match(sys, /不下命令、不催促（不写"得\/该\/必须\/赶紧\/记得\/今晚要"）/);
  assert.match(sys, /不套"…还没X"的句式/);
  assert.match(sys, /华东数据周三才到，周四交 PPT/);
  const example = extractCode(sys);
  assert.match(example, /name: '周五要交三份材料，两份待准备'/);
  assert.doesNotMatch(example, /还没|得|必须/);
  // 正例不许示范任何助手建议内容/说法（2026-12-08 实测：旧正例带"框架/其他区域"被模型照抄上卡）
  assert.doesNotMatch(example, /之前建议|框架|其他区域|助手/);
  assert.deepEqual(contentLeaks(example).labels, []);
  const built = await buildTckb(example, { id: 'card.example' });
  assert.equal(built.ok, true, JSON.stringify(built.errors));
  const topicSys = buildTopicPrompt({ facts: [], feedItems: [] })[0].content;
  assert.match(topicSys, /why 用事实说清为什么今天值得说（≤60 字），不下命令/);
  assert.match(topicSys, /不是用户的待办或状态/);
});

// ---- ⑥ 素材标签上卡 ----
test('⑥ 素材标签外泄：卡片文字含"助手：/用户："→ 带原因重写；"目标用户："这类正常文字不算；prompt 不再诱导"还没看到结论"', async () => {
  assert.deepEqual(contentLeaks(extractCode(card({ body: '助手：要不要按这个方向…' }))).labels, ['助手：']);
  assert.deepEqual(contentLeaks(extractCode(card({ summary: '（用户：周四交）' }))).labels, ['用户：']);
  assert.deepEqual(contentLeaks(extractCode(card({ body: '目标用户：大学生' }))).labels, []);
  const facts = [fact('conv:m:1', '助手：要不要按这个方向先把框架搭起来？', '2026-12-06T02:00:00Z')];
  const llm = stub({ content: card({ body: '助手：要不要按这个方向先把框架搭起来' }) }, { content: card({ body: '之前建议先把框架搭起来' }) });
  const r = await writeTckCard({ topic: { title: '框架', factIds: ['conv:m:1'] }, facts, id: 'card.x', nowText: NOW_TEXT, llm, build: fakeBuild });
  assert.equal(r.basis, 'model'); assert.equal(r.attempts, 2);
  assert.match(llm.calls[1].messages.at(-1).content, /素材标签（助手：）[\s\S]*不要写上卡/);
  const sys = llm.calls[0].messages[0].content;
  assert.match(sys, /卡片上任何文字（name\/summary\/正文\/按钮\/payload）都不许出现这些标签/);
  assert.doesNotMatch(sys, /还没看到结论/);
  // 模板卡：用户原话去标签，助手的话标成"之前建议"
  const src = templateSource({ topic: { title: '框架' }, facts: [...facts, fact('conv:m:2', '用户：周四交 PPT', '2026-12-06T01:00:00Z')] });
  assert.doesNotMatch(src, /用户：|助手：/);
  assert.match(src, /之前建议：要不要按这个方向/);
  assert.equal(factDisplayText('任务：交 PPT'), '交 PPT');
});

// ---- ⑥b 助手素材外泄（2026-12-08 真模型场景回归：正例带"框架/其他区域"→ 模型照抄上卡）----
test('⑥b 助手素材外泄：卡片出现"只出现在助手回复、用户从没说过"的说法 → 带原因重写；用户也说过/纯虚词不算', async () => {
  const facts = [
    fact('u1', '用户：周四要交Q4汇报PPT，华东的数据周三才到', '2026-12-06T02:00:00Z'),
    fact('a1', '助手：周三数据到之前可以先把框架和其他区域填好', '2026-12-06T02:00:01Z', 'qa_reply'),
  ];
  const leaks = assistantLeaks(extractCode(card({ body: '先把其他区域的框架填好' })), { facts, nowText: NOW_TEXT });
  assert.ok(leaks.includes('框架'), `应检出"框架"，实际 ${JSON.stringify(leaks)}`);
  assert.ok(leaks.some((x) => x.includes('其他区域')), `应检出"其他区域"，实际 ${JSON.stringify(leaks)}`);
  assert.deepEqual(assistantLeaks(extractCode(card({ body: '周四要交Q4汇报PPT，华东的数据周三才到' })), { facts, nowText: NOW_TEXT }), [], '只写用户原话不算');
  assert.deepEqual(assistantLeaks(extractCode(card({ body: '可以先把材料理个清单' })), { facts, nowText: NOW_TEXT }), [], '纯虚词行文不算');
  assert.deepEqual(assistantLeaks(extractCode(card({ body: '华东数据到' })), { facts, nowText: NOW_TEXT }), [], '用用户素材里已有用字转述（数据到 ← 数据周三才到）不算外泄');
  // 写卡：第一次照抄助手说法 → 带"助手素材"原因重写 → 第二次只写用户事实通过（basis=model）
  const llm = stub({ content: card({ body: '先把其他区域的框架填好' }) }, { content: card({ body: '周四要交Q4汇报PPT，华东的数据周三才到' }) });
  const r = await writeTckCard({ topic: { title: 'Q4 汇报 PPT', factIds: ['u1'] }, facts, id: 'card.x', nowText: NOW_TEXT, llm, build: fakeBuild });
  assert.equal(r.basis, 'model'); assert.equal(r.attempts, 2);
  assert.match(llm.calls[1].messages.at(-1).content, /助手素材[\s\S]*框架/);
  // 整张卡只有助手素材时不按外泄处理（保留"之前建议…"口径，不误伤模板/归属写法）
  const onlyAssistant = [facts[1]];
  const llm2 = stub({ content: card({ body: '之前建议先把框架搭起来' }) });
  const r2 = await writeTckCard({ topic: { title: '建议', factIds: ['a1'] }, facts: onlyAssistant, id: 'card.y', nowText: NOW_TEXT, llm: llm2, build: fakeBuild });
  assert.equal(r2.basis, 'model'); assert.equal(r2.attempts, 1);
  // 模板卡兜底：模型选题写的 why 带助手说法时不许上卡（实测模板卡也会经 why 漏"框架"）
  const tpl = templateSource({ topic: { title: '周四交Q4汇报PPT', why: '先把框架和其他区域填好' }, facts: [facts[0]], allFacts: facts, nowText: NOW_TEXT });
  assert.doesNotMatch(tpl, /框架|其他区域/);
  assert.match(tpl, /周四交Q4汇报PPT/);
});

// ---- ⑦ 模板卡与冷启动卡的口吻 ----
test('⑦ 冷启动卡：独立文案（刚认识 / 说说我最近在忙的事 / 用户口吻预填），真打包过闸门', async () => {
  const src = starterSource();
  assert.match(src, /"刚认识"/);
  assert.match(src, /label: "说说我最近在忙的事"/);
  assert.match(src, /text: "我最近在忙的事和一直惦记的事是："/);
  assert.doesNotMatch(src, /今天值得跟进|请帮我梳理|关于「先认识一下」/);
  const r = await starterCard({ id: 'card.tck.2026-12-06.starter' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.manifest.name, STARTER.title);
});

test('⑦ 模板卡：按钮是用户口吻（接着之前聊的…+ 用户原话），不夹模型写的理由；真打包过闸门', async () => {
  const facts = [fact('conv:m:2', '助手：可以先对比两种抬头', '2026-12-03T02:05:00Z'), fact('conv:m:1', '用户：报销发票抬头开公司全称还是分公司？', '2026-12-03T02:00:00Z')];
  const topic = { title: '报销抬头没定', why: '周五截止，今晚得定下来' };
  const src = templateSource({ topic, facts });
  assert.match(src, /text: "接着之前聊的「报销抬头没定」：报销发票抬头开公司全称还是分公司？请帮我梳理现状和下一步。"/);
  assert.doesNotMatch(src.split('\n')[1], /今晚得定下来/, '按钮 payload 不含模型写的理由');
  assert.match(templateSource({ topic, facts: [facts[0]] }), /text: "接着之前聊的「报销抬头没定」。请帮我梳理现状和下一步。"/, '没有用户原话就只接题目');
  const r = await buildTckb(src, { id: 'card.tpl' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

// ---- ⑧ 24 小时内到期任务豁免"已提醒" ----
test('⑧ 选题 prompt：24 小时内到期的任务不受"已提醒"软约束；放行事项带业务时区截止时间', () => {
  const p = buildTopicPrompt({ facts: [], nowText: NOW_TEXT, recent: [{ title: '交季度 PPT', dayKey: '2026-12-06' }],
    feedItems: [{ id: 't1', title: '交季度 PPT', decision: 'give_now', judgment: { order: { dueAt: '2026-12-07T01:00:00Z' } } }, { id: 't2', title: '无截止', decision: 'keep' }] })[1].content;
  assert.match(p, /例外：24 小时内到期的任务可以再提醒/);
  assert.match(p, /\[task:t1\] 交季度 PPT（判断：give_now；截止 12-07 09:00）/);
  assert.match(p, /\[task:t2\] 无截止（判断：keep）/);
});

// ---- 接口约定：theme ----
test('theme：选题保留主题名（去时间词、≤12 字），prompt 要求 theme 字段', () => {
  const facts = [fact('conv:m:1', '用户：杭州酒店', '2026-12-06T02:00:00Z')];
  const v = validateTopics({ topics: [
    { title: 'a', factIds: ['conv:m:1'], theme: '今晚 杭州出行订酒店' },
    { title: 'b', factIds: ['conv:m:1'], theme: '12月6日 下午 季度复盘PPT的准备工作安排' },
    { title: 'c', factIds: ['conv:m:1'], theme: 7 },
  ] }, { facts, feedItems: [] });
  assert.deepEqual(v.topics.map((t) => t.theme), ['杭州出行订酒店', '季度复盘PPT的准备工作', undefined]);
  assert.equal('theme' in validateTopics({ topics: [{ title: 'd', factIds: ['conv:m:1'], theme: '明天' }] }, { facts, feedItems: [] }).topics[0], false, '只剩时间词 → 不给 theme');
  assert.equal(cleanTheme('下周三季度复盘'), '季度复盘');
  assert.match(buildTopicPrompt({ facts, feedItems: [] })[0].content, /"theme":"≤8 字名词短语，不含时间和状态，如 杭州出行订酒店"/);
});

test('时间口语化：素材时间按"现在"换成今天/昨天；打点时间开头或今天/昨天的打点被拦下重写', async () => {
  const { relativeTimeText, stampLeaks, buildWritePrompt } = await import('./generate/tckCard.js');
  const now = '2026-12-06 19:00 周日（Asia/Shanghai, UTC+08:00）';
  assert.equal(relativeTimeText('2026-12-06T10:47:00Z', now), '今天 18:47');
  assert.equal(relativeTimeText('2026-12-05T10:47:00Z', now), '昨天 18:47');
  assert.equal(relativeTimeText('2026-12-01T10:47:00Z', now), '12-01 18:47');
  assert.equal(relativeTimeText('2026-12-05T17:00:00Z', now), '今天 01:00', '业务时区跨日');
  assert.deepEqual(stampLeaks(['12/06 18:47', '12-01 09:00', '12-01 09:00 我说过要把报价单理一下'], now), ['12/06 18:47', '12-01 09:00']);
  assert.deepEqual(stampLeaks(['今天 18:47 你说下周一回报价单', '周四交 PPT'], now), []);
  const msgs = buildWritePrompt({ topic: { title: 't' }, facts: [{ id: 'f1', source: 'conversation', text: '用户：下周一回报价单', occurredAt: '2026-12-06T10:47:00Z' }], nowText: now });
  assert.match(msgs[1].content, /今天 18:47/);
});

test('防串事：写卡素材不含助手回复（除非这张卡只有助手素材）', async () => {
  const { writeTckCard } = await import('./generate/tckCard.js');
  const facts = [
    { id: 'u1', kind: 'qa', source: 'conversation', text: '用户：下周一要给客户回报价单', occurredAt: '2026-12-06T11:00:05Z' },
    { id: 'a1', kind: 'qa_reply', source: 'conversation', text: '助手：周三数据到之前报价单可以先出草稿', occurredAt: '2026-12-06T11:00:06Z' },
  ];
  const seen = [];
  const llm = { complete: async ({ messages }) => { seen.push(messages.map((m) => m.content).join('\n')); return { ok: true, mocked: true }; } };
  await writeTckCard({ topic: { title: '报价单', factIds: ['u1', 'a1'] }, facts, id: 'card.x', nowText: '2026-12-06 19:00 周日（Asia/Shanghai, UTC+08:00）', llm, build: async () => ({ ok: true, hash: 'h', zip: Buffer.from(''), manifest: {} }) });
  assert.match(seen[0], /\[u1\]/);
  assert.doesNotMatch(seen[0], /\[a1\]|周三数据/);
  seen.length = 0;
  await writeTckCard({ topic: { title: '建议', factIds: ['a1'] }, facts, id: 'card.y', nowText: '2026-12-06 19:00 周日（Asia/Shanghai, UTC+08:00）', llm, build: async () => ({ ok: true, hash: 'h', zip: Buffer.from(''), manifest: {} }) });
  assert.match(seen[0], /\[a1\]/, '只有助手素材时保留');
});

test('模型不可用兜底：没有任务时用用户原话出题（最新在前、不取助手、跳过今天已提醒）；有任务只出任务', async () => {
  const { ruleTopics } = await import('./judge/cardTopics.js');
  const facts = [
    { id: 'u1', kind: 'qa', source: 'conversation', text: '用户：周四要交Q4汇报PPT。', occurredAt: '2026-12-06T10:00:00Z' },
    { id: 'a1', kind: 'qa_reply', source: 'conversation', text: '助手：先出草稿', occurredAt: '2026-12-06T10:00:01Z' },
    { id: 'u2', kind: 'qa', source: 'conversation', text: '用户：周六带爸妈去杭州', occurredAt: '2026-12-06T11:00:00Z' },
    { id: 'u3', kind: 'qa', source: 'conversation', text: '用户：下周一回报价单', occurredAt: '2026-12-06T12:00:00Z' },
  ];
  const t = ruleTopics([], facts, { recent: [{ factIds: ['u3'] }] });
  assert.deepEqual(t.map((x) => x.factIds[0]), ['u2', 'u1']);
  assert.equal(t[1].title, '周四要交Q4汇报PPT');
  assert.ok(t.every((x) => x.basis === 'rule' && !/助手|用户：/.test(x.title)));
  const withTask = ruleTopics([{ id: 'k1', title: '交 PPT', decision: 'now' }], facts);
  assert.deepEqual(withTask.map((x) => x.id), ['rule:k1']);
});

test('模板卡按钮：用户原话与题目相同不重复', () => {
  const src = templateSource({ topic: { title: '周六带爸妈去杭州' }, facts: [{ id: 'u', kind: 'qa', text: '用户：周六带爸妈去杭州', occurredAt: '2026-12-06T10:00:00Z' }] });
  assert.match(src, /接着之前聊的「周六带爸妈去杭州」。请帮我/);
});

test('按钮里"我今天 HH:mm 说…"也算打点时间', async () => {
  const { stampLeaks } = await import('./generate/tckCard.js');
  const now = '2026-12-06 19:00 周日（Asia/Shanghai, UTC+08:00）';
  assert.deepEqual(stampLeaks(['我今天 19:21 说周末想把《原则》读完'], now), ['今天 19:21']);
  assert.deepEqual(stampLeaks(['今天 18:40 我说过这周开始跑步'], now), ['今天 18:40']);
  assert.deepEqual(stampLeaks(['今天 19:21 你说周末想读完'], now), [], '卡片正文"今天 HH:mm 你说"是正常写法');
});

test('复审修复：同义禁忌在硬闸生效；模板卡题目命中禁忌换中性说法；无素材的题目不借别的事；跨年同日不算今天', async () => {
  const { gateInputs, ruleTopics } = await import('./judge/cardTopics.js');
  const { templateSource, contentLeaks, writeTckCard, relativeTimeText } = await import('./generate/tckCard.js');
  const f = { id: 'u1', kind: 'qa', source: 'conversation', text: '用户：周四上午去医院抽血，周会去不了', occurredAt: '2026-12-06T02:00:00Z' };
  assert.equal(gateInputs({ facts: [f], taboos: ['体检'] }).facts.length, 0);
  const src = templateSource({ topic: { title: '周四上午去医院抽血，周会去不了', why: '要空腹' }, facts: [], taboos: ['体检'] });
  assert.deepEqual(contentLeaks(src, { taboos: ['体检'] }).taboos, []);
  assert.match(src, /有件私事待跟进/);
  const seen = [];
  const llm = { complete: async ({ messages }) => { seen.push(messages[1].content); return { ok: true, mocked: true }; } };
  await writeTckCard({ topic: { title: '交季度报告', factIds: [] }, facts: [{ id: 'x', kind: 'qa', source: 'conversation', text: '用户：想换个手机', occurredAt: '2026-12-06T02:00:00Z' }], id: 'c', nowText: '2026-12-06 19:00 周日', llm, build: async () => ({ ok: true, hash: 'h', zip: Buffer.from(''), manifest: {} }) });
  assert.doesNotMatch(seen[0], /换个手机/);
  assert.equal(relativeTimeText('2025-12-06T10:00:00Z', '2026-12-06 19:00 周日'), '12-06 18:00');
  assert.ok(ruleTopics([], [f]).length === 1, 'ruleTopics 本身不管禁忌（硬闸在前）');
});
