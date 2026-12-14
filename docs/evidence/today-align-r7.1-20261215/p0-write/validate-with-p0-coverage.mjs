// R7.1 P0-1 写侧 → 新 D1 coverage 验证脚本（2026-12-15，证据用；不属 p5 套件）。
// 用法：先确保 p0-coverage 分支 dsh/ta-p0-r71 @ 6924e578 已在 P0_COVERAGE_ROOT（默认 D:/r3tmp/wt-ta-p0），
// 然后 `node docs/evidence/today-align-r7.1-20261215/p0-write/validate-with-p0-coverage.mjs`。
// 做法：在临时目录跑 p0-write 新写入口（facts 三类来源 / task+memoryRefs→workRefs / routine+run 通知 / document 登记+会话锚点），
// 再用 p0-coverage 新版 `scanWorkCoverage`（D1-r71-20261215）以 owner 过滤扫描；另用 OWNER_B 验证 reminder 通知字段
// （scheduleEvents 写侧未落列，属已知需迁移域，不计入 OWNER 的 gate）。期望：GATE true / 11 节点 / 0 orphan / 14/14 必达边。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.P0_WRITE_ROOT || 'D:/r3tmp/wt-ta-p0-write';
const P0 = process.env.P0_COVERAGE_ROOT || 'D:/r3tmp/wt-ta-p0';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0w-validate-'));
const dataDir = path.join(dir, 'store');
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dataDir, LEGACY_STORE_DIR: path.join(dir, 'legacy'), P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'), TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1', TOMORROW_DEMO_SESSION: '0',
  TOMORROW_SQLITE_PATH: path.join(dataDir, 'tomorrow.sqlite'), TOMORROW_CALENDAR_EVENTS: '1', TOMORROW_MEMORY_TASK_LINK: '0', TOMORROW_VERIFIER: '0',
  TOMORROW_AGENT_TASKS: '1', TOMORROW_TASK_BOARD: '1', TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0', TOMORROW_MEMORY_TOPICS: '0', TOMORROW_MEMORY_CHANGES: '0',
  TOMORROW_MEMORY_FTS: '0', TOMORROW_MEMORY_CONCEPT: '0', TOMORROW_MEMORY_CONFLICT: '0', TOMORROW_WORK_NOTIFICATIONS_PATH: path.join(dataDir, 'work-notifications.json'),
  GENERATE_ARTIFACTS_DIR: path.join(dir, 'artifacts'), GENERATE_BYPASS: '1', TOMORROW_DOC_ENTITY: '1', SCHEDULER_ENABLED: '0', ROUTINES_TICK: '0', TASK_REAPER_TICK: '0',
  RATE_LIMIT_MAX: '1000', P5_SESSION_SECRET: 'p0-write-source-test-secret', REAL_MODEL_ENABLED: '0',
});
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true }); fs.mkdirSync(process.env.GENERATE_ARTIFACTS_DIR, { recursive: true });
module.registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
  if (specifier.startsWith('@/')) { const base = path.join(ROOT, specifier.slice(2)); for (const cand of [base, base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return { url: pathToFileURL(cand).href, shortCircuit: true }; }
  return nextResolve(specifier, context);
} });
const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const authn = await imp('server/tomorrow/authn/index.js');
const memoryMod = await imp('server/tomorrow/memory.js');
const messageMod = await imp('server/tomorrow/messageStore.js');
const ownerStore = await imp('server/tomorrow/authn/ownerStore.js');
const explicit = await imp('server/tomorrow/application/explicitMemory.js');
const admission = await imp('server/tomorrow/chat/admission.js');
const extractStore = await imp('server/tomorrow/extractStore.js');
const extractApply = await imp('server/tomorrow/application/extractAutoApply.js');
const tasksApp = await imp('server/tomorrow/application/tasks.js');
const workActions = await imp('server/tomorrow/application/workActions.js');
const scheduleApp = await imp('server/tomorrow/application/scheduleEvents.js');
const workDelivery = await imp('server/tomorrow/application/workDelivery.js');
const docs = await imp('server/tomorrow/documents/entityService.js');
const routinesSvc = await imp('server/tomorrow/routines/service.js');

