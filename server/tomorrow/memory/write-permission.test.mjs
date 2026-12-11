// U8 记忆写入方权限矩阵（2026-12-11）：chat / steward / nightly / import 四个写入方各写各的格子，越权一律拒绝。
// 覆盖：权限表本身、未声明/未知名、四条真实越权路径（对话冒充推断、导入替它记账、夜间写他的口吻、写入方伪造标签）、
//       门面 saveAs、HTTP 请求体剥离写入方与来源性质。
// 隔离：mkdtemp + 静态 import 前先设 STORE_BACKEND/STORE_DATA_DIR（同 memory/authority.test.mjs 写法）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-writeperm-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dir, LEGACY_STORE_DIR: dir, SCHEDULER_ENABLED: '0',
  TOMORROW_AUTHN_ENABLED: '0', TOMORROW_DEMO_ACTOR: 'write-perm-review',
  P5_SESSION_SECRET: 'memory-writeperm-test-only',
});
registerHooks({
  resolve(specifier, context, next) {
    const location = specifier === 'next/server' ? path.join(root, 'node_modules/next/server.js')
      : specifier.startsWith('@/') ? path.join(root, specifier.slice(2)) : null;
    if (!location) return next(specifier, context);
    const file = [location, location + '.js', path.join(location, 'index.js')].find((f) => fs.statSync(f, { throwIfNoEntry: false })?.isFile());
    return { url: pathToFileURL(file).href, shortCircuit: true };
  },
});
const { ensureSqlite } = await import('../../store/sqlite.js');
const db = ensureSqlite();
const { createMemoryStore } = await import('../memory.js');
const perm = await import('./writePermission.js');
const { issueSession } = await import('../../p5/auth.js');
const { POST } = await import('../../../app/api/tomorrow/memory/route.js');
const actor = process.env.TOMORROW_DEMO_ACTOR;
const store = createMemoryStore();
after(() => { db.close(); delete globalThis.__todaySqlite; fs.rmSync(dir, { recursive: true, force: true }); });

const texts = () => (store.list({ actor, scope: 'global' }).items || []).map((f) => f.text);
const saved = (body) => store.saveAs(body.writer, actor, { scope: 'global', ...body.rest });

test('U8-01 权限表：只认四个写入方，每格都不空；「我猜的」只有夜间、「我办成的」只有管家', () => {
  assert.deepEqual([...perm.MEMORY_WRITERS], ['chat', 'steward', 'nightly', 'import']);
  const snap = perm.writeMatrixSnapshot();
  assert.equal(snap.length, 4);
  for (const row of snap) {
    for (const field of ['intents', 'scopes', 'subjects', 'certainty', 'types', 'provenance']) {
      assert.ok(Array.isArray(row[field]) && row[field].length > 0, row.writer + '.' + field + ' 不能是空格子');
    }
  }
  const byWriter = Object.fromEntries(snap.map((row) => [row.writer, row]));
  assert.deepEqual(byWriter.nightly.certainty, ['inferred']);
  assert.deepEqual(byWriter.nightly.subjects, ['self']);
  assert.deepEqual(byWriter.nightly.provenance, ['nightly_inference']);
  assert.equal(byWriter.nightly.intents.includes('update'), false, '夜间不能改写既有条目');
  assert.ok(byWriter.steward.provenance.includes('agent_accomplishment'));
  assert.equal(byWriter.chat.provenance.includes('agent_accomplishment'), false, '对话不能替它记账');
  assert.equal(byWriter.import.provenance.includes('agent_accomplishment'), false);
  // 表是冻结的只读导出：调用方拿到的快照改动不影响表本身
  byWriter.chat.subject_typo = ['x'];
  assert.equal(perm.writeMatrixSnapshot().find((r) => r.writer === 'chat').subject_typo, undefined);
});

test('U8-02 没声明写入方=旧路径一字不改；拼错的写入方=拒绝（不会被当成没声明放过）', () => {
  assert.equal(perm.checkMemoryWrite(undefined, { fact: {} }).ok, true);
  assert.equal(perm.checkMemoryWrite(null, { fact: {} }).ok, true);
  const typo = perm.checkMemoryWrite('chatt', { fact: {} });
  assert.equal(typo.ok, false);
  assert.equal(typo.code, 'forbidden');
  assert.equal(typo.reason, 'writer');
  const denied = saved({ writer: 'chatt', rest: { text: '拼错的写入方' } });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'forbidden');
  assert.ok(!texts().includes('拼错的写入方'), '越权/未知写入方一律不落盘');
});

test('U8-03 越权拒绝：对话不能冒充「我猜的」，也不能写「我办成的」', () => {
  const fakeInference = saved({ writer: 'chat', rest: { text: '伪装夜间推断', certainty: 'inferred', provenance: 'nightly_inference' } });
  assert.equal(fakeInference.ok, false);
  assert.equal(fakeInference.code, 'forbidden');
  const fakeAccomplishment = saved({ writer: 'chat', rest: { text: '伪装办成的事', subject: 'agent', provenance: 'agent_accomplishment' } });
  assert.equal(fakeAccomplishment.ok, false);
  assert.equal(fakeAccomplishment.code, 'forbidden');
  assert.ok(!texts().includes('伪装夜间推断') && !texts().includes('伪装办成的事'));
  // 对话自己的格子照旧可写：他的自述、它答应的
  assert.equal(saved({ writer: 'chat', rest: { text: '我最近在学游泳' } }).ok, true);
  assert.equal(saved({ writer: 'chat', rest: { text: '我答应过：以后先给结论', subject: 'agent' } }).ok, true);
});

