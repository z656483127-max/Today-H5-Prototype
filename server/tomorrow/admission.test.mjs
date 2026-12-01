import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-admission-'));
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.SCHEDULER_ENABLED = '0';
const { admitCandidate, listCandidates } = await import('./admission.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const source = { id: 'calendar', name: '用户的日历' };
const payload = () => ({ fact: '  明天有一次会议\n',
  evidences: [{ text: '会议原文', observedAt: '2026-12-01T17:00:00+08:00' }],
  freshUntil: '2026-12-02T17:00:00+08:00',
});

test.after(() => {
  globalThis.__todaySqlite?.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('导入和拒绝零持久化；每条证据必须包含来源及原始观察时间，序列化失败显式返回', () => {
  assert.equal(fs.existsSync(process.env.STORE_DATA_DIR), false);
  assert.equal(admitCandidate(null).reasonCode, 'empty_fact');
  for (const evidence of [null, {}, { text: '无时间' }, { observedAt: '2026-12-01T09:00:00Z' }, { text: '坏时间', observedAt: 'never' }]) {
    const result = admitCandidate({ actor: 'a', source, payload: { ...payload(), evidences: [evidence] } });
    assert.equal(result.ok, false);
    assert.equal(result.reasonCode, 'no_evidence');
    assert.equal(result.candidate, undefined);
  }
  const circular = { id: 'circular' }; circular.self = circular;
  assert.equal(admitCandidate({ actor: 'a', source: circular, payload: payload() }).code, 'admission.invalid_input');
  assert.equal(admitCandidate({ actor: '', source, payload: payload() }).ok, false);
  assert.equal(listCandidates(null).ok, false);
  assert.equal(fs.existsSync(process.env.STORE_DATA_DIR), false);
});

test('候选原文和证据快照持久化，修改调用方对象不能改库，关闭数据库后重开按账号恢复', () => {
  const input = payload();
  const result = admitCandidate({ actor: '__proto__', source, payload: input });
  assert.equal(result.ok, true);
  assert.equal(result.candidate.fact, input.fact);
  assert.equal(result.candidate.evidences[0].observedAt, input.evidences[0].observedAt);
  assert.equal(result.candidate.freshUntil, '2026-12-02T09:00:00.000Z');
  input.evidences[0].text = '事后改写';
  result.candidate.source.name = '事后来源改写';
  globalThis.__todaySqlite.close();
  delete globalThis.__todaySqlite;
  const read = listCandidates({ actor: '__proto__' });
  assert.equal(read.ok, true);
  assert.equal(read.items[0].id, result.candidate.id);
  assert.equal(read.items[0].evidences[0].text, '会议原文');
  assert.equal(read.items[0].source.name, source.name);
  assert.deepEqual(listCandidates({ actor: 'other' }).items, []);
});

test('写入失败不给成功编号、不污染候选池；恢复后可重试，读取损坏数据显式失败', () => {
  const db = ensureSqlite();
  db.exec("CREATE TEMP TRIGGER stop_admission BEFORE INSERT ON tomorrow_admission_candidates BEGIN SELECT RAISE(ABORT,'test interrupted'); END");
  try {
    const failure = admitCandidate({ actor: 'atomic', source, payload: payload() });
    assert.equal(failure.code, 'admission.storage_error');
    assert.equal(failure.ok, false);
    assert.equal(failure.candidate, undefined);
    assert.deepEqual(listCandidates({ actor: 'atomic' }).items, []);
  } finally { db.exec('DROP TRIGGER stop_admission'); }
  assert.equal(admitCandidate({ actor: 'atomic', source, payload: payload() }).ok, true);
  db.prepare("UPDATE tomorrow_admission_candidates SET evidences_json='[]' WHERE actor=?").run('atomic');
  assert.equal(listCandidates({ actor: 'atomic' }).code, 'admission.storage_error');
  assert.equal(listCandidates({ actor: '__proto__' }).items.length, 1);
});

test('并行进程写入各自原子提交，同账号和不同账号的候选均不丢失', async () => {
  ensureSqlite();
  const run = promisify(execFile);
  const code = `import { admitCandidate } from './server/tomorrow/admission.js';
    const input = JSON.parse(process.argv[1]);
    console.log(JSON.stringify(admitCandidate(input)));`;
  const jobs = ['parallel-a', 'parallel-b', 'parallel-a'].map((actor, i) => ({ actor, source,
    payload: { ...payload(), fact: '并行原文 ' + i } }));
  const results = await Promise.all(jobs.map(input => run(process.execPath,
    ['--input-type=module', '-e', code, JSON.stringify(input)], { cwd: process.cwd(), env: process.env })));
  assert.ok(results.every(result => JSON.parse(result.stdout).ok));
  assert.equal(listCandidates({ actor: 'parallel-a' }).items.length, 2);
  assert.equal(listCandidates({ actor: 'parallel-b' }).items.length, 1);
});
