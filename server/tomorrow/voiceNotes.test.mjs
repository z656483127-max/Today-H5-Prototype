// B2 语音笔记验收：幂等、稳定 ID、零写入语义、隔离、有界
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveVoiceNote, listVoiceNotes, voiceNoteIdOf, validVoiceNote, VOICE_NOTE_SOURCE } from './voiceNotes.js';

function tmpEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vnote-'));
  return { dir, env: { TOMORROW_VOICE_NOTES_PATH: path.join(dir, 'voice-notes.json') } };
}

test('入参校验：text 非空 ≤2000、operationId 必填 ≤128', () => {
  assert.equal(validVoiceNote({ text: '转写内容', operationId: 'op-1' }), true);
  assert.equal(validVoiceNote({ text: '', operationId: 'op-1' }), false);
  assert.equal(validVoiceNote({ text: 'x', operationId: '' }), false);
  assert.equal(validVoiceNote({ text: 'x'.repeat(2001), operationId: 'op' }), false);
  assert.equal(validVoiceNote({ text: 'x', operationId: 'o'.repeat(129) }), false);
});

test('保存一条：source=语音·转写、含稳定 id、列表可读', () => {
  const { dir, env } = tmpEnv();
  const r = saveVoiceNote({ actor: 'u1', text: '明天下午三点准备演示材料', operationId: 'op-1', env });
  assert.equal(r.ok, true);
  assert.equal(r.created, true);
  assert.equal(r.note.source, VOICE_NOTE_SOURCE);
  assert.equal(r.note.id, voiceNoteIdOf({ actor: 'u1', operationId: 'op-1' }));
  const list = listVoiceNotes({ actor: 'u1', env });
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].text, '明天下午三点准备演示材料');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('重复确认（同 operationId）只保存一条：created=false', () => {
  const { dir, env } = tmpEnv();
  const a = saveVoiceNote({ actor: 'u1', text: '同一句转写', operationId: 'op-dup', env });
  const b = saveVoiceNote({ actor: 'u1', text: '同一句转写', operationId: 'op-dup', env });
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(b.note.id, a.note.id);
  assert.equal(listVoiceNotes({ actor: 'u1', env }).items.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('取消/失败零写入：不调用保存 = 列表为空；非法入参被拒且不写', () => {
  const { dir, env } = tmpEnv();
  assert.equal(listVoiceNotes({ actor: 'u1', env }).items.length, 0, '未调用保存时零写入');
  const bad = saveVoiceNote({ actor: 'u1', text: '', operationId: 'op-x', env });
  assert.equal(bad.ok, false);
  assert.equal(listVoiceNotes({ actor: 'u1', env }).items.length, 0, '非法入参不写入');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('账号隔离：u1 的笔记不出现在 u2 列表', () => {
  const { dir, env } = tmpEnv();
  saveVoiceNote({ actor: 'u1', text: 'u1 的私密笔记', operationId: 'op-a', env });
  saveVoiceNote({ actor: 'u2', text: 'u2 的笔记', operationId: 'op-b', env });
  const u1 = listVoiceNotes({ actor: 'u1', env }).items.map((n) => n.text);
  const u2 = listVoiceNotes({ actor: 'u2', env }).items.map((n) => n.text);
  assert.deepEqual(u1, ['u1 的私密笔记']);
  assert.deepEqual(u2, ['u2 的笔记']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('有界：超过 200 条只保留最近 200', () => {
  const { dir, env } = tmpEnv();
  for (let i = 0; i < 205; i++) saveVoiceNote({ actor: 'u1', text: '笔记' + i, operationId: 'op-' + i, env });
  assert.equal(listVoiceNotes({ actor: 'u1', env, limit: 500 }).items.length, 200);
  fs.rmSync(dir, { recursive: true, force: true });
});