test('U8-04 导入：只能记文件里「他说的」——不能写主体=它自己，也不能标成我猜的/办成的', () => {
  const asAgent = saved({ writer: 'import', rest: { text: '导入伪造自称', subject: 'agent' } });
  assert.equal(asAgent.ok, false);
  assert.equal(asAgent.reason, 'subject');
  const asInference = saved({ writer: 'import', rest: { text: '导入成推断', certainty: 'inferred', provenance: 'nightly_inference' } });
  assert.equal(asInference.ok, false);
  const ok = saved({ writer: 'import', rest: { text: '文件里写明的：我对花生过敏', source: '文件 · 体检报告.txt' } });
  assert.equal(ok.ok, true);
  assert.equal(ok.fact.subject, 'self');
  assert.equal(ok.fact.certainty, 'stated');
  // 文件读进来也可以标成 file_import（导入方自己的来源性质）
  assert.equal(saved({ writer: 'import', rest: { text: '文件读入：住在杭州', provenance: 'file_import' } }).ok, true);
});

test('U8-05 夜间：只产 subject=self / certainty=inferred / nightly_inference，且只能 derive 不能 update', () => {
  const base = { scope: 'global', subject: 'self', certainty: 'inferred', type: 'fact', provenance: 'nightly_inference' };
  assert.equal(perm.checkMemoryWrite('nightly', { intent: 'derive', fact: base }).ok, true);
  for (const bad of [
    { ...base, certainty: 'stated' },     // 写成他的口吻
    { ...base, certainty: 'confirmed' },
    { ...base, subject: 'agent' },        // 写成它自己
    { ...base, provenance: 'user_statement' },
    { ...base, scope: 'task' },
    { ...base, type: 'goal' },
  ]) {
    const verdict = perm.checkMemoryWrite('nightly', { intent: 'derive', fact: bad });
    assert.equal(verdict.ok, false, JSON.stringify(bad));
    assert.equal(verdict.code, 'forbidden');
  }
  assert.equal(perm.checkMemoryWrite('nightly', { intent: 'update', fact: base }).ok, false, '夜间不能改写既有条目');
  assert.equal(perm.checkMemoryWrite('nightly', { intent: 'create', fact: base }).ok, false, '夜间只走 derive');
});

test('U8-06 管家能记「它替你办成的事」，别人不能（U9 的写入方就是管家）', () => {
  const r = saved({
    writer: 'steward',
    rest: { text: '我替你办成了：提醒《喝水》已经送达', subject: 'agent', certainty: 'confirmed', provenance: 'agent_accomplishment', source: '我替你办的事 · reminder_delivered · 喝水' },
  });
  assert.equal(r.ok, true);
  assert.equal(r.fact.subject, 'agent');
  assert.equal(r.fact.provenance, 'agent_accomplishment');
  // 同一句用对话身份再写一次 → 拒绝（provenance 越权），且不覆盖上面的管家记录
  const forged = saved({
    writer: 'chat',
    rest: { text: '我替你办成了：提醒《喝水》已经送达', subject: 'agent', certainty: 'confirmed', provenance: 'agent_accomplishment' },
  });
  assert.equal(forged.ok, false);
});

test('U8-07 记忆标签与规则复核只有管家能写：对话身份的标签写入被拒且不改条目', () => {
  const fact = saved({ writer: 'chat', rest: { text: '我住在杭州' } }).fact;
  const denied = store.labelSensitivity(actor, [{ factId: fact.factId, level: 'health' }], { writer: 'chat' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'forbidden');
  assert.equal(store.get(actor, fact.factId).fact.sensitivity, undefined, '被拒的标签不得落盘');
  const labelled = store.labelSensitivity(actor, [{ factId: fact.factId, level: 'normal' }], { writer: 'steward' });
  assert.equal(labelled.ok, true);
  assert.equal(store.get(actor, fact.factId).fact.sensitivity, 'normal');
  assert.equal(perm.checkLabelWrite(undefined).ok, true, '没声明写入方的旧调用方行为不变');
  assert.equal(perm.checkLabelWrite('nightly').ok, false);
  assert.equal(perm.checkLabelWrite('muse').code, 'forbidden');
});

test('U8-08 网页写入不能声明写入方或来源性质：请求体里的 writer/provenance 一律剥掉', async () => {
  const res = await POST(new Request('http://example.test/api/tomorrow/memory', {
    method: 'POST',
    headers: { 'x-p5-session': issueSession(actor), 'content-type': 'application/json' },
    body: JSON.stringify({ scope: 'global', text: '网页伪造推断', writer: 'nightly', provenance: 'nightly_inference', certainty: 'inferred' }),
  }));
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.fact.provenance, 'user_statement', '来源性质不能被网页指定');
  assert.equal(json.fact.writtenBy, undefined);
  assert.equal(store.get(actor, json.fact.factId).fact.provenance, 'user_statement');
});
