// 数据地图守卫（cc 2026-12-10）：生产代码里出现的每一个存储文件，必须在这张表里写明「注销时怎么清」——
// 新加存储忘了登记清除 = 测试失败（防删号后残留）。分类：
//   purged    —— ownerPurge / admin.purgeUser 按 owner 清除
//   account   —— 账号本身（软删 + 审计保留，按设计）
//   system    —— 不含个人内容的系统状态（心跳、全局计费库外的运维数据）
//   legacy    —— 受保护的旧演示库（不在账号模式里用）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 跨平台：URL.pathname 在 Windows 上是 '/C:/...'，拼路径会变成 'C:\C:\...'（E 线 2026-12-10 修）。
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const DATA_MAP = {
  purged: ['tomorrow-state.json', 'calendar.json', 'routines.json', 'proactive-queue.json', 'push-subscriptions.json', 'voice-notes.json', 'video-frames.json',
    'automations.json', 'brake.json', 'capacity-log.json', 'delivery-states.json', 'engagement-quota.json', 'dynamics-state.json', 'extract-pending.json',
    'x9.json', 'ask-log.json', 'asks.json', 'convos.json', 'scene-state.json', 'x9feed.json', 'suppression-rules.json', 'card-actions.json', 'usage.json',
    'judge-wake.json', 'person-profile.json', 'nightly-runs.json', 'verifier-log.json', 'proactive-shadow.json', 'agent-tasks.json', 'memory-files.json',
    'chat-files.json', 'timing-feedback.json', 'capability-usage.json', 'run-ledger.json', 'plan-runs.json', 'agent-task-budget.json',
    'messages.json', 'conversations.json', 'memory.json', 'persona.json', 'relations.json', 'app.sqlite', 'billing.sqlite', 'tomorrow.sqlite' /* E0：迁进 SQLite 的热数据（消息…） */,
    'relation-rejects.json', 'brief-schedule.json', 'tck-pregenerate.json', 'eval-inbox.json', 'nomemory.json', 'owner-flags.json', 'index.json' /* tck 卡片索引 */,
    'work-artifacts.json' /* 工作域产物登记表（2026-12-14）：按 owner 清除 */,
    'work-followups.json' /* 第二轮 P0-1 追问跟进 pending（owner+会话）：按 owner 清除 */,
    'work-notifications.json' /* 第二轮 P0-3 到点投递记录：按 owner 清除 */,
    'judgments.json' /* W3 判断留痕可选新记录（2026-12-14）：按 owner 剥除 */,
    'semantic-shadow.json' /* 任务卡 20261217-02 P1 语义判断影子日志（不含原文）：按 actor 剥除 */,
    'memory-embeddings.json' /* W1 语义索引（2026-12-14）：owners[actor] 的向量 + 文本 hash（派生缓存，不存原文），按 owner 剥离 */],
  account: ['authn.sqlite'],
  system: ['loop-heartbeats.json', 'loop-alerts.json'],
  legacy: ['p5.sqlite', 'store.json'],
};

function prodFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) prodFiles(p, out);
    else if (/\.(m?js)$/.test(e.name) && !/\.test\.m?js$/.test(e.name)) out.push(p);
  }
  return out;
}

test('生产代码里的每个存储文件都在数据地图里写明了注销怎么清', () => {
  const known = new Set(Object.values(DATA_MAP).flat());
  const found = new Map();
  for (const f of [...prodFiles(path.join(ROOT, 'server')), ...prodFiles(path.join(ROOT, 'app')), ...prodFiles(path.join(ROOT, 'lib'))]) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/(?:'data'\)?\)?|STORE_DATA_DIR[^'\n]{0,80}|dataDir(?:Of)?\(env\)|\.data'\)?\)?),\s*'([a-z0-9-]+\.(?:json|sqlite))'/g)) found.set(m[1], path.relative(ROOT, f));
  }
  const missing = [...found].filter(([name]) => !known.has(name)).map(([n, f]) => n + ' ← ' + f);
  assert.deepEqual(missing, [], '新存储要先在 DATA_MAP 登记，并在 ownerPurge 里写清除');
  assert.ok(found.size >= 30, '扫描生效（找到 ' + found.size + ' 个）');
});

test('登记为 purged 的 JSON/SQLite 确实出现在清除代码里', () => {
  const purge = fs.readFileSync(path.join(ROOT, 'server/tomorrow/application/ownerPurge.js'), 'utf8')
    + fs.readFileSync(path.join(ROOT, 'server/tomorrow/application/admin.js'), 'utf8');
  const notIn = DATA_MAP.purged.filter((n) => n !== 'index.json' && n !== 'agent-task-budget.json' && !purge.includes("'" + n + "'"));
  assert.deepEqual(notIn, []);
  assert.match(purge, /purgeTck\(owner,env\)/, 'tck 索引经 store.purgeOwner 清');
  assert.match(purge, /agentTaskBudgetPath\(env\)/);
  assert.match(purge, /dropFtsSidecar\(env\)/, '记忆全文检索侧车（含正文）一并删除');
});

test('补漏的四项真能清：relation-rejects / brief-schedule / tck-pregenerate 按 owner 剥离，FTS 侧车删除', async () => {
  const os = await import('node:os');
  const { purgeAdditionalDomains } = await import('./application/ownerPurge.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dmap-'));
  const w = (n, v) => fs.writeFileSync(path.join(dir, n), JSON.stringify(v));
  w('relation-rejects.json', { version: 1, items: [{ actor: 'own-1', text60: '我和老王…' }, { actor: 'own-2', text60: 'x' }] });
  w('brief-schedule.json', { version: 1, actors: { 'own-1': { lastRunDay: '2026-12-10' }, 'own-2': {} } });
  w('tck-pregenerate.json', { version: 1, actors: { 'own-1': { day: '2026-12-10' } } });
  fs.writeFileSync(path.join(dir, 'memory.json.fts.sqlite'), 'x');
  const r = purgeAdditionalDomains('own-1', { STORE_DATA_DIR: dir });
  const byName = Object.fromEntries(r.map((d) => [d.name, d]));
  for (const n of ['relation-rejects', 'brief-schedule', 'tck-pregenerate', 'memory-fts']) assert.ok(byName[n] && !byName[n].failed, n + ' ' + JSON.stringify(byName[n]));
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'relation-rejects.json'), 'utf8'), /own-1|老王/);
  assert.match(fs.readFileSync(path.join(dir, 'relation-rejects.json'), 'utf8'), /own-2/, '别人的不动');
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'brief-schedule.json'), 'utf8'), /own-1/);
  assert.equal(fs.existsSync(path.join(dir, 'memory.json.fts.sqlite')), false);
});

test('导出补全：人格、问答回答、日历、例程、语音笔记、反馈、别再提都在导出里（数据地图「建议补」项）', () => {
  const route = fs.readFileSync(path.join(ROOT, 'app/api/tomorrow/export/route.js'), 'utf8');
  for (const k of ['persona', 'asks', 'calendar', 'routines', 'voiceNotes', 'feedback', 'suppression']) assert.match(route, new RegExp('\\b' + k + ": '"), '导出说明里有 ' + k);
  assert.match(route, /\.\.\.extras,/);
  const ex = fs.readFileSync(path.join(ROOT, 'server/tomorrow/application/exportExtras.js'), 'utf8');
  assert.match(ex, /fail-closed/);
});
