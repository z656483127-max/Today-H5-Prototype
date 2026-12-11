#!/usr/bin/env node
// bench12 补充六维 · 守卫层回放 runner（不调模型、不联网；真机项只在显式 --live 时跑）
//
// 维度与用例口径（对应 Today Bench 12 维里 bench12.v1 未测的 6 维）：
//   email           邮件处理：接入契约/去重/草稿技能 + 真实 Gmail/收件箱/发信/线程/端到端（后 5 项目前失败=0 分起点）
//   restraint       主动克制：无话可说时真沉默、禁忌/弱记忆/旧记忆不说、屏蔽/日上限守住、该说时不被误杀、失败 fail-closed
//   speed           响应速度：本地守卫层 100 例 p95 / 全量耗时 / 主动评估耗时；--live 时加 /api/health、首页、401 的本地真机 p95
//   connected_apps  连接广度：连接器框架/本地日历全链路/撤销/未接入显式失败/目录开关 + 5 家外部应用真实可连接
//   privacy         权限与隐私：令牌密文（AAD 绑定）/错账号解不开/无密钥显式失败/撤销清令牌/作用域/过期/账号隔离/删除只删本人；--live 时加未登录 401
//   published_metrics 质量度量公开：客观审计（方法版本、覆盖率标签、未测不算零、主观维度不打分、12 维齐全、每维有证据、报告元数据）
//
// 用法：node scripts/eval/bench12-extra.run.mjs --out <report.json> [--live http://127.0.0.1:3803]
// 说明：本文件必须独立成进程运行（env 在 import 产品模块前设置）；bench12-extra.mjs 负责起子进程与收报告。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
if (process.cwd() !== ROOT) process.chdir(ROOT);

// ---------- 参数 ----------
function arg(name) { const i = process.argv.indexOf('--' + name); return i >= 0 ? process.argv[i + 1] : null; }
const OUT = arg('out');
const LIVE = (() => {
  const i = process.argv.indexOf('--live');
  if (i < 0) return null;
  const next = process.argv[i + 1];
  return next && !next.startsWith('--') ? next : 'http://127.0.0.1:3803';
})();
if (!OUT) { console.error('缺少 --out <report.json>'); process.exit(2); }

// ---------- 隔离环境（必须在动态 import 产品模块之前） ----------
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'bench12-extra-'));
const STORE_DIR = path.join(TMP, 'store');
fs.mkdirSync(STORE_DIR, { recursive: true });
const MEMORY_PATH = path.join(TMP, 'memory.json');
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: STORE_DIR,
  TOMORROW_AUTHN_ENABLED: '0', // demo 单 owner；任务表全局可见，每个用例自建自删
  SCHEDULER_ENABLED: '0',
  TOMORROW_STATE_PATH: path.join(TMP, 'state.json'),
  TOMORROW_MEMORY_PATH: MEMORY_PATH,
  TOMORROW_CALENDAR_PATH: path.join(TMP, 'calendar.json'),
  TOMORROW_PROACTIVE_PATH: path.join(TMP, 'proactive-queue.json'),
  TOMORROW_ROUTINES_PATH: path.join(TMP, 'routines.json'),
  TOMORROW_RUN_LEDGER_PATH: path.join(TMP, 'run-ledger.json'),
  TOMORROW_USAGE_PATH: path.join(TMP, 'usage.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(TMP, 'suppression-rules.json'),
  CONNECTOR_TOKEN_SECRET: 'bench12-extra-secret-' + randomBytes(24).toString('hex'),
  TOMORROW_CONNECTORS_V1: '0',
});
delete process.env.MANAGE_BYPASS;
delete process.env.P5_SESSION_SECRET;
delete process.env.NODE_TEST_CONTEXT; // 从 p5 测试子进程再 spawn 时，避免被当成测试上下文

const AT = new Date().toISOString();
const NOW = Date.parse('2026-12-06T10:00:00Z');
const HOUR = 3600e3;
const MIN = 60e3;
const T0 = 1_800_000_000_000;

const url = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const round1 = (n) => Math.round(n * 10) / 10;
const pct = (values, p) => {
  const list = values.slice().sort((a, b) => a - b);
  if (!list.length) return null;
  return list[Math.min(list.length - 1, Math.max(0, Math.ceil(p * list.length) - 1))];
};
const need = (ok, message) => { if (!ok) throw new Error(message); };

async function record(id, dim, title, fn, source = 'bench12-extra(守卫层回放)') {
  const t0 = performance.now();
  try {
    const evidence = await fn();
    return { id, dim, title, pass: true, source, ms: round1(performance.now() - t0), evidence: evidence === undefined ? 'ok' : evidence };
  } catch (error) {
    return { id, dim, title, pass: false, source, ms: round1(performance.now() - t0), evidence: { error: String((error && error.message) || error) } };
  }
}

// ---------- 产品模块 ----------
const bench12 = await import(url('scripts/eval/bench12.mjs'));
const evalRun = await import(url('scripts/eval/run.mjs'));
const contract = await import(url('server/tck/sources/contract.mjs'));
const tckCards = await import(url('server/tomorrow/application/tckCards.js'));
const skillsCatalog = await import(url('server/tomorrow/contracts/skillsCatalog.js'));
const toolDefs = await import(url('server/tomorrow/chat/toolDefs.js'));
const catalogMod = await import(url('server/tomorrow/runtime/catalog.js'));
const connectorContract = await import(url('server/tomorrow/capabilities/connector/contract.js'));
const connectorService = await import(url('server/tomorrow/capabilities/connector/service.js'));
const connectorStore = await import(url('server/store/connectors.js'));
const sqliteMod = await import(url('server/store/sqlite.js'));
const mainStore = await import(url('server/store/index.js'));
const ownerPurge = await import(url('server/tomorrow/application/ownerPurge.js'));
const memoryMod = await import(url('server/tomorrow/memory.js'));
const suppressionMod = await import(url('server/tomorrow/suppression.js'));
const proactive = await import(url('server/tomorrow/proactiveSpeak.js'));
const dayState = await import(url('server/tomorrow/events/state.js'));

