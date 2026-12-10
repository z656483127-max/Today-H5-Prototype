// GET /api/tomorrow/export —— 用户「导出我的数据」（PR-08 / 隐私 C5）
//
// 合同（冻结）：
//   · 只读：只调用既有读接口，不写任何存储、不改任何既有读/写路径与返回形状；
//   · 只本人：先过 owner 会话（ownerSession：401/403/429 统一信封），
//     数据只按会话 actor 读取；不读、不返回其他账号的任何条目；
//   · 内容：记忆（事实/历史/画像/归档/已过时）+ 任务 + 偏好 + 卡片索引（TCK）+ 后台任务
//     （agent-tasks：派出去的后台任务的说明/状态/过程步骤/结果；只读任务记录，不含别人的数据）+
//     关系图谱 + 预算账本（agent-task-budget：后台任务与检查员/影子/关系抽取的当次数与 token 用量）；
//     聊天原文、密钥、其他账号数据不在本口导出（记忆导出另有 Markdown 只读派生层）；
//   · 响应：application/json + Content-Disposition attachment + Cache-Control: private, no-store。
//
// 分层：HTTP 入口只依赖应用服务（L4）/外部域读口——记忆读口经既有 L4 应用门面
// application/x9Ideas 已登记的 re-export 取得（该文件是仓库里唯一向 L4 转出 createMemoryStore 的
// 门面），不新增 L5→L3 跨层边，也不改 server/tomorrow/memory/ 记忆核心；后台任务读口走既有 L4
// application/agentTasks 门面（不新增 L5→L3 跨层边）。
//
// 后台任务块的读口径（诚实说明）：agentTaskService().list 是后台任务页同一个 L4 读接口，它内部带
// 断点兜底 sweep（超过 25 分钟没动静的在跑任务会被标「中断」）——导出本身不写任何存储，但若恰有这种
// 陈旧在跑任务，第一次读会触发该既有恢复动作。测试只断言「无陈旧任务时导出前后 agent-tasks.json
// 逐字节不变」；要做到绝对零写，需要 cc 在后台任务服务上加只读 list（超出本卡写域）。
import { NextResponse } from 'next/server';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { listTasks } from '@/server/tomorrow/application/tasks';
import { listPrefs } from '@/server/tomorrow/application/preferences';
import { agentTaskService, agentTaskBudgetSnapshot } from '@/server/tomorrow/application/agentTasks';
import { createRelationStore } from '@/server/tomorrow/application/relations';
import { createMemoryStore } from '@/server/tomorrow/application/x9Ideas';
import { defaultTckBundleStore } from '@/server/tck/feature.mjs';
import { businessDayKey } from '@/server/tomorrow/businessDay.js';
import { listMemoryFiles, getMemoryFile } from '@/server/tomorrow/application/memoryFiles';
import { listChatFilesForExport } from '@/server/tomorrow/application/chatFiles';
import { timingFeedbackForExport } from '@/server/tomorrow/application/timingFeedback';
import { exportExtrasFor } from '@/server/tomorrow/application/exportExtras';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const EXPORT_SCHEMA_VERSION = 'owner-data-export/1';
export const EXPORT_OBJECT = 'owner-data-export';
// TCK 存储自身保留 30 天（server/tck/store/index.mjs RETENTION_DAYS），导出按同一窗口取卡片索引。
export const CARD_RETENTION_DAYS = 30;
// 任务列表默认只取 50 条，导出必须拿全量；读口无上限，这里给一个远大于真实使用量的界。
const TASK_EXPORT_LIMIT = 100000;
// 后台任务存储每人最多保留 50 条（agentTasks/store.js MAX_TASKS_PER_ACTOR），导出取全量。
export const AGENT_TASK_EXPORT_LIMIT = 50;
// 导出投影（脱敏）：只留本人任务的内容字段（说明/状态/过程/结果/用量）；
// 去掉内部投递标记 delivered 与内部会话 id conversationId——导出不关联对话，也不带任何内部关联 id 之外的运行态。
export function projectAgentTask(task) {
  if (!task || typeof task !== 'object') return null;
  const result = task.result && typeof task.result === 'object'
    ? {
      summary: String(task.result.summary || ''),
      report: String(task.result.report || ''),
      sources: (Array.isArray(task.result.sources) ? task.result.sources : [])
        .map((s) => (s && typeof s === 'object' ? { title: String(s.title || ''), url: String(s.url || '') } : null))
        .filter(Boolean),
    }
    : null;
  return {
    taskId: String(task.taskId || ''),
    name: String(task.name || ''),
    kind: String(task.kind || ''),
    status: String(task.status || ''),
    brief: String(task.brief || ''),
    createdAt: task.createdAt ?? null,
    updatedAt: task.updatedAt ?? null,
    startedAt: task.startedAt ?? null,
    finishedAt: task.finishedAt ?? null,
    inputs: (Array.isArray(task.inputs) ? task.inputs : []).map((x) => ({ at: (x && x.at) ?? null, text: String((x && x.text) || '') })),
    steps: (Array.isArray(task.steps) ? task.steps : []).map((x) => ({ at: (x && x.at) ?? null, kind: String((x && x.kind) || ''), text: String((x && x.text) || '') })),
    result,
    error: task.error && typeof task.error === 'object'
      ? { code: String(task.error.code || ''), message: String(task.error.message || '') }
      : null,
    usage: { calls: Number(task.usage && task.usage.calls) || 0, tokens: Number(task.usage && task.usage.tokens) || 0 },
  };
}

