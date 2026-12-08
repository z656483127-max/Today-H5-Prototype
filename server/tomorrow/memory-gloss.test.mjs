// M2 长历史检索（cc 2026-12-08）：事件线（同会话接着说的 + 同一稀有实体的后续）+ 检索注（gloss）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gloss-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { needsGloss, glossPrompt, parseGloss } = await import('./memory/gloss.js');
const { selectEpisodes } = await import('./memory/episodes.js');
const { createMessageStore, REDACTED_TEXT } = await import('./messageStore.js');
const { glossUtterance } = await import('./chat/admission.js');

const D = 864e5;
const now = Date.parse('2026-12-07T20:00:00+08:00');
// 干草：大量互不相关的闲聊，逼走检索档
function hay(n) {
  const bodies = ['天气有点闷', '楼下新开了面馆', '地铁上人特别多', '煮了一锅绿豆汤', '电梯又坏了', '小区里在修路', '泡了一壶普洱', '阳台绿萝冒新芽', '快递放错了柜子', '耳机左边没声音'];
  return Array.from({ length: n }, (_, i) => ({ ts: now - 60 * D + i * 3600e3, text: '今天' + bodies[i % bodies.length] + '，第' + i + '回', conversationId: 'h' + Math.floor(i / 8) }));
}

test('不写注：寒暄/语气/太短', () => {
  for (const t of ['嗯', '好的', '谢谢', '哈哈哈', 'ok', '晚安。']) assert.equal(needsGloss(t), false, t);
  assert.equal(needsGloss('17号回来。'), true);
});

test('提示词带最近几句（至多 8），解析只要非空字符串、截断', () => {
  const m = glossPrompt(Array.from({ length: 12 }, (_, i) => ({ text: 'x' + i })), '17号回来。');
  assert.match(m[1].content, /x11/); assert.doesNotMatch(m[1].content, /x3\n/);
  assert.match(m[1].content, /他刚说：17号回来。/);
  assert.equal(parseGloss({ gloss: '  成都出差  17号返程 ' }), '成都出差 17号返程');
  assert.equal(parseGloss({ gloss: 3 }), ''); assert.equal(parseGloss(null), '');
  assert.equal(parseGloss({ gloss: 'a'.repeat(500) }).length, 120);
});

test('事件线：同一稀有实体的后续跨会话也带上，排在单字散句前面', () => {
  const eps = hay(1500).concat([
    { ts: now - 17 * D, text: '我妈下个月过生日，想送条围巾。', conversationId: 'c1' },
    { ts: now - 6 * D, text: '围巾买好了，羊绒的，灰色。', conversationId: 'c2' },
  ]);
  const sel = selectEpisodes({ episodes: eps, query: '给我妈的生日礼物准备得怎么样了？', now, allCap: 2000 });
  assert.ok(sel.some((e) => e.text.startsWith('围巾买好了')), JSON.stringify(sel.map((e) => e.text)));
  assert.ok(sel.some((e) => e.text.startsWith('我妈下个月')));
});

test('事件线：同会话接着说的（2 小时内、前后 3 句）一起带上；隔天的同会话不算', () => {
  const eps = hay(1500).concat([
    { ts: now - 3 * D, text: '下周去成都出差。', conversationId: 'c1' },
    { ts: now - 3 * D + 60e3, text: '对了要带充电宝。', conversationId: 'c1' },
    { ts: now - 3 * D + 120e3, text: '17号回来。', conversationId: 'c1' },
    { ts: now - 1 * D, text: '周日去爬山。', conversationId: 'c1' },
  ]);
  const sel = selectEpisodes({ episodes: eps, query: '成都出差哪天回？', now, allCap: 2000 }).map((e) => e.text);
  assert.ok(sel.includes('17号回来。'), JSON.stringify(sel));
  assert.ok(!sel.includes('周日去爬山。'));
});