const NOW = Date.parse('2026-12-15T10:00:00+08:00');
const CONV = 'conv-p0w'; const TURN = 'turn-p0w-1'; const MSG = 'user-' + TURN;
const acc = await authn.provisionAccount({ username: 'p0w-owner-a', password: 'p0w-fixture-pass-2026' });
const OWNER = acc.ownerId;
const accB = await authn.provisionAccount({ username: 'p0w-owner-b', password: 'p0w-fixture-pass-2026' });
const OWNER_B = accB.ownerId;
const store = ownerStore.storeForOwner(OWNER);
const mem = memoryMod.createMemoryStore();
messageMod.createMessageStore().append({ actor: OWNER, conversationId: CONV, id: MSG, role: 'user', text: '记住：我对花生过敏', ts: new Date(NOW).toISOString() });
const f1 = explicit.rememberExplicit(OWNER, '记住：我对花生过敏', { source: { conversationId: CONV, messageId: MSG, turnId: TURN, sourceKind: 'explicit_remember' } });
const a1 = admission.commitStated(OWNER, [{ text: '我每天早上七点起床', type: 'fact', scope: 'global' }], { source: { origin: 'auto_commit', conversationId: CONV, messageId: MSG, turnId: TURN, sourceKind: 'auto_commit' } });
extractStore.addPending(OWNER, [{ text: '我周末喜欢去爬山', type: 'fact', certainty: 'stated', scope: 'global' }], { originText: '我周末喜欢去爬山', conversationId: CONV, messageId: MSG, turnId: TURN });
const cand = (extractStore.listPending(OWNER, { limit: 50 }) || []).find((c) => c && c.text === '我周末喜欢去爬山');
const a2 = extractApply.applyPendingCandidate(mem, OWNER, cand);
const f2 = explicit.rememberExplicit(OWNER, '记住：周报要发给王经理', { source: { conversationId: CONV, messageId: MSG, turnId: TURN, sourceKind: 'explicit_remember' } });
const F_REF = f2.factId; const TASK_ID = 'task-p0w-1'; const title = '周五前提交报销单';
store.tasks.create({ id: TASK_ID, taskId: TASK_ID, name: title, title, status: 'queued', taskType: 'plan', sourceKind: 'chat', conversationId: CONV, source: 'tool', createdAt: new Date(NOW).toISOString() });
await tasksApp.settleChatTask(store, TASK_ID, title, { actor: OWNER, source: { sourceConversationId: CONV, sourceMessageId: MSG, sourceTurnId: TURN, sourceKind: 'tool', sourceBasis: 'chat_user_statement' }, memoryRefs: [F_REF], memoryLinks: [{ factId: F_REF, label: '周报要发给王经理', excerpt: '周报要发给王经理', matchedBy: 'memory_search_lexical' }] });
const routineMade = workActions.createRoutineFromTool({ actor: OWNER, input: { title: '每天整理票据', schedule: { type: 'daily', at: '09:00' }, action: { type: 'message', text: '整理票据提醒' } }, context: { sourceConversationId: CONV, sourceMessageId: MSG, sourceTurnId: TURN, sourceKind: 'tool', sourceBasis: 'chat_user_statement' } });
// OWNER：例程到点执行 → routine-run 通知（不引入 scheduleEvent；events 写侧需迁移，另用 OWNER_B 验证提醒路径）。
const nextMs = Date.parse(routineMade.routine.nextRunAt);
const tick = routinesSvc.tickRoutines({ actor: OWNER, now: nextMs + 1000 });
const colA = workDelivery.collectDueDeliveries(OWNER, { nowMs: nextMs + 2000, lookbackMs: 180 * 60000, env: process.env });
// OWNER_B：一次性日程 + 到点提醒通知（验证 reminder 路径字段；该域暂缺 source 列，不计入 OWNER 的 gate）。
const ev = scheduleApp.createEventFor(OWNER_B, { title: 'P0写侧提醒验证', start: new Date(NOW + 30 * 60000).toISOString(), reminders: [45] });
messageMod.createMessageStore().append({ actor: OWNER_B, conversationId: 'conv-p0w-b', id: 'user-turn-p0w-b', role: 'user', text: '提醒我', ts: new Date(NOW).toISOString() });
const colB = workDelivery.collectDueDeliveries(OWNER_B, { nowMs: NOW, lookbackMs: 180 * 60000, env: process.env });
const madeDoc = await docs.createDocument({ owner: OWNER, body: { format: 'docx', title: 'P0写侧来源验证文档', markdown: '# 写侧来源验证\n\n本段用于验证新建文档的登记归属。', conversationId: CONV } });

console.log('files:', fs.readdirSync(dataDir).join(', '));
console.log('doc ok:', madeDoc.ok, 'docId:', madeDoc.doc?.docId);
console.log('routine ok:', routineMade.ok, 'tick:', JSON.stringify(tick).slice(0, 120), 'colA:', colA.added, 'eventB:', ev.status, 'colB:', colB.added, 'f1:', !!f1?.factId, 'a1:', a1.length, 'a2:', a2.applied, 'f2:', F_REF);

const { scanWorkCoverage, CONDITIONAL_RULES } = await import(pathToFileURL(path.join(P0, 'server/tomorrow/application/workOverview.js')).href);
const scan = scanWorkCoverage({ dataDir, env: process.env, owner: OWNER });
console.log('rules:', CONDITIONAL_RULES.version);
console.log('GATE:', scan.gate.pass, 'failing:', JSON.stringify(scan.gate.failing));
console.log('coverage:', JSON.stringify(scan.coverage));
for (const [name, d] of Object.entries(scan.domains)) console.log('DOMAIN', name, JSON.stringify({ total: d.total, ownerOk: d.ownerOk, ownerOrphan: d.ownerOrphan, sourceOrphan: d.sourceOrphan, basis: d.basis, gaps: d.gaps }));
console.log('EDGES');
for (const e of scan.edges) if (e.total > 0) console.log(' ', e.gateRequired ? 'REQ' : 'opt', e.domain, e.edge, e.covered + '/' + e.total, JSON.stringify(e.missingSamples || []));
console.log('unresolved:', JSON.stringify(scan.unresolvedRefs));
console.log('crossOwner:', JSON.stringify(scan.crossOwnerSamples));
console.log('warnings:', JSON.stringify(scan.warnings));
try { globalThis.__todaySqlite?.close?.(); } catch {}
fs.rmSync(dir, { recursive: true, force: true });
