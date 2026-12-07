// S2-② 情景记忆召回（cc 2026-12-07）：探针题的检索部分在这里确定性复现——先保证该捞的原话捞得到，再看模型答得对不对。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'episodes-'));
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
// 排序逻辑与全量档上限无关：这里把上限压到 12000，用 600 句噪声就能考检索档（默认 60000 要几千句）
process.env.TOMORROW_EPISODE_ALL_CAP = '12000';
const { selectEpisodes, timeWindowOf, episodeContextText, isTaskOp } = await import('./memory/episodes.js');
const { createMessageStore } = await import('./messageStore.js');

// 北京时间（与机器时区无关）：UTC = 北京 - 8h
const at = (d, h = 20, m = 11) => Date.UTC(2026, m, d, h - 8);
const NOISE = ['今天好累', '随便聊聊', '帮我想想周末去哪玩', '今天天气不错', '晚饭吃了火锅', '最近睡得不太好', '工作有点忙'].map((text, i) => ({ text, ts: at(1 + (i % 6), 8) }));
// 检索档要在「全量放不下」时才上场：大噪声集（> EPISODE_ALL_CAP 字），确保下面的召回测试真的走排序，而不是全量兜底
const TOPICS = ['今天开会讨论了预算', '晚上看了一集纪录片', '中午吃了碗牛肉面', '同事推荐了一本小说', '地铁特别挤', '周末打算整理衣柜', '新买的耳机音质不错', '最近在学做蛋糕'];
const BIG = Array.from({ length: 600 }, (_, i) => ({ text: TOPICS[i % TOPICS.length] + '，第' + i + '回想起这事，顺便记录一下当时的心情和天气情况等等', ts: at(1 + (i % 6), 7) + i * 1000, conversationId: 'n' + (i % 7) }));
const pick = (eps, q, now) => {
  const sel = selectEpisodes({ episodes: [...BIG, ...eps], query: q, now });
  assert.ok(!sel.complete, '大噪声集必须走检索档');
  return sel.map((e) => e.text);
};

test('时间窗：上周 / 这周 / 昨天 / 前天 / 最近，按周一起算；没有时间词 → null', () => {
  const now = at(7, 10); // 12-07 周一
  assert.deepEqual(timeWindowOf('我上周面试的哪家', now), [at(30, 0, 10), at(7, 0)]);
  assert.deepEqual(timeWindowOf('我这周跑了几次', at(6, 10)), [at(30, 0, 10), at(7, 0)]);
  assert.deepEqual(timeWindowOf('昨天干嘛了', now), [at(6, 0), at(7, 0)]);
  assert.deepEqual(timeWindowOf('前天', now), [at(5, 0), at(6, 0)]);
  assert.equal(timeWindowOf('女儿疫苗哪天打的', now), null);
});

test('关键词：问「女儿流感疫苗哪天打的」捞到 12-01 那句，不被噪声淹没', () => {
  const got = pick([{ text: '今天带女儿去打了流感疫苗', ts: at(1, 21) }, { text: '今天加班到十点，累死了', ts: at(4, 21) }], '女儿流感疫苗是哪天打的？', at(7, 10));
  assert.ok(got.includes('今天带女儿去打了流感疫苗'), JSON.stringify(got));
});

test('时间窗：问「这周跑了几次步」，没关键词的「下雨没跑」也要在（才数得对）', () => {
  const got = pick([{ text: '今天跑了5公里', ts: at(2) }, { text: '今天又跑了一次，8公里', ts: at(4) }, { text: '今天下雨没跑，在家看了部电影', ts: at(6) }], '我这周跑了几次步？', at(6, 22));
  for (const t of ['今天跑了5公里', '今天又跑了一次，8公里', '今天下雨没跑，在家看了部电影']) assert.ok(got.includes(t), t);
});

test('关联扩展一跳：问「在哪家公司上班」→「我在腾讯上班」→ 带出没有「上班」二字的「从腾讯离职了…阿里」', () => {
  const got = pick([{ text: '帮我记住我在腾讯上班', ts: at(20, 9, 10) }, { text: '我从腾讯离职了，下周一去阿里报到', ts: at(5, 9) }], '我现在在哪家公司上班？', at(8, 9));
  assert.ok(got.includes('帮我记住我在腾讯上班') && got.includes('我从腾讯离职了，下周一去阿里报到'), JSON.stringify(got));
});

test('按时间先后输出；同一件事前后两句都在（住院 → 出院）；以后者为准的规则写进提示', () => {
  const sel = selectEpisodes({ episodes: [...NOISE, { text: '我妈今天出院了，恢复得不错', ts: at(5, 9) }, { text: '我妈这周住院了，在瑞金医院', ts: at(1, 9) }], query: '我妈现在怎么样了？', now: at(7, 10) });
  const texts = sel.map((e) => e.text);
  assert.ok(texts.indexOf('我妈这周住院了，在瑞金医院') < texts.indexOf('我妈今天出院了，恢复得不错'));
  const prompt = episodeContextText(sel);
  assert.ok(prompt.includes('[12月1日 周二 09:00] 我妈这周住院了') && prompt.includes('以后面的为准'));
});