test('检索注：零共同词的跨会话碎片靠注捞回，输出仍是原话', () => {
  const base = hay(1500).concat([{ ts: now - 6 * D, text: '我12月15日去成都出差。', conversationId: 'c1' }]);
  const frag = { ts: now - 5 * D, text: '17号回来。', conversationId: 'c2' };
  const q = '这次成都出差我住几晚？';
  assert.ok(!selectEpisodes({ episodes: base.concat(frag), query: q, now, allCap: 2000 }).some((e) => e.text === '17号回来。'), '没注时捞不回（对照）');
  const sel = selectEpisodes({ episodes: base.concat({ ...frag, gloss: '成都出差 12月17号回来 返程' }), query: q, now, allCap: 2000 });
  const hit = sel.find((e) => e.text === '17号回来。');
  assert.ok(hit);
  assert.equal(hit.gloss, undefined, '注不输出给模型');
});

test('写注：结合最近 3 天的话；写到对应原话上；不下发客户端；删除原话时注一并清掉；关开关不调模型', async () => {
  const actor = 'gloss-owner';
  const ms = createMessageStore();
  const at = Date.parse('2026-12-02T10:00:00+08:00');
  ms.append({ actor, conversationId: 'a', id: 'u0', role: 'user', text: '很久以前的事', ts: new Date(at - 10 * D).toISOString() });
  ms.append({ actor, conversationId: 'a', id: 'u1', role: 'user', text: '我12月15日去成都出差。', ts: new Date(at - D).toISOString() });
  ms.append({ actor, conversationId: 'b', id: 'u2', role: 'user', text: '17号回来。', ts: new Date(at).toISOString() });
  let calls = 0;
  const small = await glossUtterance({ actor, text: '17号回来。', conversationId: 'b', at, env: {}, transport: async () => { calls++; } });
  assert.equal(small.skipped, 'small_history', '历史还没大到走检索：不调模型'); assert.equal(calls, 0);
  const off = await glossUtterance({ actor, text: '17号回来。', conversationId: 'b', at, env: { TOMORROW_MEMORY_GLOSS: '0' }, transport: async () => { calls++; } });
  assert.equal(off.skipped, 'not_needed'); assert.equal(calls, 0);
  const prompts = [];
  const transport = async ({ messages }) => {
    const c = messages[1].content; prompts.push(c);
    return { ok: true, content: JSON.stringify({ gloss: c.includes('17号回来') ? '成都出差 12月17号回来 返程' : '成都出差 出发 行程' }) };
  };
  const r = await glossUtterance({ actor, text: '17号回来。', conversationId: 'b', at, env: { TOMORROW_EPISODE_ALL_CAP: '10', TOMORROW_MEMORY_GLOSS_BACKFILL: '1' }, transport });
  assert.equal(r.updated, true);
  assert.match(prompts[0], /他刚说：17号回来。/);
  assert.match(prompts[0], /成都出差/); assert.doesNotMatch(prompts[0], /很久以前/, '只带 3 天内的上下文');
  assert.equal(r.backfilled, 1, '顺带补一句旧的（新的优先），上限按开关');
  assert.match(prompts[1], /他刚说：我12月15日去成都出差。/);
  const eps = ms.userEpisodes({ actor });
  assert.equal(eps.find((e) => e.text === '17号回来。').gloss, '成都出差 12月17号回来 返程');
  assert.equal(eps.find((e) => e.text === '我12月15日去成都出差。').gloss, '成都出差 出发 行程');
  assert.equal(eps.find((e) => e.text === '很久以前的事').gloss, undefined);
  assert.equal('gloss' in ms.list({ actor, conversationId: 'b' }).items[0], false, '注不下发客户端');
  // 模型失败：如实返回失败、不写注、不继续补
  const bad = await glossUtterance({ actor, text: '很久以前的事', conversationId: 'a', at, env: { TOMORROW_EPISODE_ALL_CAP: '10' }, transport: async () => ({ ok: false, code: 'x' }) });
  assert.equal(bad.ok, false);
  assert.equal(ms.userEpisodes({ actor }).find((e) => e.text === '很久以前的事').gloss, undefined);
  ms.redactUserUtterances({ actor, matches: (t) => t === '17号回来。' });
  const disk = fs.readFileSync(process.env.TOMORROW_MESSAGES_PATH, 'utf8');
  assert.equal(disk.includes('返程'), false, '删除原话时注一并清掉');
  assert.ok(ms.list({ actor, conversationId: 'b' }).items[0].text === REDACTED_TEXT);
});