// 后台任务：只读本人记录（按会话 actor 取；存储层按 actor 隔离）。
function collectAgentTasks(actor) {
  const r = agentTaskService().list({ actor, limit: AGENT_TASK_EXPORT_LIMIT });
  if (!r || !r.ok) throw Object.assign(new Error('agent tasks unavailable'), { code: r && r.code });
  return (r.items || []).map(projectAgentTask).filter(Boolean);
}

// 记忆读口：全部读方法都是「只读派生」，任何失败都不返回半成品（fail-closed 由调用方处理）。
function collectMemory(actor) {
  const store = createMemoryStore();
  const snapshot = store.profileSnapshot(actor);
  if (!snapshot || !snapshot.ok) {
    throw Object.assign(new Error('memory unavailable'), { code: snapshot && snapshot.code });
  }
  const state = snapshot.state || {};
  const archived = store.archived(actor);
  const superseded = store.listSuperseded(actor, { limit: 100000 });
  return {
    facts: Array.isArray(state.facts) ? state.facts : [],
    histories: Array.isArray(state.histories) ? state.histories : [],
    profiles: Array.isArray(state.profiles) ? state.profiles : [],
    archived: archived && archived.ok && Array.isArray(archived.items) ? archived.items : [],
    superseded: superseded && superseded.ok && Array.isArray(superseded.items) ? superseded.items : [],
  };
}