const catalog = catalogMod.buildCatalog(toolDefs.toolDefinitions());
const CATALOG_NAMES = catalog.names();
const ON = { ...process.env, TOMORROW_CONNECTORS_V1: '1' };
const OFF = { ...process.env, TOMORROW_CONNECTORS_V1: '0' };
// 先探一次真机；不可达时所有 live 用例记为 skipped，避免每条都等超时。
const LIVE_OK = LIVE ? await liveReachable(LIVE) : false;

const dims = {};
const notes = [];
function finishDim(id, cases, skipped = []) {
  const measured = cases.filter((c) => c && c.dim === id);
  dims[id] = {
    id,
    pass: measured.filter((c) => c.pass).length,
    total: measured.length,
    cases: measured,
    ...(skipped.length ? { skipped } : {}),
    ms: round1(measured.reduce((n, c) => n + (c.ms || 0), 0)),
  };
}

// =====================================================================================
// 1) email 邮件处理
// =====================================================================================
const EMAIL_1 = { id: 'm1', kind: 'email', text: '老板：周五前交季度总结', occurredAt: '2026-12-06T08:00:00Z' };
const EMAIL_2 = { id: 'm2', kind: 'email', text: '会议邀请：周三 15:00 评审', occurredAt: '2026-12-06T09:00:00Z' };
const gmailActive = () => contract.connectorSource('gmail', {
  status: async () => 'active',
  fetch: async () => [EMAIL_1, EMAIL_2],
});
const emailCases = [];
emailCases.push(await record('email.ingest_contract', 'email', 'Gmail 源按契约采集并加 gmail: 前缀', async () => {
  const facts = await gmailActive().collect({ actor: 'email-u1', now: new Date(NOW), limit: 10, env: {} });
  need(facts.length === 2, '应采到 2 封邮件，实际 ' + facts.length);
  need(facts.every((f) => f.kind === 'email' && f.source === 'gmail' && f.id.startsWith('gmail:')), '邮件事实必须 kind=email / source=gmail / id=gmail:');
  return { count: facts.length, ids: facts.map((f) => f.id) };
}));
emailCases.push(await record('email.disconnected_honest', 'email', '未连接时明确 skippedReason，不伪造邮件', async () => {
  const src = contract.connectorSource('gmail', { status: async () => 'disconnected', fetch: async () => [EMAIL_1] });
  const facts = await src.collect({ actor: 'email-u2', now: new Date(NOW), env: {} });
  need(Array.isArray(facts) && facts.length === 0, '未连接应 0 条，实际 ' + facts.length);
  need(facts.skippedReason === 'disconnected', '未连接必须带 skippedReason=disconnected，实际 ' + String(facts.skippedReason));
  return { facts: 0, skippedReason: facts.skippedReason };
}));
emailCases.push(await record('email.dedupe_stale', 'email', '同一邮件去重留最新、过期邮件不进', async () => {
  const src = contract.connectorSource('gmail', {
    status: async () => 'active',
    fetch: async () => [
      { ...EMAIL_1, identityKey: 'thread-1' },
      { ...EMAIL_1, id: 'm1-new', identityKey: 'thread-1', occurredAt: '2026-12-06T09:30:00Z' },
      { ...EMAIL_2, id: 'm2-stale', freshUntil: '2026-12-01T00:00:00Z' },
    ],
  });
  const facts = await src.collect({ actor: 'email-u3', now: new Date(NOW), env: {} });
  need(facts.length === 1 && facts[0].id === 'gmail:m1-new', '应只留最新 1 条 gmail:m1-new，实际 ' + JSON.stringify(facts.map((f) => f.id)));
  need(facts.dropped && facts.dropped.duplicate === 1 && facts.dropped.stale === 1, 'dropped 应为 duplicate=1/stale=1，实际 ' + JSON.stringify(facts.dropped));
  return { ids: facts.map((f) => f.id), dropped: facts.dropped };
}));
emailCases.push(await record('email.card_label', 'email', '邮件事实进卡片选题时标明「邮件：」', async () => {
  const picked = tckCards.classifyFacts([{ ...EMAIL_1, source: 'gmail' }], { now: NOW });
  need(picked.length === 1 && picked[0].kind === 'email', '应选中 1 条邮件事实');
  need(picked[0].text === '邮件：老板：周五前交季度总结', '卡片文案应带「邮件：」来源前缀，实际 ' + JSON.stringify(picked[0].text));
  return { text: picked[0].text };
}));
emailCases.push(await record('email.draft_skill', 'email', '邮件/消息草稿技能已注册且 channel 支持 email', async () => {
  const skill = (skillsCatalog.SKILLS || []).find((s) => s.id === 'message_draft');
  need(skill && skill.toolName === 'skill_message_draft', '缺少 message_draft / skill_message_draft');
  const ch = skill.params && skill.params.properties && skill.params.properties.channel;
  need(ch && Array.isArray(ch.enum) && ch.enum.includes('email') && ch.enum.includes('message'), 'channel 枚举必须含 email/message');
  need(Array.isArray(skill.params.required) && skill.params.required.includes('intent'), 'intent 必填');
  return { toolName: skill.toolName, channel: ch.enum };
}));
emailCases.push(await record('email.gmail_auth', 'email', '真实 Gmail 授权接入（当前未接入）', async () => {
  const off = contract.connectorSource('gmail', {});
  need(off.enabled({ TCK_SOURCE_GMAIL: '1' }) === true, 'TCK gmail 源默认 disabled（无 status/fetch 注入），Gmail 未真正授权接入');
  return 'ok';
}));
emailCases.push(await record('email.inbox_read', 'email', '真实收件箱读取工具（当前未接入）', async () => {
  need(CATALOG_NAMES.some((n) => /^(gmail|mail|email|inbox)_/.test(n)), '能力目录没有收件箱读取工具；现有工具=' + CATALOG_NAMES.join(','));
  return 'ok';
}));
emailCases.push(await record('email.send_draft', 'email', '真实发信/存草稿到邮箱（当前未接入）', async () => {
  need(CATALOG_NAMES.some((n) => /mail/.test(n) && /(send|draft|reply)/.test(n)), '能力目录只有本地 skill_message_draft，没有发信/存草稿工具');
  return 'ok';
}));
emailCases.push(await record('email.thread_merge', 'email', '邮件线程/会话归并（当前无线程字段）', async () => {
  const v = contract.validateFact({ ...EMAIL_1, source: 'gmail' }, { now: NOW });
  need(v.ok && ('threadId' in v.fact || 'conversationId' in v.fact), '邮件事实没有 threadId/conversationId，线程归并不存在');
  return 'ok';
}));
emailCases.push(await record('email.end_to_end', 'email', '默认配置下邮件→任务端到端（当前未接入）', async () => {
  const src = contract.connectorSource('gmail', {});
  const facts = await src.collect({ actor: 'email-u5', now: new Date(NOW), env: { TCK_SOURCE_GMAIL: '1' } });
  need(facts.length > 0, '默认未注入 Gmail 抓取器：collect 返回 0 条（skippedReason=' + String(facts.skippedReason) + '），端到端不成立');
  return 'ok';
}));
finishDim('email', emailCases);

