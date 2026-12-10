// F10（2026-12-11）：每周失败样本回流提示的验收。
// 合同：
//   ① 草稿带「回复摘录 + turnId/msgId」，审阅人能定位现场，但仍不含账号/owner；
//   ② weekly-inbox 只写 --out-dir（草稿 JSON + 审阅单），绝不改 cases.json / baseline.json；
//   ③ 候选箱为空/文件缺失时安全返回 0，并生成空审阅单，不制造假样本。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const INBOX = path.join(HERE, 'inbox.mjs');
const WEEKLY = path.join(HERE, 'weekly-inbox.mjs');
const CASES = path.join(HERE, 'cases.json');
const BASELINE = path.join(HERE, 'baseline.json');
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function fixture({ empty = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'f10-inbox-'));
  if (!empty) {
    fs.writeFileSync(path.join(dir, 'eval-inbox.json'), JSON.stringify({
      version: 1,
      items: [
        { actor: 'owner-secret-9', kind: 'claim:artifact_unbacked', request: '帮我做个 Excel', turnId: 't1', reasons: ['artifact_claim'], at: '2026-12-11T01:00:00.000Z' },
        { actor: 'owner-secret-9', kind: 'rating_down', msgId: 'assistant-t2', reasons: ['too_verbose'], at: '2026-12-11T01:05:00.000Z' },
      ],
    }));
    fs.writeFileSync(path.join(dir, 'messages.json'), JSON.stringify({
      version: 1,
      conversations: [{
        actor: 'owner-secret-9', conversationId: 'main', items: [
          { id: 'user-t2', role: 'user', text: '周末去哪玩', ts: '2026-12-11T01:04:50.000Z' },
          { id: 'assistant-t2', role: 'assistant', text: '推荐去杭州，周六早上出发。', ts: '2026-12-11T01:05:00.000Z' },
        ],
      }],
    }));
  }
  return dir;
}
function run(script, args, store) {
  return spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, STORE_DATA_DIR: store, TOMORROW_EVAL_INBOX: '1', TOMORROW_MESSAGES_PATH: '' },
    encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
  });
}

test('inbox 草稿：带回复摘录与 turnId/msgId，不带账号', () => {
  const dir = fixture();
  try {
    const r = run(INBOX, [], dir);
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.count, 2);
    const rated = j.drafts.find((d) => d.kind === 'rating_down');
    assert.equal(rated.msgId, 'assistant-t2');
    assert.match(rated.reply, /推荐去杭州/);
    assert.equal(j.drafts.find((d) => d.kind === 'claim:artifact_unbacked').turnId, 't1');
    assert.doesNotMatch(r.stdout, /owner-secret-9/, '草稿必须去掉账号/owner');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('weekly-inbox：只写 out-dir，生成审阅单，cases.json/baseline.json 逐字节不变', () => {
  const dir = fixture();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'f10-out-'));
  const before = { cases: sha(CASES), baseline: sha(BASELINE) };
  try {
    const r = run(WEEKLY, ['--out-dir', out, '--week', '2026-12-11'], dir);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /候选 2 条/);
    assert.match(r.stdout, /未修改 cases\.json/);
    const json = JSON.parse(fs.readFileSync(path.join(out, 'drafts-2026-12-11.json'), 'utf8'));
    assert.equal(json.count, 2);
    assert.equal(json.schema, 'tomorrow-eval-inbox-weekly.v1');
    assert.equal(json.drafts.find((d) => d.kind === 'rating_down').reviewStatus, 'pending');
    const md = fs.readFileSync(path.join(out, 'REVIEW-2026-12-11.md'), 'utf8');
    assert.match(md, /人工审/);
    assert.match(md, /不会自动改 `cases\.json`/);
    assert.match(md, /推荐去杭州/);
    assert.doesNotMatch(JSON.stringify(json) + md, /owner-secret-9/, '审阅包必须去掉账号/owner');
    assert.deepEqual(fs.readdirSync(out).sort(), ['REVIEW-2026-12-11.md', 'drafts-2026-12-11.json']);
    assert.equal(sha(CASES), before.cases, 'cases.json 不许被写');
    assert.equal(sha(BASELINE), before.baseline, 'baseline.json 不许被写');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('weekly-inbox：空候选/缺文件也返回 0，生成空审阅单；--print-schedule 只打印不落盘', () => {
  const dir = fixture({ empty: true });
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'f10-empty-'));
  try {
    const r = run(WEEKLY, ['--out-dir', out, '--week', '2026-12-12', '--json'], dir);
    assert.equal(r.status, 0, r.stderr);
    const j = JSON.parse(r.stdout);
    assert.equal(j.count, 0);
    assert.match(fs.readFileSync(path.join(out, 'REVIEW-2026-12-12.md'), 'utf8'), /候选箱为空/);
    const schedule = spawnSync(process.execPath, [WEEKLY, '--print-schedule', '--out-dir', out], { encoding: 'utf8', timeout: 30000 });
    assert.equal(schedule.status, 0, schedule.stderr);
    assert.match(schedule.stdout, /schtasks/);
    assert.match(schedule.stdout, /0 10 \* \* 1/);
    assert.deepEqual(fs.readdirSync(out).sort(), ['REVIEW-2026-12-12.md', 'drafts-2026-12-12.json'], '--print-schedule 不许写文件');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});