// 卡片索引（TCK）：只读 list/pins/recentFeedback/runs/engagement；不调 touchVisit（会写入）。
// 按 30 天保留窗口逐日取（store.list 的 day 参数），覆盖已隐藏卡（hidden）与常驻主题（pins）。
function collectCards(actor, now = Date.now()) {
  const result = {
    available: true, retentionDays: CARD_RETENTION_DAYS, days: [],
    pins: [], recentFeedback: [], runs: [], engagement: null,
  };
  let store;
  try {
    store = defaultTckBundleStore();
  } catch {
    return { ...result, available: false, code: 'tck.store_error' };
  }
  const today = store.list({ ownerId: actor });
  if (!today || !today.ok) return { ...result, available: false, code: (today && today.code) || 'tck.store_error' };
  for (let i = 0; i < CARD_RETENTION_DAYS; i += 1) {
    const dayKey = businessDayKey(now - i * 86400000);
    const listed = i === 0 ? today : store.list({ ownerId: actor, day: dayKey });
    if (!listed || !listed.ok) continue;
    const items = Array.isArray(listed.items) ? listed.items : [];
    const hidden = Array.isArray(listed.hidden) ? listed.hidden : [];
    if (!items.length && !hidden.length) continue;
    result.days.push({
      dayKey,
      items,
      hidden,
      updatedAt: listed.updatedAt ?? null,
      slot: listed.slot ?? null,
    });
  }
  const pins = store.pins({ ownerId: actor });
  if (pins && pins.ok && Array.isArray(pins.items)) result.pins = pins.items;
  const feedback = store.recentFeedback({ ownerId: actor, days: CARD_RETENTION_DAYS });
  if (feedback && feedback.ok && Array.isArray(feedback.items)) result.recentFeedback = feedback.items;
  const runs = store.runs({ ownerId: actor });
  if (runs && runs.ok && Array.isArray(runs.items)) result.runs = runs.items;
  const engagement = store.engagement({ ownerId: actor });
  if (engagement && engagement.ok) result.engagement = engagement;
  return result;
}

// 关系图谱（B3 起会随聊天自动长出他身边的人与关系叫法，属于他的个人数据，cc 2026-12-08 补进导出）
function collectRelations(actor) {
  const r = createRelationStore().grouped(actor);
  if (!r || !r.ok) throw Object.assign(new Error('relations unavailable'), { code: r && r.code });
  return Object.values(r.groups).flat().map(({ actor: _a, ...e }) => e);
}

// 预算账本（A5 起 #14 后台任务 + 检查员/主动开口影子/关系抽取都计费入账）：导出的是本人的量与子账，
// 只读（不建账、不对账、不写盘；口径见 application/agentTasks.agentTaskBudgetSnapshot），不含别人的账。
function collectAgentTaskBudget(actor) {
  const ledger = agentTaskBudgetSnapshot({ actor });
  return {
    available: ledger.found === true,
    day: ledger.day ?? null,
    runs: ledger.runs,
    tokens: ledger.tokens,
    jobs: ledger.jobs || {},
  };
}

// 他上传读进记忆的文件（原文 + 记下了哪些；cc 2026-12-09）
function collectMemoryFiles(actor) {
  const list = listMemoryFiles(actor);
  // 读不了就整份导出失败（fail-closed，与其它域一致；交叉验证抓到：此前静默给空）
  if (!list.ok) throw Object.assign(new Error(list.message || 'memory files unavailable'), { code: 'memory_files.' + (list.code || 'storage_error') });
  return list.items.map((f) => { const one = getMemoryFile(actor, f.fileId); return one.ok ? { ...f, text: one.text } : f; });
}

function collectChatFiles(actor) {
  const list = listChatFilesForExport(actor);
  if (!list.ok) throw Object.assign(new Error(list.message || 'chat files unavailable'), { code: 'chat_files.' + (list.code || 'storage_error') });
  return list.items;
}

function cardCount(cards) {
  return (cards.days || []).reduce((n, day) => n + (day.items?.length || 0) + (day.hidden?.length || 0), 0);
}