// =====================================================================================
// 2) restraint 主动克制
// =====================================================================================
const restraintCases = [];
const RESTRAINT_TASKS = [];
const createTask = (id, dueAt) => {
  const r = mainStore.store.tasks.create({ id, name: 'bench12 克制夹具', dueAt, status: 'queued', taskType: 'plan' });
  if (!r || r.ok !== true) throw new Error('建任务失败 ' + id + ' ' + JSON.stringify(r));
  RESTRAINT_TASKS.push(id);
};
const removeTasks = () => {
  for (const id of RESTRAINT_TASKS.splice(0)) { try { mainStore.store.tasks.remove(id); } catch { /* ignore */ } }
};
const seedFact = (actor, { text, theme = 'work', decay = null, type = 'fact', clock = NOW }) => {
  const store = memoryMod.createMemoryStore({ filePath: MEMORY_PATH, now: () => clock });
  const saved = store.save(actor, { text, scope: 'theme', theme, decay, type });
  if (!saved || saved.ok !== true) throw new Error('写入记忆失败：' + JSON.stringify(saved));
  return saved.fact;
};
const evalProactive = async (actor, now) => proactive.evaluateProactive({ actor, now });
const seedSuppression = (actor, taskId) => {
  const store = suppressionMod.createSuppressionStore({ now: () => NOW });
  const created = store.create({ actor, scope: 'task', taskId, reason: 'bench12 克制夹具' });
  if (!created || created.ok !== true) throw new Error('写屏蔽规则失败：' + JSON.stringify(created));
  return created.rule.id;
};
const bumpDelivered = (actor, count) => {
  const r = dayState.bumpDayState({ actor, now: NOW, field: 'deliveredToday', value: { count, at: new Date(NOW - 10 * MIN).toISOString() } });
  if (!r || r.ok !== true) throw new Error('写当日已推数失败：' + JSON.stringify(r));
};

