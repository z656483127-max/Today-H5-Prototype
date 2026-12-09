// 文件读进记忆（cc 2026-12-09，对齐 Today「添加与你有关的文件」）：写明的直写、推断进待确认；删文件连带删它记下的；注销/导出覆盖。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-files-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_EXTRACT_PATH = path.join(dir, 'extract-pending.json');

const M = await import('./application/memoryFiles.js');
const { createMemoryStore } = await import('./memory.js');
const { listPending } = await import('./extractStore.js');

const RESUME = '张三，产品经理，现在在网易工作。\n\n喜欢跑步，每周跑三次。对花生过敏。\n\n大学在浙江大学读的计算机。';
// 假模型：按段落给 said 事实（原文锚点逐字）+ 一条 guess
const request = async ({ messages }) => {
  const text = messages[messages.length - 1].content;
  const memories = [];
  if (text.includes('网易')) memories.push({ content: '用户在网易工作', subject: 'self', basis: 'said', evidence: '现在在网易工作' });
  if (text.includes('花生')) memories.push({ content: '用户对花生过敏', subject: 'self', basis: 'said', evidence: '对花生过敏' });
  if (text.includes('跑步')) memories.push({ content: '用户很注重健康', subject: 'self', basis: 'guess', evidence: '喜欢跑步' });
  return { ok: true, value: { memories } };
};

test('切段：按段落、超长硬切、最多 12 段并标 truncated', () => {
  assert.deepEqual(M.chunkText('a\n\nb', 1500).chunks, ['a\nb']);
  const long = M.chunkText(Array.from({ length: 20 }, (_, i) => 'x'.repeat(1400) + i).join('\n\n'));
  assert.equal(long.chunks.length, 12);
  assert.equal(long.truncated, true);
});

test('上传 → 后台读：写明的直写（来源「文件 · 名」）、推断进待确认；列表/详情可见记下了什么', async () => {
  const actor = 'mf-a';
  const r = M.addMemoryFile(actor, { name: '我的简历.md', text: RESUME }, { request });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.file.status, 'reading');
  const done = await M.memoryFileJob(r.file.fileId);
  assert.equal(done.ok, true, JSON.stringify(done));
  const facts = createMemoryStore().list({ actor, scope: 'global' }).items;
  assert.deepEqual(facts.map((f) => [f.text, f.source, f.certainty]).sort(), [['用户在网易工作', '文件 · 我的简历.md', 'stated'], ['用户对花生过敏', '文件 · 我的简历.md', 'stated']]);
  assert.ok(listPending(actor).some((p) => p.text === '用户很注重健康'), '推断进待确认');
  const list = M.listMemoryFiles(actor);
  assert.equal(list.items[0].status, 'done');
  assert.equal(list.items[0].remembered, 2);
  assert.equal(list.items[0].text, undefined, '列表不带原文');
  const one = M.getMemoryFile(actor, r.file.fileId);
  assert.equal(one.text, RESUME);
  assert.deepEqual(one.facts.map((f) => f.text).sort(), ['用户在网易工作', '用户对花生过敏']);
  assert.equal(M.getMemoryFile('mf-other', r.file.fileId).ok, false, '别人看不到');
});

test('删文件：连它记下的条目一起删；他改过的（来源不再是这份文件）留着', async () => {
  const actor = 'mf-b';
  const r = M.addMemoryFile(actor, { name: '简历.txt', text: RESUME }, { request });
  await M.memoryFileJob(r.file.fileId);
  const store = createMemoryStore();
  const peanut = store.list({ actor, scope: 'global' }).items.find((f) => f.text.includes('花生'));
  // 模拟「他改过」：更正后来源不再是这份文件
  const raw = JSON.parse(fs.readFileSync(process.env.TOMORROW_MEMORY_PATH, 'utf8'));
  raw.facts.find((f) => f.factId === peanut.factId).source = '记忆页 · 你改的';
  fs.writeFileSync(process.env.TOMORROW_MEMORY_PATH, JSON.stringify(raw));
  const d = M.deleteMemoryFile(actor, r.file.fileId);
  assert.equal(d.ok, true);
  assert.equal(d.forgotten, 1);
  assert.deepEqual(createMemoryStore().list({ actor, scope: 'global' }).items.map((f) => f.text), ['用户对花生过敏'], '他改过的留着');
  assert.equal(M.listMemoryFiles(actor).items.length, 0);
});