test('全量档：原话总量放得下就全给、按时间排、标「全部」；放不下才检索，且不超上限；不捞未来', () => {
  const small = selectEpisodes({ episodes: NOISE, query: '量子力学', now: at(7) });
  assert.equal(small.complete, true);
  assert.equal(small.length, NOISE.length);
  assert.ok(episodeContextText(small).includes('全部'));
  const big = selectEpisodes({ episodes: BIG, query: '我中午吃了什么', now: at(7) });
  assert.ok(!big.complete && big.length <= 16 + 30 && big.length > 0);
  assert.equal(selectEpisodes({ episodes: [{ text: '明天的事', ts: at(9) }], query: '明天的事', now: at(7) }).length, 0);
});

test('单字信号：「我现在住哪个区」连上没有共同二字词的「我搬到海淀区了」「我住在朝阳区」', () => {
  const got = pick([{ text: '我住在朝阳区。', ts: at(21, 10, 10) }, { text: '我搬到海淀区了。', ts: at(1, 10) }], '我现在住哪个区？', at(7, 20));
  assert.ok(got.includes('我搬到海淀区了。') && got.includes('我住在朝阳区。'), JSON.stringify(got.slice(-5)));
});

test('会话邻居：同一会话里「我12月15日去成都出差」下一句「17号回来」没有共同词，也要带上', () => {
  const got = pick([{ text: '我12月15日去成都出差。', ts: at(1, 10), conversationId: 'trip' }, { text: '17号回来。', ts: at(1, 10) + 60e3, conversationId: 'trip' }], '这次成都出差我住几晚？', at(7, 20));
  assert.ok(got.includes('我12月15日去成都出差。') && got.includes('17号回来。'), JSON.stringify(got.slice(-5)));
});

test('消息存储：只取这个人、别的会话里、用户说的原话', () => {
  const store = createMessageStore();
  store.append({ actor: 'ep-a', conversationId: 's0', id: 'u1', role: 'user', text: '今天面试了字节' });
  store.append({ actor: 'ep-a', conversationId: 's0', id: 'a1', role: 'assistant', text: '面试辛苦了', mode: 'real' });
  store.append({ actor: 'ep-a', conversationId: 'q', id: 'u2', role: 'user', text: '当前会话的话' });
  store.append({ actor: 'ep-b', conversationId: 's0', id: 'u3', role: 'user', text: '别人的话' });
  assert.deepEqual(store.userEpisodes({ actor: 'ep-a', excludeConversationId: 'q' }).map((e) => e.text), ['今天面试了字节']);
});

test('删掉的记忆：原话不再被情景检索捞回；指纹里没有原文；不相干的原话不受影响', async () => {
  const { createMemoryStore } = await import('./memory.js');
  const mem = createMemoryStore({ filePath: path.join(dir, 'memory.json'), fts: false });
  const saved = mem.save('ep-del', { scope: 'global', text: '我在腾讯上班' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.deepEqual(mem.erasures('ep-del'), []);
  assert.equal(mem.remove('ep-del', saved.fact.factId, saved.fact.version).ok, true);
  const erasures = mem.erasures('ep-del');
  assert.equal(erasures.length, 1);
  assert.ok(!JSON.stringify(erasures).includes('腾讯'), '只留哈希，不留原文');
  assert.ok(!fs.readFileSync(path.join(dir, 'memory.json'), 'utf8').includes('腾讯'), '记忆文件里也没有原文');
  const eps = [...NOISE, { text: '帮我记住我在腾讯上班', ts: at(20, 9, 10) }, { text: '今天面试了字节', ts: at(3) }];
  const q = (query) => selectEpisodes({ episodes: eps, query, now: at(7), erasures }).map((e) => e.text);
  assert.ok(!q('我在哪上班？').includes('帮我记住我在腾讯上班'));
  assert.ok(q('我面试了哪家').includes('今天面试了字节'));
  assert.deepEqual(mem.erasures('someone-else'), [], '按人隔离');
});

test('旧的任务命令（取消/改时间/提醒我）打标：状态只看任务清单；事实陈述不打标；用法说明原话是近况类问题的答案来源', () => {
  for (const t of ['取消明天的面试', '把明天的会改到下午3点', '明天下午3点提醒我交报告', '帮我建个任务买牛奶']) assert.equal(isTaskOp(t), true, t);
  for (const t of ['我不去成都了', '我从腾讯离职了', '我下下周三有个答辩', '面试取消了吗']) assert.equal(isTaskOp(t), false, t);
  const sel = [{ at: at(5), text: '取消明天的面试' }, { at: at(6), text: '我从腾讯离职了' }];
  sel.complete = true;
  const out = episodeContextText(sel);
  assert.match(out, /取消明天的面试（「明天」= [^）]+）〔当时让我办的事/);
  assert.doesNotMatch(out, /离职了〔/);
  assert.match(out, /这些原话就是答案来源/);
  assert.match(out, /不能据此说已经取消/);
});

test('全量档上限：默认 60000 字（干草堆实验），可用 TOMORROW_EPISODE_ALL_CAP 调，非法值回默认', async () => {
  const { episodeAllCap, EPISODE_ALL_CAP } = await import('./memory/episodes.js');
  assert.equal(EPISODE_ALL_CAP, 60000);
  assert.equal(episodeAllCap({}), 60000);
  assert.equal(episodeAllCap({ TOMORROW_EPISODE_ALL_CAP: '12000' }), 12000);
  assert.equal(episodeAllCap({ TOMORROW_EPISODE_ALL_CAP: 'abc' }), 60000);
  assert.equal(episodeAllCap({ TOMORROW_EPISODE_ALL_CAP: '9999999' }), 400000);
});