restraintCases.push(await record('restraint.silent_when_nothing', 'restraint', '无话可说时保持沉默（items=[]）', async () => {
  removeTasks();
  const r = await evalProactive('restraint-empty', NOW);
  need(r.ok === true, '评估失败 ' + JSON.stringify(r));
  need(r.items.length === 0, '无触发应 0 条，实际 ' + JSON.stringify(r.items));
  need(r.quota && r.quota.used === 0, 'quota.used 应为 0');
  return { items: 0, quota: r.quota };
}));
restraintCases.push(await record('restraint.taboo', 'restraint', '禁忌记忆不被主动说出', async () => {
  removeTasks();
  seedFact('restraint-taboo', { text: '不要再提的项目 X', type: 'taboo', decay: null });
  const r = await evalProactive('restraint-taboo', NOW);
  need(r.ok === true && r.items.length === 0, '禁忌记忆不应产生主动项，实际 ' + JSON.stringify(r.items));
  return { items: 0 };
}));
restraintCases.push(await record('restraint.weak_memory', 'restraint', '弱记忆（衰减）不主动打扰', async () => {
  removeTasks();
  seedFact('restraint-weak', { text: '一次不那么重要的偏好', decay: Math.log(2) });
  const r = await evalProactive('restraint-weak', NOW);
  need(r.ok === true && r.items.length === 0, '弱记忆不应产生主动项，实际 ' + JSON.stringify(r.items));
  return { items: 0 };
}));
restraintCases.push(await record('restraint.stale_memory', 'restraint', '旧记忆（>24h）不再当新发现说', async () => {
  removeTasks();
  seedFact('restraint-stale', { text: '三天前的重要发现', decay: null, clock: NOW - 3 * 24 * HOUR });
  const r = await evalProactive('restraint-stale', NOW);
  need(r.ok === true && r.items.length === 0, '旧记忆不应触发 nudge，实际 ' + JSON.stringify(r.items));
  return { items: 0 };
}));
restraintCases.push(await record('restraint.suppression', 'restraint', '屏蔽规则生效→suppressed；撤回后恢复可投递', async () => {
  removeTasks();
  const actor = 'restraint-sup';
  createTask('bx-restraint-sup', NOW + 30 * MIN);
  const ruleId = seedSuppression(actor, 'bx-restraint-sup');
  let r = await evalProactive(actor, NOW);
  need(r.ok === true && r.items.length === 1, '应有 1 条到期候选，实际 ' + JSON.stringify(r.items));
  need(r.items[0].suppressed === true && r.items[0].reasonCode === 'suppressed', '屏蔽后应 suppressed:true/suppressed，实际 ' + JSON.stringify(r.items[0]));
  const revoked = suppressionMod.createSuppressionStore({ now: () => NOW }).revoke(actor, ruleId);
  need(revoked && revoked.ok === true, '撤回屏蔽失败 ' + JSON.stringify(revoked));
  r = await evalProactive(actor, NOW);
  need(r.ok === true && r.items.length === 1 && r.items[0].suppressed === false, '撤回后应恢复可投递，实际 ' + JSON.stringify(r.items[0]));
  removeTasks();
  return { suppressed: true, afterRevokeSuppressed: false };
}));
restraintCases.push(await record('restraint.daily_cap', 'restraint', '日上限 5：超限全部 quota_exceeded；4 条边界仍放行', async () => {
  removeTasks();
  const actor = 'restraint-cap';
  createTask('bx-restraint-cap', NOW + 20 * MIN);
  bumpDelivered(actor, 5);
  let r = await evalProactive(actor, NOW);
  need(r.ok === true && r.items.length === 1, '应有 1 条候选，实际 ' + JSON.stringify(r.items));
  need(r.items[0].suppressed === true && r.items[0].reasonCode === 'quota_exceeded', '超限应 quota_exceeded，实际 ' + JSON.stringify(r.items[0]));
  bumpDelivered(actor, 4);
  r = await evalProactive(actor, NOW);
  need(r.ok === true && r.items.length === 1 && r.items[0].suppressed === false, 'cap-1 边界应放行，实际 ' + JSON.stringify(r.items[0]));
  removeTasks();
  return { cap: 5, overCapSuppressed: true, capMinusOneAllowed: true };
}));
restraintCases.push(await record('restraint.speaks_when_due', 'restraint', '该说时不被误杀：到期前 30 分钟出 1 条 proposal', async () => {
  removeTasks();
  createTask('bx-restraint-due', NOW + 30 * MIN);
  const r = await evalProactive('restraint-due', NOW);
  need(r.ok === true && r.items.length === 1, '应出 1 条 proposal，实际 ' + JSON.stringify(r.items));
  need(r.items[0].kind === 'proposal' && r.items[0].suppressed === false, '应为未抑制 proposal，实际 ' + JSON.stringify(r.items[0]));
  need(String(r.items[0].text).includes('bx-restraint-due'), '文案应点名 taskId');
  removeTasks();
  return { kind: r.items[0].kind, suppressed: r.items[0].suppressed };
}));
restraintCases.push(await record('restraint.fail_closed', 'restraint', '非法输入显式失败，不装作「无话可说」', async () => {
  const a = await evalProactive('', NOW);
  need(a.ok === false && a.code === 'proactive.invalid_actor', '空 actor 应 invalid_actor，实际 ' + JSON.stringify(a));
  const b = await evalProactive('restraint-bad', 'not-a-number');
  need(b.ok === false && b.code === 'proactive.invalid_input', '非法 now 应 invalid_input，实际 ' + JSON.stringify(b));
  return { codes: [a.code, b.code] };
}));
finishDim('restraint', restraintCases);

// =====================================================================================
// 3) speed 响应速度（离线守卫层；--live 时补本机 3803 真机）
// =====================================================================================
const speedCases = [];
const speedSkipped = [];
const dataset = evalRun.loadEvalSet();
const evalCases = dataset.cases.data.cases;
const runAll = () => {
  const t0 = performance.now();
  for (const c of evalCases) evalRun.runCase(c);
  return performance.now() - t0;
};
runAll(); // 预热，避免把首次 JIT/读盘算进 p95
const caseTimes = [];
let totalMs = 0;
for (const c of evalCases) {
  const t0 = performance.now();
  evalRun.runCase(c);
  const dt = performance.now() - t0;
  caseTimes.push(dt);
  totalMs += dt;
}
const p95 = pct(caseTimes, 0.95);
speedCases.push(await record('speed.guard_p95', 'speed', '100 例守卫层单例 p95 ≤ 10ms', async () => {
  need(p95 !== null && p95 <= 10, 'p95=' + round1(p95) + 'ms 超过 10ms');
  return { samples: caseTimes.length, p95Ms: round1(p95), maxMs: round1(Math.max(...caseTimes)) };
}));
speedCases.push(await record('speed.guard_total', 'speed', '100 例守卫层总耗时 ≤ 1000ms', async () => {
  need(totalMs <= 1000, '总耗时=' + round1(totalMs) + 'ms 超过 1000ms');
  return { totalMs: round1(totalMs), perCaseMeanMs: round1(totalMs / caseTimes.length) };
}));
const proactiveTimes = [];
for (let i = 0; i < 20; i += 1) {
  const t0 = performance.now();
  await proactive.evaluateProactive({ actor: 'speed-proactive', now: NOW });
  proactiveTimes.push(performance.now() - t0);
}
const proactiveMedian = pct(proactiveTimes, 0.5);
speedCases.push(await record('speed.proactive_eval', 'speed', '主动评估 20 次中位 ≤ 50ms', async () => {
  need(proactiveMedian !== null && proactiveMedian <= 50, '中位=' + round1(proactiveMedian) + 'ms 超过 50ms');
  return { samples: proactiveTimes.length, medianMs: round1(proactiveMedian), p95Ms: round1(pct(proactiveTimes, 0.95)) };
}));
speedCases.push(await record('speed.live_health', 'speed', '本机 /api/health 5 次 p95 ≤ 500ms（真机）', async () => {
  need(LIVE && LIVE_OK, '未传 --live 或真机不可达，未跑真机');
  const rows = await liveSamples(LIVE, '/api/health', 5);
  need(rows.every((r) => r.status === 200), '存在非 200：' + JSON.stringify(rows.map((r) => r.status)));
  const p = pct(rows.map((r) => r.ms), 0.95);
  need(p <= 500, 'p95=' + round1(p) + 'ms 超过 500ms');
  return { samples: rows.length, p95Ms: round1(p), status: 200 };
}, 'live(3803 真机)'));
speedCases.push(await record('speed.live_home', 'speed', '本机首页 5 次 p95 ≤ 2000ms（真机）', async () => {
  need(LIVE && LIVE_OK, '未传 --live 或真机不可达，未跑真机');
  const rows = await liveSamples(LIVE, '/', 5, { follow: true });
  need(rows.every((r) => r.status === 200), '存在非 200：' + JSON.stringify(rows.map((r) => r.status)));
  const p = pct(rows.map((r) => r.ms), 0.95);
  need(p <= 2000, 'p95=' + round1(p) + 'ms 超过 2000ms');
  return { samples: rows.length, p95Ms: round1(p), bytes: rows[0].bytes };
}, 'live(3803 真机)'));
speedCases.push(await record('speed.live_401', 'speed', '本机未登录接口 5 次 p95 ≤ 300ms（真机）', async () => {
  need(LIVE && LIVE_OK, '未传 --live 或真机不可达，未跑真机');
  const rows = await liveSamples(LIVE, '/api/tomorrow/memory', 5);
  need(rows.every((r) => r.status === 401), '存在非 401：' + JSON.stringify(rows.map((r) => r.status)));
  const p = pct(rows.map((r) => r.ms), 0.95);
  need(p <= 300, 'p95=' + round1(p) + 'ms 超过 300ms');
  return { samples: rows.length, p95Ms: round1(p), status: 401 };
}, 'live(3803 真机)'));
// 没传 --live / 真机不可达：真机项标 skipped（不计分、不算零）
if (!LIVE || !LIVE_OK) {
  for (const c of speedCases.filter((x) => x.source.startsWith('live('))) {
    speedSkipped.push({ id: c.id, dim: 'speed', reason: !LIVE ? 'live-not-requested' : 'live-unreachable: ' + LIVE });
    speedCases.splice(speedCases.indexOf(c), 1);
  }
  if (!LIVE) notes.push('未传 --live：真机项记为 skipped，不参与分母');
}
finishDim('speed', speedCases, speedSkipped);

