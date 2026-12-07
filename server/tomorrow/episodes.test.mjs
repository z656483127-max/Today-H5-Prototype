// S2-② 情景记忆召回（cc 2026-12-07）：探针题的检索部分在这里确定性复现——先保证该捞的原话捞得到，再看模型答得对不对。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'episodes-'));
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
const { selectEpisodes, timeWindowOf, episodeContextText } = await import('./memory/episodes.js');
const { createMessageStore } = await import('./messageStore.js');

const at = (d, h = 20, m = 11) => new Date(2026, m, d, h).getTime();
const NOISE = ['今天好累', '随便聊聊', '帮我想想周末去哪玩', '今天天气不错', '晚饭吃了火锅', '最近睡得不太好', '工作有点忙'].map((text, i) => ({ text, ts: at(1 + (i % 6), 8) }));
const pick = (eps, q, now) => selectEpisodes({ episodes: [...NOISE, ...eps], query: q, now }).map((e) => e.text);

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

test('不捞未来、不超上限；没有命中 → 不注入', () => {
  const eps = Array.from({ length: 200 }, (_, i) => ({ text: '跑步第' + i + '次', ts: at(1) + i * 1000 }));
  assert.ok(selectEpisodes({ episodes: eps, query: '我跑步的事', now: at(7) }).length <= 16);
  assert.equal(selectEpisodes({ episodes: [{ text: '明天的事', ts: at(9) }], query: '明天的事', now: at(7) }).length, 0);
  assert.equal(episodeContextText(selectEpisodes({ episodes: NOISE, query: '量子力学', now: at(7) })), null);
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