// 纯只读聚合：导出前 = 导出后，底层文件逐字节不变（测试断言）。
export function collectOwnerExport(actor, now = Date.now()) {
  if (typeof actor !== 'string' || !actor.trim()) throw Object.assign(new Error('actor required'), { code: 'demo.unauthorized' });
  const generatedAt = new Date(now).toISOString();
  const memory = collectMemory(actor);
  const tasks = listTasks(actor, TASK_EXPORT_LIMIT);
  const preferences = listPrefs(storeForOwner(actor), actor);
  const cards = collectCards(actor, now);
  const agentTasks = collectAgentTasks(actor);
  const relations = collectRelations(actor);
  const agentTaskBudget = collectAgentTaskBudget(actor);
  const memoryFiles = collectMemoryFiles(actor);
  const chatFiles = collectChatFiles(actor);
  const extras = exportExtrasFor(actor); // 数据地图补全：人格/问答回答/日历/例程/语音笔记/反馈/别再提
  const timingFeedback = timingFeedbackForExport(actor);
  return {
    object: EXPORT_OBJECT,
    schemaVersion: EXPORT_SCHEMA_VERSION,
    generatedAt,
    ownerId: actor,
    scope: 'self',
    notice: '本文件只含当前账号在本机保存的数据：记忆（含画像与按你说过的话写的日记）、任务、偏好、卡片索引、后台任务、关系图谱、预算账本、你上传读进记忆的文件、对话里发过的附件（7 天内）、提醒时机反馈、人格设定、问答卡回答、日历、例程、语音笔记、你给的反馈、别再提规则；不含其他账号数据、密钥与聊天原文。',
    sources: {
      memory: 'memory.json（记忆事实/版本历史/画像）',
      tasks: 'app.sqlite tasks（任务投影）',
      preferences: '显式偏好库',
      cards: 'tck/index.json（卡片索引，保留 30 天）',
      agentTasks: 'agent-tasks.json（后台任务：说明/状态/过程步骤/结果，每人保留最近 50 条）',
      relations: 'relations.json（关系图谱：身边的人、关系叫法、强度）',
      agentTaskBudget: 'agent-task-budget.json（预算账本：后台任务与检查员/影子/关系抽取的当次数与 token 用量）',
      memoryFiles: 'memory-files.json（你上传读进记忆的文件原文；记下的条目在 memory 里，来源「文件 · 名」）',
      chatFiles: 'chat-files.json（你在对话里发过的附件解析出的文字，保留 7 天）',
      persona: 'persona.json（你给我设的说话方式）',
      asks: 'asks.json（问答卡：我问你的问题和你的回答）',
      calendar: 'calendar.json（日历条目）',
      routines: 'routines.json（定时例程）',
      voiceNotes: 'voice-notes.json（确认过的语音笔记）',
      feedback: 'tomorrow-state.json 反馈（你点的有帮助/不对、原因、补充的话、表情）',
      suppression: 'suppression-rules.json（你设的「别再提」/屏蔽规则）',
      timingFeedback: 'timing-feedback.json（你对提醒时机点的「合适 / 不合适」）',
    },
    counts: {
      memory: memory.facts.length,
      memoryArchived: memory.archived.length,
      tasks: tasks.length,
      preferences: preferences.length,
      cards: cardCount(cards),
      agentTasks: agentTasks.length,
      relations: relations.length,
      agentTaskBudgetRuns: agentTaskBudget.runs,
      memoryFiles: memoryFiles.length,
      chatFiles: chatFiles.length,
      asks: extras.asks.length,
      calendar: extras.calendar.length,
      routines: extras.routines.length,
      voiceNotes: extras.voiceNotes.length,
      feedback: extras.feedback.length,
      suppression: extras.suppression.length,
      timingFeedback: timingFeedback.length,
    },
    memory,
    tasks,
    preferences,
    cards,
    agentTasks,
    relations,
    agentTaskBudget,
    memoryFiles,
    chatFiles,
    timingFeedback,
    ...extras,
  };
}

function fileNameOf(generatedAt) {
  const day = String(generatedAt || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
  return 'tomorrow-my-data-' + day + '.json';
}

export async function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  let body;
  try {
    body = collectOwnerExport(session.actor);
  } catch {
    return NextResponse.json(
      { object: 'error', code: 'demo.storage_error', message: '导出失败：数据暂时不可读，请稍后再试' },
      { status: 503, headers: { ...session.headers, 'Cache-Control': 'private, no-store' } },
    );
  }
  return NextResponse.json(body, {
    status: 200,
    headers: {
      ...session.headers,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="' + fileNameOf(body.generatedAt) + '"',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
}