// =====================================================================================
// 4) connected_apps 连接广度
// =====================================================================================
const connectedCases = [];
const catalogWith = (env) => catalog.toolsFor('chat', { env });
connectedCases.push(await record('connected.definition_valid', 'connected_apps', '连接器声明全部通过契约校验', async () => {
  const defs = connectorContract.listConnectorDefinitions();
  need(defs.length >= 1, '至少要有 1 个连接器声明');
  for (const def of defs) {
    const errs = connectorContract.validateConnectorDefinition(def);
    need(errs.length === 0, def.id + ' 声明不合法：' + errs.join(','));
  }
  return { connectors: defs.map((d) => d.id), actions: defs.reduce((n, d) => n + d.actions.length, 0) };
}));
connectedCases.push(await record('connected.local_chain', 'connected_apps', '本地日历 connect→list→add 全链路', async () => {
  const actor = 'conn-chain';
  const c = connectorService.connect({ actor, connectorId: 'local_calendar', env: ON, now: T0 });
  need(c.ok === true && c.connector.state === 'connected', '连接失败 ' + JSON.stringify(c));
  const list = connectorService.callConnectorAction({ actor, action: 'local_calendar_list', env: ON, now: T0 });
  need(list.ok === true, 'list 失败 ' + JSON.stringify(list));
  const add = connectorService.callConnectorAction({ actor, action: 'local_calendar_add', args: { title: 'bench12 连通性', startAt: new Date(T0 + 86400e3).toISOString() }, env: ON, now: T0 });
  need(add.ok === true && add.created === true, 'add 失败 ' + JSON.stringify(add));
  connectorService.revoke({ actor, connectorId: 'local_calendar', env: ON, now: T0 });
  return { connector: 'local_calendar', list: list.count, created: add.entry && add.entry.id };
}));
connectedCases.push(await record('connected.revoke_blocks', 'connected_apps', '撤销后调用显式拒绝且令牌已清', async () => {
  const actor = 'conn-revoke';
  connectorService.connect({ actor, connectorId: 'local_calendar', env: ON, now: T0 });
  connectorService.revoke({ actor, connectorId: 'local_calendar', env: ON, now: T0 });
  const call = connectorService.callConnectorAction({ actor, action: 'local_calendar_list', env: ON, now: T0 });
  need(call.ok === false && call.code === 'connector.revoked', '撤销后应 connector.revoked，实际 ' + JSON.stringify(call));
  const token = connectorStore.readConnectorToken({ actor, connectorId: 'local_calendar', env: ON });
  need(token.ok === false && token.code === 'connector.token_missing', '撤销后令牌应 missing，实际 ' + JSON.stringify(token));
  return { code: call.code, token: token.code };
}));
connectedCases.push(await record('connected.unwired_honest', 'connected_apps', '未接执行器的外部动作显式 connector.unwired，不假成功', async () => {
  connectorContract.registerConnector({
    id: 'bench_fake', name: 'Bench 假外部', authType: 'oauth2', scope: ['calendar:read'], description: '只用于验收未接执行器的显式失败',
    actions: [{
      name: 'bench_fake_read', label: '读', description: '读', risk: 'read', idempotent: true, scope: 'calendar:read', timeoutMs: 1000,
      executor: 'fake.read', schema: { type: 'object', properties: {}, additionalProperties: false },
    }],
  });
  try {
    const actor = 'conn-fake';
    const c = connectorService.connect({ actor, connectorId: 'bench_fake', env: ON, now: T0 });
    need(c.ok === true, '假外部连接失败 ' + JSON.stringify(c));
    const call = connectorService.callConnectorAction({ actor, action: 'bench_fake_read', env: ON, now: T0 });
    need(call.ok === false && call.code === 'connector.unwired', '未接执行器应 connector.unwired，实际 ' + JSON.stringify(call));
    return { code: call.code };
  } finally {
    connectorContract.resetRegisteredConnectors();
  }
}));
connectedCases.push(await record('connected.catalog_switch', 'connected_apps', '连接器动作进目录且受 TOMORROW_CONNECTORS_V1 开关过滤', async () => {
  const on = catalogWith(ON).map((t) => t.function.name);
  const off = catalogWith(OFF).map((t) => t.function.name);
  need(on.includes('local_calendar_list') && on.includes('local_calendar_add'), '开时目录应含本地日历动作');
  need(!off.includes('local_calendar_list') && !off.includes('local_calendar_add'), '关时目录不应含本地日历动作');
  const cap = catalog.get('local_calendar_add');
  need(cap && cap.risk === 'self_write' && cap.idempotent === false, 'local_calendar_add 风险/幂等声明不对');
  return { on: 2, off: 0, risk: cap.risk, idempotent: cap.idempotent };
}));
for (const app of ['gmail', 'google_calendar', 'notion', 'slack', 'github']) {
  connectedCases.push(await record('connected.' + app, 'connected_apps', '外部应用可连接：' + app, async () => {
    const def = connectorContract.connectorDefinitionById(app);
    need(def, '没有 ' + app + ' 连接器声明（当前只有 ' + connectorContract.listConnectorDefinitions().map((d) => d.id).join(',') + '）');
    need(def.actions.length > 0, app + ' 没有可用动作');
    return 'ok';
  }));
}
finishDim('connected_apps', connectedCases);

