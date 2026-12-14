// 统一打扰预算 + 记忆时效（cc 2026-12-10）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url'; // 跨平台：URL.pathname 在 Windows 是 '/C:/...'（E 线 2026-12-10 修）
import { interruptBudget } from './interruptBudget.js';
import { staleness, freshnessMark } from './memory/freshness.js';

test('打扰预算：没信号 = 推送 5 / 每批 3；一路嫌打扰 → 3 / 2；多路 → 1 / 1；样本少的比例不算', () => {
  assert.deepEqual([interruptBudget({}).pushCap, interruptBudget({}).cardsPerBatch], [5, 3]);
  const q = interruptBudget({ intrusiveVotes: 2 });
  assert.deepEqual([q.level, q.pushCap, q.cardsPerBatch], ['quiet', 3, 2]); assert.match(q.why[0], /太打扰/);
  assert.equal(interruptBudget({ cardShown: 4, cardDismissed: 4 }).level, 'normal', '看过不到 6 张不算比例');
  assert.equal(interruptBudget({ cardShown: 10, cardDismissed: 6 }).level, 'quiet');
  const m = interruptBudget({ intrusiveVotes: 4, cardShown: 10, cardDismissed: 8 });
  assert.deepEqual([m.level, m.pushCap, m.cardsPerBatch], ['minimal', 1, 1]);
  assert.equal(interruptBudget({ timingPoor: 3, interruptedToday: 2 }).level, 'quiet');
});

test('接线：推送上限按档位（到点提醒不受影响）；今日卡每批张数按档位，常驻主题/到期任务先留', () => {
  const g = fs.readFileSync(new URL('./pushGuardian.js', import.meta.url), 'utf8');
  assert.match(g, /dailyCap = Math\.min\(DAILY_CAP, interruptBudgetFor\(actor, \{ now: nowMs, interruptedToday: interruptedNow \}\)\.pushCap\)/);
  assert.match(g, /entry\.dueEntry \? \{ dailyCap: DUE_DAILY_CAP, minIntervalMs: 0 \} : \{ dailyCap, minIntervalMs: MIN_INTERVAL_MS \}/);
  const c = fs.readFileSync(new URL('./application/tckCards.js', import.meta.url), 'utf8');
  assert.match(c, /maxCards: budgetCards\(actor, env\)/);
  const w = fs.readFileSync(new URL('./generate/tckCard.js', import.meta.url), 'utf8');
  assert.match(w, /sel\.topics\.length > maxCards\) sel\.topics = \[\.\.\.sel\.topics\]\.sort\(\(a, b\) => \(b\.pinned \? 2 : b\.taskId \? 1 : 0\)/);
});

test('记忆时效：进行中的事 21 天以上 / 写的日子已过 → 标；普通事实、日子还没到、刚说的都不标', () => {
  const now = Date.parse('2027-01-20T04:00:00Z');
  const f = (text, at) => ({ text, type: 'fact', createdAt: at, evidenceAt: at });
  assert.match(freshnessMark(f('用户计划带爸妈去杭州泡温泉', '2026-12-10T00:00:00Z'), now), /6 周前说的，可能已经变了/);
  assert.match(freshnessMark(f('用户计划2026年12月带老人去杭州泡温泉', '2027-01-15T00:00:00Z'), now), /说的日子已经过了/);
  assert.equal(freshnessMark(f('用户计划2027年3月去日本', '2026-12-01T00:00:00Z'), now), '', '日子还没到');
  assert.equal(freshnessMark(f('我对花生过敏', '2026-01-01T00:00:00Z'), now), '', '普通事实不过时');
  assert.equal(freshnessMark(f('用户正在对比两三家室内温泉', '2027-01-10T00:00:00Z'), now), '', '刚说的');
  assert.equal(staleness({ ...f('用户打算学钢琴', '2026-10-01T00:00:00Z'), type: 'taboo' }, now), null);
  const inj = fs.readFileSync(new URL('./memory/inject.js', import.meta.url), 'utf8');
  assert.match(inj, /clip\(f\.text, 40\) \+ (goalMark\(f\) \+ )?timeMark\(f\) \+ freshnessMark\(f\)/); assert.match(inj, /certMark\(f\) \+ (goalMark\(f\) \+ )?timeMark\(f\) \+ freshnessMark\(f\)/); // 12-11 中间可夹「长期目标」标记；12-13 再夹「时间归一」标记
  const src = fs.readFileSync(new URL('../tck/sources/memory.mjs', import.meta.url), 'utf8');
  assert.match(src, /freshnessMark\(fact, at\)/, '卡片素材也带');
});