test('校验与开关：名字/长度/条数上限；开关关 → disabled；模型不可用 → failed 且不留半截', async () => {
  assert.equal(M.addMemoryFile('mf-c', { name: '', text: 'abc' }).code, 'invalid_input');
  assert.equal(M.addMemoryFile('mf-c', { name: 'a/b', text: 'abc' }).code, 'invalid_input');
  assert.equal(M.addMemoryFile('mf-c', { name: 'a', text: 'x'.repeat(M.MAX_FILE_CHARS + 1) }).code, 'invalid_input');
  assert.equal(M.addMemoryFile('mf-c', { name: 'a', text: 'abc' }, { env: { ...process.env, TOMORROW_MEMORY_FILES: '0' } }).code, 'disabled');
  const r = M.addMemoryFile('mf-c', { name: 'x.txt', text: RESUME }, { request: async () => ({ ok: false, code: 'model_down' }) });
  await M.memoryFileJob(r.file.fileId);
  const f = M.listMemoryFiles('mf-c').items[0];
  assert.equal(f.status, 'failed');
  assert.equal(f.error, 'model_down');
});

test('数据权利：注销清除清单含 memory-files', () => {
  const src = fs.readFileSync(new URL('./application/ownerPurge.js', import.meta.url), 'utf8');
  assert.match(src, /\['memory-files','TOMORROW_MEMORY_FILES_PATH','memory-files\.json'\]/);
  const exp = fs.readFileSync(new URL('../../app/api/tomorrow/export/route.js', import.meta.url), 'utf8');
  assert.match(exp, /memoryFiles/);
});

test('交叉验证补：删文件连它进的待确认一起撤；读到一半被删就不再调模型；读一半进程没了显示中断', async () => {
  const actor = 'mf-d';
  let calls = 0;
  const slow = async (opts) => { calls++; return request(opts); };
  const r = M.addMemoryFile(actor, { name: '简历2.txt', text: RESUME }, { request: slow });
  await M.memoryFileJob(r.file.fileId);
  assert.ok(listPending(actor).some((p) => p.text === '用户很注重健康'));
  const d = M.deleteMemoryFile(actor, r.file.fileId);
  assert.equal(d.withdrawn, 1);
  assert.equal(listPending(actor).some((p) => p.text === '用户很注重健康'), false, '推断的待确认也撤了');
  // 读到一半删：第二段起不再调模型
  const many = Array.from({ length: 6 }, (_, i) => '第' + i + '段，我在网易工作。'.repeat(60)).join('\n\n');
  let n = 0;
  const r2 = M.addMemoryFile(actor, { name: '长文.txt', text: many }, { request: async (o) => { n++; if (n === 1) M.deleteMemoryFile(actor, r2.file.fileId); return request(o); } });
  await M.memoryFileJob(r2.file.fileId);
  assert.equal(n, 1, '删了就停');
  const file = path.join(dir, 'memory-files.json');
  const st = JSON.parse(fs.readFileSync(file, 'utf8'));
  st.files.push({ actor, fileId: 'mf-00000000-0000-0000-0000-000000000000', name: 'x', chars: 3, text: 'xxx', status: 'reading', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', factIds: [] });
  fs.writeFileSync(file, JSON.stringify(st));
  const v = M.listMemoryFiles(actor).items.find((f) => f.name === 'x');
  assert.equal(v.status, 'failed');
  assert.equal(v.error, 'interrupted');
});