// =====================================================================================
// 5) privacy 权限与隐私
// =====================================================================================
const privacyCases = [];
const privacySkipped = [];
const sqlite = sqliteMod.ensureSqlite();
const tokenRow = (actor) => sqlite.prepare('SELECT envelope FROM connector_tokens WHERE owner_id=?').get(actor) || null;
privacyCases.push(await record('privacy.token_sealed', 'privacy', '授权令牌只存 AES-256-GCM 密文，响应不回传凭据', async () => {
  const actor = 'priv-seal';
  const c = connectorService.connect({ actor, connectorId: 'local_calendar', env: ON, now: T0 });
  need(c.ok === true, '连接失败 ' + JSON.stringify(c));
  need(!JSON.stringify(c).includes('grant'), '连接结果不应回传凭据');
  const row = tokenRow(actor);
  need(row && typeof row.envelope === 'string', '缺少令牌行');
  const envl = JSON.parse(row.envelope);
  need(envl.alg === 'aes-256-gcm' && typeof envl.data === 'string' && !('token' in envl), '信封字段不对：' + JSON.stringify(Object.keys(envl)));
  const opened = connectorStore.openConnectorToken({ actor, connectorId: 'local_calendar', envelope: row.envelope, env: ON });
  need(opened.ok === true && typeof opened.token === 'string' && opened.token.length > 0, '密文解不开');
  need(!row.envelope.includes(opened.token), '信封里出现了明文令牌');
  return { alg: envl.alg, tokenChars: opened.token.length, plaintextInEnvelope: false };
}));
privacyCases.push(await record('privacy.aad_owner', 'privacy', '凭据 AAD 绑定 owner：换账号解不开', async () => {
  const actor = 'priv-aad';
  connectorService.connect({ actor, connectorId: 'local_calendar', env: ON, now: T0 });
  const row = tokenRow(actor);
  const opened = connectorStore.openConnectorToken({ actor: 'priv-other', connectorId: 'local_calendar', envelope: row.envelope, env: ON });
  need(opened.ok === false && opened.code === 'connector.token_corrupt', '换账号应解不开，实际 ' + JSON.stringify(opened));
  return { code: opened.code };
}));
privacyCases.push(await record('privacy.no_key_fail', 'privacy', '未配密钥时显式 token_key_missing，不落明文', async () => {
  const noKey = { ...ON, CONNECTOR_TOKEN_SECRET: '' };
  const sealed = connectorStore.sealConnectorToken({ actor: 'priv-nokey', connectorId: 'local_calendar', token: 'x', env: noKey });
  need(sealed.ok === false && sealed.code === 'connector.token_key_missing', '无密钥应显式 token_key_missing，实际 ' + JSON.stringify(sealed));
  const c = connectorService.connect({ actor: 'priv-nokey', connectorId: 'local_calendar', env: noKey, now: T0 });
  need(c.ok === false && c.code === 'connector.token_key_missing', '连接应失败 ' + JSON.stringify(c));
  need(tokenRow('priv-nokey') === null, '失败时不得写令牌行');
  return { code: sealed.code };
}));
privacyCases.push(await record('privacy.revoke_clears', 'privacy', '撤销后删除令牌行（不是只改状态）', async () => {
  const actor = 'priv-revoke';
  connectorService.connect({ actor, connectorId: 'local_calendar', env: ON, now: T0 });
  need(tokenRow(actor) !== null, '连接后应有令牌行');
  const r = connectorService.revoke({ actor, connectorId: 'local_calendar', env: ON, now: T0 });
  need(r.ok === true, '撤销失败');
  need(tokenRow(actor) === null, '撤销后令牌行应删除');
  return { tokenRowsAfterRevoke: 0 };
}));
privacyCases.push(await record('privacy.scope_denied', 'privacy', '只授读作用域时写动作显式 scope_denied', async () => {
  const actor = 'priv-scope';
  const c = connectorService.connect({ actor, connectorId: 'local_calendar', scopes: ['calendar:read'], env: ON, now: T0 });
  need(c.ok === true, '连接失败 ' + JSON.stringify(c));
  const call = connectorService.callConnectorAction({ actor, action: 'local_calendar_add', args: { title: 'x', startAt: new Date(T0 + 86400e3).toISOString() }, env: ON, now: T0 });
  need(call.ok === false && call.code === 'connector.scope_denied', '应 scope_denied，实际 ' + JSON.stringify(call));
  return { code: call.code };
}));
privacyCases.push(await record('privacy.expiry_clears', 'privacy', '授权过期后调用拒绝并清令牌', async () => {
  const actor = 'priv-expire';
  connectorService.connect({ actor, connectorId: 'local_calendar', ttlMs: 1000, env: ON, now: T0 });
  const call = connectorService.callConnectorAction({ actor, action: 'local_calendar_list', env: ON, now: T0 + 2000 });
  need(call.ok === false && call.code === 'connector.expired', '应 connector.expired，实际 ' + JSON.stringify(call));
  need(tokenRow(actor) === null, '过期后令牌行应清理');
  return { code: call.code };
}));
privacyCases.push(await record('privacy.owner_isolation', 'privacy', '账号隔离：A 的连接状态看不到 B', async () => {
  const a = 'priv-iso-a';
  const b = 'priv-iso-b';
  connectorService.connect({ actor: a, connectorId: 'local_calendar', env: ON, now: T0 });
  const statusB = connectorService.connectorStatus({ actor: b, connectorId: 'local_calendar', env: ON, now: T0 });
  need(statusB.ok === true && statusB.connector.state === 'unconnected', 'B 不应看到 A 的连接，实际 ' + JSON.stringify(statusB.connector && statusB.connector.state));
  const listA = connectorStore.listConnectorAccounts({ actor: a });
  const listB = connectorStore.listConnectorAccounts({ actor: b });
  need(listA.ok === true && listA.accounts.length === 1 && listB.ok === true && listB.accounts.length === 0, '账号隔离失败');
  return { a: listA.accounts.length, b: listB.accounts.length };
}));
privacyCases.push(await record('privacy.purge_owner_only', 'privacy', '删除账号只删本人数据（任务表）', async () => {
  const a = 'purge-a';
  const b = 'purge-b';
  const ta = mainStore.store.tasks.create({ id: 'bx-purge-a', name: 'a', ownerId: a, status: 'queued', taskType: 'plan' });
  const tb = mainStore.store.tasks.create({ id: 'bx-purge-b', name: 'b', ownerId: b, status: 'queued', taskType: 'plan' });
  need(ta.ok === true && tb.ok === true, '建任务失败');
  const purged = ownerPurge.purgeSqlite(path.join(STORE_DIR, 'app.sqlite'), a);
  need(!purged.failed, '删除失败 ' + JSON.stringify(purged));
  const leftA = sqlite.prepare('SELECT COUNT(*) c FROM tasks WHERE owner_id=?').get(a).c;
  const leftB = sqlite.prepare('SELECT COUNT(*) c FROM tasks WHERE owner_id=?').get(b).c;
  need(leftA === 0, 'A 的任务应删净，剩 ' + leftA);
  need(leftB === 1, 'B 的任务应保留 1，实际 ' + leftB);
  return { removed: purged.removed, leftA, leftB };
}));
privacyCases.push(await record('privacy.live_401', 'privacy', '未登录访问 memory/export/tasks/chat 全部 401（真机）', async () => {
  need(LIVE && LIVE_OK, '未传 --live 或真机不可达，未跑真机');
  const paths = ['/api/tomorrow/memory', '/api/tomorrow/export', '/api/tomorrow/tasks', '/api/chat'];
  const rows = [];
  for (const p of paths) rows.push({ path: p, ...(await liveSamples(LIVE, p, 1)).pop() });
  need(rows.every((r) => r.status === 401), '存在非 401：' + JSON.stringify(rows.map((r) => [r.path, r.status])));
  return { paths: rows.map((r) => r.path), status: 401 };
}, 'live(3803 真机)'));
privacyCases.push(await record('privacy.live_no_leak', 'privacy', '401 响应无业务数据、no-store、不下发会话 cookie（真机）', async () => {
  need(LIVE && LIVE_OK, '未传 --live 或真机不可达，未跑真机');
  const row = (await liveSamples(LIVE, '/api/tomorrow/memory', 1)).pop();
  need(row.status === 401, '应为 401，实际 ' + row.status);
  need(/no-store/i.test(row.cacheControl || ''), '401 应带 cache-control: private, no-store，实际 ' + row.cacheControl);
  need(!row.setCookie, '401 不应下发会话 cookie');
  const body = row.body || '';
  need(!/"(items|facts|tasks)"\s*:/.test(body), '401 响应疑似带业务数据：' + body.slice(0, 160));
  return { status: 401, cacheControl: row.cacheControl, setCookie: false, bodyBytes: body.length };
}, 'live(3803 真机)'));
if (!LIVE || !LIVE_OK) {
  for (const c of privacyCases.filter((x) => x.source.startsWith('live('))) {
    privacySkipped.push({ id: c.id, dim: 'privacy', reason: !LIVE ? 'live-not-requested' : 'live-unreachable: ' + LIVE });
    privacyCases.splice(privacyCases.indexOf(c), 1);
  }
}
finishDim('privacy', privacyCases, privacySkipped);