test('失败样本回流：被更正的轮次 / 被点不对的回复进候选箱；同一轮同类只记一次；不记模式不进；草稿脚本按编号回查原话、去掉账号', async () => {
  const os = await import('node:os'); const path = await import('node:path'); const cp = await import('node:child_process');
  const { addEvalCandidate, listEvalCandidates } = await import('./evalInbox.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evin-'));
  const env = { STORE_DATA_DIR: dir };
  assert.equal(addEvalCandidate({ actor: 'own-1', kind: 'claim:artifact_unbacked', request: '帮我做个 Excel', turnId: 't1', env }), true);
  addEvalCandidate({ actor: 'own-1', kind: 'claim:artifact_unbacked', request: '帮我做个 Excel', turnId: 't1', env });
  addEvalCandidate({ actor: 'own-1', kind: 'rating_down', msgId: 'assistant-t2', reasons: ['too_verbose'], env });
  assert.equal(listEvalCandidates({ env }).length, 2, '同一轮同类只记一次');
  assert.equal(addEvalCandidate({ actor: 'own-1', kind: 'x', env: { ...env, TOMORROW_EVAL_INBOX: '0' } }), false);
  fs.writeFileSync(path.join(dir, 'messages.json'), JSON.stringify({ version: 1, conversations: [{ actor: 'own-1', conversationId: 'main', items: [{ id: 'user-t2', role: 'user', text: '周末去哪玩' }, { id: 'assistant-t2', role: 'assistant', text: '……' }] }] }));
  const out = cp.execFileSync(process.execPath, [fileURLToPath(new URL('../../scripts/eval/inbox.mjs', import.meta.url))], { env: { ...process.env, STORE_DATA_DIR: dir } }).toString();
  const j = JSON.parse(out);
  assert.equal(j.count, 2); assert.deepEqual(j.drafts.map((d) => d.request).sort(), ['周末去哪玩', '帮我做个 Excel'].sort());
  assert.doesNotMatch(out, /own-1/, '草稿去掉账号');
  const chat = fs.readFileSync(new URL('./application/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /event === 'chat\.claim' && data && data\.corrected && !turn\.noMemory\) addEvalCandidate/);
  const fb = fs.readFileSync(new URL('./application/feedback.js', import.meta.url), 'utf8');
  assert.match(fb, /body\.rating === 'down' && body\.msgId\) addEvalCandidate\(\{ actor, kind: 'rating_down'/);
});

test('情境引导：动态 TIPS 由 suggestions API 下发；提到文件/别记仍触发且每条只出一次', () => {
  // 第七轮 A4/S6：TIPS 不再硬编码数组；服务端 tips/tipsPolicy 下发，客户端只保留触发词 + 一次性存储。
  // 旧静态断言按新契约更新（等价强度：attach/nomem 触发 + 一次性 + 无硬编码文案）。
  const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');
  const insp = fs.readFileSync(new URL('../../public/tomorrow-inspiration.js', import.meta.url), 'utf8');
  assert.match(insp, /window\.__tmnTipsFetch\s*=\s*tmnTipsFetch/);
  assert.match(v4, /attach:\s*\/pdf\|PDF/); assert.match(v4, /nomem:\s*\/别记/);
  assert.match(v4, /window\.__tmnTipsFetch\(\)/);
  assert.match(v4, /tipsSeen\(\)\.indexOf\(t\.id\) >= 0/);
  assert.match(v4, /localStorage\.setItem\(TIP_KEY/);
  assert.doesNotMatch(v4, /var TIPS\s*=\s*\[/, '不再保留静态 TIPS 数组');
});

test('打扰预算在写卡处生效：选出 3 个题，maxCards=2 只写 2 张，常驻主题/到期任务先留', async () => {
  const { generateTckCards } = await import('./generate/tckCard.js');
  const topics = [{ id: 'a', title: '普通一', factIds: ['f1'] }, { id: 'b', title: '到期任务', factIds: ['f2'], taskId: 't1' }, { id: 'c', title: '常驻', factIds: ['f3'], pinned: true }];
  const written = [];
  const r = await generateTckCards({ facts: [{ id: 'f1', text: 'x' }, { id: 'f2', text: 'y' }, { id: 'f3', text: 'z' }], maxCards: 2, nowText: '2026-12-10 10:00',
    selectTopics: async () => ({ ok: true, topics: topics.map((t) => ({ ...t })), basis: 'model' }),
    llm: { complete: async () => { written.push(1); return { ok: false, code: 'mock' }; } } }).catch((e) => ({ err: String(e) }));
  const titles = (r.cards || r.items || []).map((c) => c.topic?.title || c.title);
  assert.equal(titles.length, 2, JSON.stringify(r).slice(0, 200));
  assert.deepEqual(titles.sort(), ['到期任务', '常驻'].sort());
});

test('打扰预算可见可恢复：恢复正常后之前的信号不算；记忆可能已变：列出 / 还在刷新时间 / 不做了进已过时；已过时里整理原因照实显示', async () => {
  const os = await import('node:os'); const path = await import('node:path');
  const { interruptBudget: ib } = await import('./interruptBudget.js');
  const { setOwnerFlags, getOwnerFlags } = await import('./ownerFlags.js');
  const env = { STORE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'oflag-')) };
  assert.equal(setOwnerFlags('own-1', { interruptResetAt: '2026-12-10T00:00:00Z' }, { env }).ok, true);
  assert.equal(getOwnerFlags('own-1', { env }).interruptResetAt, '2026-12-10T00:00:00Z');
  const src = fs.readFileSync(new URL('./readModels/pushInputs.js', import.meta.url), 'utf8');
  assert.match(src, /const since = Math\.max\(now - 30 \* 86400e3, Number\.isFinite\(resetAt\) \? resetAt : 0\)/);
  const { POST } = await import('../../app/api/tomorrow/settings/interrupt/route.js');
  const r = await POST(new Request('http://x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"reset":true}' }), {},
    { ownerWriteSession: () => ({ ok: true, actor: 'own-1', headers: {} }), setFlags: () => ({ ok: true }), budget: () => ib({}) });
  assert.equal((await r.json()).level, 'normal');
  // 记忆时效
  const { createMemoryStore } = await import('./memory.js');
  const { staleMemoryFor, answerStale } = await import('./application/memoryStale.js');
  let t = Date.parse('2026-11-01T02:00:00Z');
  const store = createMemoryStore({ filePath: path.join(env.STORE_DATA_DIR, 'memory.json'), now: () => t, fts: false });
  const a = store.save('own-1', { text: '用户计划带儿子去学游泳', scope: 'global', certainty: 'stated' }).fact;
  const b = store.save('own-1', { text: '用户打算年底换工作', scope: 'global', certainty: 'stated' }).fact;
  store.save('own-1', { text: '我对花生过敏', scope: 'global', certainty: 'stated' });
  t = Date.parse('2026-12-20T02:00:00Z');
  const list = staleMemoryFor('own-1', { store, now: t });
  assert.deepEqual(list.map((x) => x.text).sort(), ['用户打算年底换工作', '用户计划带儿子去学游泳'].sort());
  assert.equal(answerStale('own-1', a.factId, true, { store, now: t }).ok, true);
  assert.equal(answerStale('own-1', b.factId, false, { store, now: t }).ok, true);
  assert.deepEqual(staleMemoryFor('own-1', { store, now: t }), [], '还在 → 重新起算；不做了 → 不在列表');
  assert.ok(store.listSuperseded('own-1').items.some((x) => x.text === '用户打算年底换工作'), '不做了进已过时（能找回）');
  const md = fs.readFileSync(new URL('../../public/tomorrow-memory-delete.js', import.meta.url), 'utf8');
  assert.match(md, /合并\|一次性\|不做了[\s\S]*' 整理：'/, '整理掉的不再写成「你说了新的」');
});