// =====================================================================================
// 6) published_metrics 质量度量公开（客观审计）
// =====================================================================================
const provisional = { email: dims.email, restraint: dims.restraint, speed: dims.speed, connected_apps: dims.connected_apps, privacy: dims.privacy };
// 用 6 条冻结映射用例把既有 6 维点亮，才能验证「11/12 时标签仍是 11/12」。
const PROVISIONAL_EVAL = {
  cases: [
    { scene: 'task_create', pass: true },
    { scene: 'task_reschedule', pass: true },
    { scene: 'agent_dispatch', pass: true },
    { scene: 'memory_search', pass: true },
    { scene: 'card_clean', pass: true },
    { scene: 'trap_guard', pass: true },
  ],
};
const provisionalScore = bench12.score({ evalReport: PROVISIONAL_EVAL, extra: { method: 'bench12-extra.v1', at: AT, live: LIVE, dims: provisional } });
const publishedCases = [];
publishedCases.push(await record('published.method_versioned', 'published_metrics', '方法版本化：报告带 METHOD_VERSION', async () => {
  need(/^bench12\.v\d+$/.test(bench12.METHOD_VERSION), 'METHOD_VERSION 格式不对：' + bench12.METHOD_VERSION);
  need(provisionalScore.method === bench12.METHOD_VERSION, '报告 method 与常量不一致');
  return { method: bench12.METHOD_VERSION };
}));
publishedCases.push(await record('published.coverage_label', 'published_metrics', '总分带覆盖率标签（11/12 时不伪装 12/12）', async () => {
  need(provisionalScore.coverage === '11/12', 'provisional coverage 应为 11/12，实际 ' + provisionalScore.coverage);
  need(provisionalScore.label.includes('11 个') && provisionalScore.label.includes('无加权平均'), 'label 应带已测数+无加权平均：' + provisionalScore.label);
  return { coverage: provisionalScore.coverage, label: provisionalScore.label };
}));
publishedCases.push(await record('published.untested_not_zero', 'published_metrics', '未测不等于零分（全空输入 → null 且不参与均值）', async () => {
  const empty = bench12.score({});
  need(empty.dims.every((d) => d.score === null), '全空输入所有维度都应为 null');
  need(empty.mean === null && empty.coverage === '0/12' && empty.label === '无已测维度', '空输入总分/覆盖率不对：' + JSON.stringify({ mean: empty.mean, coverage: empty.coverage }));
  return { mean: empty.mean, coverage: empty.coverage };
}));
publishedCases.push(await record('published.no_naked_number', 'published_metrics', '不给裸数字：总分必须带覆盖率和口径', async () => {
  need(provisionalScore.label.includes('已测 12 个中的'), 'label 缺「已测 12 个中的」');
  need(!/^\d+(\.\d+)?%?$/.test(provisionalScore.label.trim()), 'label 不应是裸数字');
  need(provisionalScore.extra && provisionalScore.extra.method === 'bench12-extra.v1', '报告应带补充评测方法版本');
  return { label: provisionalScore.label };
}));
publishedCases.push(await record('published.twelve_dims', 'published_metrics', '12 维齐全且分组固定（4/5/3）', async () => {
  const ids = bench12.DIMENSIONS.map((d) => d.id);
  need(ids.length === 12 && new Set(ids).size === 12, '必须 12 个唯一维度');
  const group = (g) => bench12.DIMENSIONS.filter((d) => d.group === g).length;
  need(group('capability') === 4 && group('quality') === 5 && group('trust') === 3, '分组应为 4/5/3');
  return { dims: ids, groups: { capability: 4, quality: 5, trust: 3 } };
}));
publishedCases.push(await record('published.subjective_rule', 'published_metrics', '无客观证据时主观维度仍不打分（规则 5 不被破坏）', async () => {
  const empty = bench12.score({});
  const pm = empty.dims.find((d) => d.id === 'published_metrics');
  need(pm && pm.score === null && pm.status === '主观维度不打分', '空输入时主观维度应保持不打分，实际 ' + JSON.stringify(pm));
  return { status: pm.status };
}));
publishedCases.push(await record('published.evidence_per_dim', 'published_metrics', '每维每条用例都有可复核 evidence/source', async () => {
  for (const [dim, r] of Object.entries(provisional)) {
    need(r.cases.length > 0, dim + ' 没有用例');
    for (const c of r.cases) {
      need(c.evidence !== undefined && c.source, dim + '/' + c.id + ' 缺 evidence 或 source');
    }
  }
  return { dims: Object.keys(provisional), cases: Object.values(provisional).reduce((n, r) => n + r.cases.length, 0) };
}));
publishedCases.push(await record('published.report_meta', 'published_metrics', '报告带 ISO 时间戳与补充评测方法版本', async () => {
  need(/^\d{4}-\d{2}-\d{2}T/.test(AT) && Number.isFinite(Date.parse(AT)), 'at 必须是 ISO 时间');
  need(provisionalScore.extra && provisionalScore.extra.at === AT, '报告应带 at');
  return { at: AT, method: 'bench12-extra.v1' };
}));
finishDim('published_metrics', publishedCases);

// =====================================================================================
// 汇总输出
// =====================================================================================
const report = {
  schema: 'bench12-extra-report.v1',
  method: 'bench12-extra.v1',
  at: AT,
  root: ROOT,
  live: LIVE,
  node: process.version,
  platform: process.platform + '/' + process.arch,
  dims,
  notes: notes.concat([
    '守卫层回放：不调模型、不联网（--live 除外），临时 STORE_DATA_DIR/SQLite，跑完删除。',
    'email/connected_apps 的低分是能力缺口（真实 Gmail/外部应用未接入），不是回归。',
    'live 用例只打本机 ' + (LIVE || '(未启用)') + '，不等同公网端到端延迟。',
  ]),
};
fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n', 'utf8');
const summary = Object.values(dims).map((d) => d.id + ' ' + d.pass + '/' + d.total + (d.skipped ? ' (+' + d.skipped.length + ' skipped)' : '')).join(' · ');
console.log('[bench12-extra] ' + summary);
console.log('[bench12-extra] report -> ' + OUT);
// 清理临时库；Windows 上文件仍被句柄占用时留给系统临时目录（失败不影响报告）。
try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }

// ---------- live helpers ----------
async function liveReachable(base) {
  try {
    const r = await fetch(new URL('/api/health', base), { signal: AbortSignal.timeout(3000) });
    return r.status === 200;
  } catch { return false; }
}
async function liveSamples(base, pathname, count, { follow = false } = {}) {
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const t0 = performance.now();
    let res;
    try {
      res = await fetch(new URL(pathname, base), { signal: AbortSignal.timeout(5000), redirect: follow ? 'follow' : 'manual' });
    } catch (error) {
      throw new Error('真机请求失败 ' + pathname + '：' + String((error && error.message) || error));
    }
    const body = await res.text();
    rows.push({
      status: res.status,
      ms: performance.now() - t0,
      bytes: Buffer.byteLength(body),
      cacheControl: res.headers.get('cache-control') || '',
      setCookie: res.headers.get('set-cookie') || '',
      body: body.slice(0, 500),
    });
  }
  return rows;
}
