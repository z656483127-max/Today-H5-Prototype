// 任务卡 20261217-01：ResponsePlan 行为合约 + 黄金验收用例（Phase 0 + Phase 1 最小门控）。
// 口径：先决定「该不该问 / 该不该记 / 该不该推 / 该不该生成」，确定性动作链原样保留。
// 每条黄金用例都在代码层核对（plan 字段 + prepareReply 实际交给模型的提示/工具/提问 + 记忆/灵感/附件服务），不是只看提示词。
// 合约文档：docs/plan/ResponsePlan-行为合约-20261217.md
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'response-plan-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.TOMORROW_EXTRACT_PATH = path.join(dir, 'extract-pending.json');

const RP = await import('./responsePlan.js');
const { prepareReply } = await import('./chat/reply.js');
const { screenGaps } = await import('./application/gapDetect.js');
const { parseWorkTime, humanWhen } = await import('./workTime.js');
const { WORK_DELIVERY_INTERVAL_MS } = await import('./application/workDelivery.js');
const { splitForCommit, isOneOffDirective } = await import('./memory/autoCommit.js');
const { storeCompletedTurnMemory } = await import('./chat/admission.js');
const { listPending } = await import('./extractStore.js');
const S = await import('./application/suggestions.js');
const { addChatFile, attachToTurn, chatFilesContext } = await import('./application/chatFiles.js');

const ARTIFACT_TOOLS = ['generate_document', 'generate_visual_page', 'artifact_generate'];
const toolNames = (r) => (Array.isArray(r.tools) ? r.tools.map((t) => t.function && t.function.name) : []);
const system = (r) => String(r.messages && r.messages[0] && r.messages[0].content || '');
const reply = (turns, extra = {}) => prepareReply({
  history: turns.map((t, i) => (typeof t === 'string' ? { role: i % 2 === 0 ? 'user' : 'assistant', content: t } : t)),
  taskTurns: null, replay: null, memory: null, noTools: true, ...extra,
});
const plan = (text, extra = {}) => RP.planResponse({ text, gapSignal: { ...screenGaps({ text }), request: text }, ...extra });

test('合约：字段齐全、枚举合法、blocking_question 最多 1 个且只在需要澄清时出现；默认不问/不记/不推/不生成', () => {
  const samples = ['十秒钟后提醒我睡觉', '我想换辆车我喜欢法拉利', '我喜欢法拉利', '车将', '今天出行有什么安排', '做成pdf吧', '自己看', '默认都',
    '帮我把客厅装一下吧', '明天9点提醒我开会', '9点半提醒我', '帮我写一份项目交付计划', '你好', '这房子该不该买？', '', '帮我整理一份成都攻略'];
  for (const t of samples) {
    const p = plan(t);
    assert.deepEqual(RP.validateResponsePlan(p), [], t + ' → ' + JSON.stringify(p));
    assert.ok(p.blocking_question === null || typeof p.blocking_question === 'string');
  }
  const d = plan('今天好冷啊');
  assert.equal(d.needs_clarification, false);
  assert.equal(d.memory_action, 'skip');
  assert.equal(d.suggestion_action, 'skip');
  assert.equal(d.artifact_allowed, false);
  // 校验器本身会拦住违规 plan
  assert.ok(RP.validateResponsePlan({ ...d, blocking_question: 'a', needs_clarification: false }).includes('blocking_question_without_clarification'));
  assert.ok(RP.validateResponsePlan({ ...d, artifact_allowed: true }).includes('artifact_outside_deliver'));
  assert.ok(RP.validateResponsePlan({ ...d, memory_action: 'always' }).includes('memory_action'));
});

test('黄金 1：十秒钟后提醒我睡觉/起床——仍走确定性提醒，now+10s、不进成 1 分钟、不虚构区间、显示秒、5s 投递', () => {
  for (const t of ['十秒钟后提醒我睡觉', '十秒钟后提醒我起床']) {
    const p = plan(t);
    assert.equal(p.mode, 'action');
    assert.equal(p.needs_action, true);
    assert.equal(p.needs_clarification, false);
    assert.equal(p.memory_action, 'skip', '提醒不是关于他的长期事实');
    assert.match(p.reason, /^deterministic_action:ak7-event-reminder$/);
    const r = reply([t]);
    assert.equal(r.workAction && r.workAction.kind, 'event', '确定性 event 链原样执行: ' + t);
    assert.equal(r.model.requestMode, 'rule');
  }
  const nowMs = Date.parse('2026-12-15T00:59:59.000Z');
  const p = parseWorkTime('十秒钟后提醒我起床', { nowMs });
  assert.equal(Date.parse(p.start), nowMs + 10_000);
  assert.equal(p.end, undefined);
  assert.equal(humanWhen(p.start), '12月15日（周二） 9:00:09');
  assert.equal(WORK_DELIVERY_INTERVAL_MS, 5000);
});

test('黄金 2/3：「我想换辆车我喜欢法拉利」「我喜欢法拉利」——memory/chat，自然接偏好，不弹三连问、不生成任务/清单', () => {
  for (const t of ['我想换辆车我喜欢法拉利', '我喜欢法拉利', '我想换辆车']) {
    const p = plan(t);
    assert.ok(['memory', 'chat'].includes(p.mode), t + ' mode=' + p.mode);
    assert.equal(p.needs_action, false);
    assert.equal(p.needs_clarification, false);
    assert.equal(p.artifact_allowed, false);
    assert.ok(['candidate', 'profile'].includes(p.memory_action), t);
    const r = reply([t]);
    assert.deepEqual(r.questions, [], t);
    assert.deepEqual(r.asks, [], t);
    assert.equal(r.workAction, undefined, '不建任务');
    assert.doesNotMatch(system(r), /【任务缺件】|什么样才算合格|谁负责推进|给谁用/, t);
    assert.match(system(r), /自然接话/, t);
    for (const n of ARTIFACT_TOOLS) assert.ok(!toolNames(r).includes(n), t + ' 不给生成工具');
  }
  assert.equal(screenGaps({ text: '我想换辆车我喜欢法拉利' }).triggered, false, 'gapDetect 不再把「想…换/买」当派活');
  assert.equal(RP.memoryActionOf('我想换辆车我喜欢法拉利').action, 'candidate', '愿望+偏好：最多进待确认');
  assert.equal(RP.memoryActionOf('我喜欢法拉利').action, 'profile');
});

test('黄金 4：「车将」——先确认，不猜、不拆、不执行、不生成清单', () => {
  const p = plan('车将');
  assert.equal(p.mode, 'chat');
  assert.equal(p.needs_clarification, true);
  assert.equal(p.blocking_question, '你说的「车将」是指什么？');
  assert.equal(p.confidence, 'low');
  assert.equal(p.memory_action, 'skip');
  assert.equal(p.artifact_allowed, false);
  const r = reply(['车将'], { noTools: false });
  assert.match(system(r), /你说的「车将」是指什么？/);
  assert.match(system(r), /不要猜它是什么、不要拆字解释、不要执行、不要列清单或生成任何材料/);
  for (const n of ARTIFACT_TOOLS) assert.ok(!toolNames(r).includes(n), '未知词轮不给生成工具: ' + n);
  assert.equal(r.workAction, undefined);
  // 是在回答上一句的提问（「默认都」），不当未知词
  const answer = RP.planResponse({ text: '默认都', priorAssistantText: '格式要用默认的吗？' });
  assert.equal(answer.needs_clarification, false);
  assert.equal(answer.memory_action, 'skip');
});

test('黄金 5：同一张图连发（内容未变）——标记重复、简短说刚看过，不重复整段解释、不记', async () => {
  const env = { STORE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'rp-files-')) };
  const T0 = Date.parse('2026-12-17T02:00:00Z');
  const img = Buffer.from('fake-image-bytes-identical').toString('base64');
  const parse = async () => ({ ok: true, text: '米黄墙 空调 器械架', format: 'image', mime: 'image/jpeg', bytes: 26 });
  const a = await addChatFile('rp-owner', { name: 'IMG_1.jpg', mime: 'image/jpeg', base64: img }, { env, nowMs: T0, parse, upload: async () => ({ ok: false, code: 'off' }), ocr: parse });
  assert.equal(a.ok, true, JSON.stringify(a));
  const first = attachToTurn('rp-owner', [a.file.fileId], 'c1', { env, nowMs: T0 });
  assert.equal(chatFilesContext('rp-owner', 'c1', first.files, { env, nowMs: T0 }).repeated, undefined, '第一次发不是重复');
  const b = await addChatFile('rp-owner', { name: 'IMG_1.jpg', mime: 'image/jpeg', base64: img }, { env, nowMs: T0 + 60_000, parse, upload: async () => ({ ok: false, code: 'off' }), ocr: parse });
  const second = attachToTurn('rp-owner', [b.file.fileId], 'c1', { env, nowMs: T0 + 60_000 });
  const ctx = chatFilesContext('rp-owner', 'c1', second.files, { env, nowMs: T0 + 60_000 });
  assert.equal(ctx.repeated, true, '内容指纹相同 → 重复');
  const other = await addChatFile('rp-owner', { name: 'IMG_2.jpg', mime: 'image/jpeg', base64: Buffer.from('different').toString('base64') }, { env, nowMs: T0 + 120_000, parse, upload: async () => ({ ok: false, code: 'off' }), ocr: parse });
  const third = attachToTurn('rp-owner', [other.file.fileId], 'c1', { env, nowMs: T0 + 120_000 });
  assert.equal(chatFilesContext('rp-owner', 'c1', third.files, { env, nowMs: T0 + 120_000 }).repeated, undefined, '换了图不是重复');

  const marker = '〔附件：IMG_1.jpg · 图片 · 26 B〕';
  const r = reply(['帮我看看这份文件\n' + marker, '这张图里是米黄墙、空调和器械架，跟车无关。', '帮我看看这份文件\n' + marker], { attachmentContext: ctx });
  assert.equal(r.responsePlan.flags.repeatAttachment, true);
  assert.equal(r.responsePlan.memory_action, 'skip');
  assert.match(system(r), /和他刚发过的完全一样[^。]*简短说一句刚看过/);
  assert.match(system(r), /不要把之前的解释、免责声明再说一遍/);
  // 同一张图但他问了新问题 → 正常回答，不按「重复」处理
  const asked = reply(['帮我看看这份文件\n' + marker, '看过了。', '这张图里的器械架是什么牌子？\n' + marker], { attachmentContext: ctx });
  assert.notEqual(asked.responsePlan.flags.repeatAttachment, true);
});

test('黄金 6：「今天出行有什么安排」（无任务/日程）——诚实说没有、结合日期/天气给反馈，不生成文档；真要排行程才问', () => {
  const p = plan('今天出行有什么安排');
  assert.equal(p.mode, 'answer');
  assert.equal(p.artifact_allowed, false, '简单问句不产文档（原 materialIntentOf 把「出」+「安排」误判成要材料）');
  assert.equal(p.needs_clarification, false);
  for (const k of ['schedule', 'weather', 'date']) assert.ok(p.context_needed.includes(k), k);
  // 前端 noTools（默认聊天）：不越权开工具（既有契约），引导里要求没有天气工具就不提天气、不编。
  const quiet = reply(['今天出行有什么安排']);
  assert.equal(quiet.tools, undefined, '尊重前端 noTools');
  assert.match(system(quiet), /没有工具或查不到就不提天气，绝不编/);
  // 前端开着工具：weather_get 可用，产出类工具被摘掉。
  const r = reply(['今天出行有什么安排'], { noTools: false });
  const names = toolNames(r);
  assert.ok(names.includes('weather_get'), '要天气上下文时 weather_get 可用');
  for (const n of ARTIFACT_TOOLS) assert.ok(!names.includes(n), '不给生成工具: ' + n);
  assert.doesNotMatch(system(r), /【活材料|【交付方式/, '不注入材料/交付引导');
  assert.match(system(r), /没有就照实说今天没有固定安排/);
  assert.deepEqual(r.questions, []);
  // 真的要排行程 = 交付请求：照常放开
  const real = plan('帮我做一份杭州出行攻略');
  assert.equal(real.mode, 'deliver');
  assert.equal(real.artifact_allowed, true);
});

test('黄金 7：「做成pdf吧 / 自己看 / 默认都」——不进长期画像、不进待确认、不当灵感原料、不弹问卷', async () => {
  for (const t of ['做成pdf吧', '自己看', '默认都']) {
    assert.equal(RP.memoryActionOf(t).action, 'skip', t);
    assert.equal(isOneOffDirective(t), true, t);
    const p = plan(t);
    assert.equal(p.memory_action, 'skip', t);
    assert.equal(p.needs_clarification, false, t);
    assert.deepEqual(reply([t]).questions, [], t);
  }
  assert.equal(plan('做成pdf吧').mode, 'deliver', '「做成pdf吧」是交付口令：照常交付，只是不记');
  // 抽取层即使抽出了这些碎片，也不直写、不进待确认
  const facts = ['做成pdf吧', '用户默认都要做成PDF', '自己看'].map((text) => ({ text, type: 'fact', subject: 'self', certainty: 'stated' }));
  assert.deepEqual(splitForCommit(facts, '做成pdf吧'), { commit: [], pending: [] });
  // 对话链路：本轮直接 skip（不抽取、不进待确认）
  const old = process.env.TOMORROW_MEMORY_AUTO_COMMIT;
  process.env.TOMORROW_MEMORY_AUTO_COMMIT = '1';
  try {
    for (const [i, t] of ['做成pdf吧', '自己看', '默认都'].entries()) {
      const out = await storeCompletedTurnMemory({ actor: 'rp-mem', text: t, conversationId: 'c', turnId: 'm' + i, signal: new AbortController().signal });
      assert.equal(out.memoryAction, 'skip', t);
      assert.deepEqual(out.committed, []);
    }
    assert.equal(listPending('rp-mem').length, 0, '一条都不进待确认');
  } finally { if (old === undefined) delete process.env.TOMORROW_MEMORY_AUTO_COMMIT; else process.env.TOMORROW_MEMORY_AUTO_COMMIT = old; }
  // 灵感不拿它们当原料
  assert.equal(S.isEligibleFact({ factId: 'x', text: '用户默认都要做成PDF', type: 'fact' }), false);
});

test('黄金 8：灵感候选来自普通记忆/无缺口材料/空项目/对话标题——默认 skip，不套「下一步清单/更新检查清单」凑数', () => {
  const NOW = Date.parse('2026-12-17T02:00:00Z');
  const r = S.suggestionsFromSignals({
    owner: 'rp-sg', now: NOW,
    eligibleUserFacts: [
      { factId: 'f1', text: '用户喜欢法拉利', type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'normal' },
      { factId: 'f2', text: '用户默认都要做成PDF', type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'normal' },
      { factId: 'f3', text: '车将', type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'normal' },
    ],
    artifacts: [{ hash: 'a1', title: '每天 9:00 推送 AI 动态', createdAt: '2026-12-16T01:00:00Z', gaps: [] }],
    projects: [{ id: 'p1', name: '车将', status: 'active' }],
    recentTopics: [{ id: 'c1', title: '车将', updatedAt: NOW - 1000 }],
  }, { now: NOW, limit: 5 });
  for (const it of r.items) {
    assert.doesNotMatch(it.text, /下一步清单|更新检查清单|接着「/, '不凑模板: ' + it.text);
    assert.equal(it.kind, 'starter', '只剩明示非个性化的通用起步: ' + it.text);
  }
  assert.equal(r.personalized, false);
  assert.ok(r.dropped.byValue >= 3, '价值门丢弃可观测: ' + JSON.stringify(r.dropped));
  // 有真实信号的候选照常出（不因防打扰误禁）
  assert.equal(S.suggestionValueGate({ template: 'artifact-followup', gapsCount: 2 }).action, 'show');
  assert.equal(S.suggestionValueGate({ template: 'memory-next', factType: 'goal', topic: '产品评审', factText: '用户下周要进行产品评审' }).action, 'show');
  assert.equal(S.suggestionValueGate({ template: 'memory-next', factType: 'fact', topic: '法拉利' }).action, 'skip');
  assert.equal(S.suggestionValueGate({ template: 'task-overdue' }).action, 'show');
});

test('黄金 9：真正的行动请求/该问的关键问题仍正常——不因「防打扰」误禁', () => {
  // 明确提醒：确定性执行
  assert.equal(reply(['明天9点提醒我开会']).workAction.kind, 'event');
  // 缺日期：问 1 个阻塞问题（确定性反问）
  const ask = plan('9点半提醒我');
  assert.equal(ask.needs_clarification, true);
  assert.match(ask.blocking_question, /哪天/);
  // 项目委托缺关键口径：只问 1 个
  const p = plan('帮我把客厅装一下吧');
  assert.equal(p.mode, 'action');
  assert.equal(p.needs_clarification, true);
  assert.equal(p.blocking_question, '什么样才算合格，有预算或必须满足的标准吗？');
  const r = reply(['帮我把客厅装一下吧']);
  assert.ok(r.questions.length <= 1, '最多 1 个阻塞问题: ' + JSON.stringify(r.questions));
  assert.ok(r.asks.length <= 1);
  assert.match(system(r), /【任务缺件】只问下面这一个澄清问题[\s\S]*什么样才算合格/);
  assert.doesNotMatch(system(r), /谁负责推进|给谁用/, '其余非阻塞槽不追问');
  // 明确要交付物：照常给生成工具
  const d = reply(['帮我写一份项目交付计划']);
  assert.equal(d.responsePlan.artifact_allowed, true);
  assert.ok(toolNames(d).includes('generate_document'));
  // 接住助手刚提的交付提议
  const yes = RP.planResponse({ text: '好的', priorAssistantText: '要不要我把这些整理成一份PDF文档？' });
  assert.equal(yes.mode, 'deliver');
  assert.equal(yes.artifact_allowed, true);
});

test('信号不越权：routeIntent / gapDetect 只作输入，决策只在 responsePlan；reply.js 不再无条件注入任务缺件', () => {
  const src = fs.readFileSync(new URL('./chat/reply.js', import.meta.url), 'utf8');
  assert.match(src, /const gapAllowed = !plan \|\| \(plan\.mode === 'action' && plan\.needs_clarification/);
  assert.match(src, /withoutArtifactTools\(/);
  assert.match(src, /planResponse\(/);
  const adm = fs.readFileSync(new URL('./chat/admission.js', import.meta.url), 'utf8');
  assert.match(adm, /memoryActionOf\(text\)/);
});

// ———————————————— 同类问题审计（PR #47 复查）回归 ————————————————
const { withMaterialAnalysisGuide, hasCurrentAttachment, MATERIAL_GUIDE_MARK } = await import('./chat/materialAnalysis.js');
const { isTaskRequest } = await import('./application/gapDetect.js');
const RPL = await import('./chat/reply.js');

test('审计 F1：未知词只认 ≤4 字裸名词；带人称/疑问词/状态尾/祝福语的话正常接，且不因未知词强制不记', () => {
  for (const t of ['我打算辞职', '加班中', '周末愉快', '啥意思', '车将怎么弄', '搞一下车将', '失眠了', '新年快乐']) {
    const p = plan(t);
    assert.notEqual(p.reason, 'unknown_term', t);
    assert.equal(p.needs_clarification, false, t);
    assert.doesNotMatch(planGuidanceOf(p), /是指什么/, t);
  }
  assert.equal(plan('我打算辞职').memory_action, 'candidate', '关于自己的打算照常进待确认，不因未知词规则丢掉');
  // 正例不变：真看不懂的裸词先确认
  const p = plan('车将');
  assert.equal(p.reason, 'unknown_term');
  assert.equal(p.blocking_question, '你说的「车将」是指什么？');
  // 认识的常用词：引导明确「认识就正常接，不要反问」
  assert.match(RP.planGuidance(plan('火锅')), /你认识这个词（常用词、品牌、概念）就正常自然接话，不要反问/);
  // finish 不再因 unknownTerm 强制 skip：记忆仍按内容判（裸名词本身没说自己 → skip）
  assert.equal(plan('车将').memory_action, RP.memoryActionOf('车将').action);
});
function planGuidanceOf(p) { return RP.planGuidance(p); }

test('审计 F2（黄金 5 根因）：旧附件 / 重复图 / 旧附件对话里的「车将」——不再每轮注入材料分析要求', async () => {
  const env = { STORE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'rp-f2-')) };
  const T0 = Date.parse('2026-12-17T03:00:00Z');
  const parse = async () => ({ ok: true, text: '米黄墙 空调 器械架', format: 'image', mime: 'image/jpeg', bytes: 26 });
  const opts = (ms) => ({ env, nowMs: ms, parse, ocr: parse, upload: async () => ({ ok: false, code: 'off' }) });
  const img = Buffer.from('same-image-bytes').toString('base64');
  const a = await addChatFile('rp-f2', { name: 'IMG_9.jpg', mime: 'image/jpeg', base64: img }, opts(T0));
  const first = attachToTurn('rp-f2', [a.file.fileId], 'c2', { env, nowMs: T0 });
  const firstCtx = chatFilesContext('rp-f2', 'c2', first.files, { env, nowMs: T0 });
  assert.equal(firstCtx.currentCount, 1);
  assert.ok(String(withMaterialAnalysisGuide(firstCtx).earlierText || '').includes(MATERIAL_GUIDE_MARK), '本轮真带了材料：照常给分析要求');

  // ① 旧附件：之后的纯文字轮（「你好」「我喜欢法拉利」）不再注入材料分析要求，也不算附件轮
  const later = chatFilesContext('rp-f2', 'c2', [], { env, nowMs: T0 + 60_000 });
  assert.match(later.earlierText, /IMG_9\.jpg/, '旧附件内容仍可供追问');
  assert.equal(later.currentCount, undefined);
  assert.equal(hasCurrentAttachment(later), false);
  const laterCtx = withMaterialAnalysisGuide(later);
  assert.equal(laterCtx, later, '没有本轮材料：原样返回');
  for (const t of ['你好', '我喜欢法拉利']) {
    const r = reply([t], { attachmentContext: laterCtx });
    assert.doesNotMatch(system(r), /材料分析要求|4）下一步/, t);
    assert.ok(!r.responsePlan.context_needed.includes('attachment'), t);
  }
  // 官方文件引用形态：之前的图片混在 currentDocs 里（earlierDocsCount 标出来），同样不算本轮
  const docsLater = { currentText: '', earlierText: '', currentDocs: [{ fileId: 'ds-old', name: 'IMG_9.jpg', format: 'image' }], currentDocsText: '', earlierDocsCount: 1 };
  assert.equal(hasCurrentAttachment(docsLater), false);
  assert.equal(withMaterialAnalysisGuide(docsLater), docsLater);

  // ② 重复图：同一张图原样再发——不注入分析结构，只留「简短说刚看过」
  const b = await addChatFile('rp-f2', { name: 'IMG_9.jpg', mime: 'image/jpeg', base64: img }, opts(T0 + 120_000));
  const again = attachToTurn('rp-f2', [b.file.fileId], 'c2', { env, nowMs: T0 + 120_000 });
  const againCtx = chatFilesContext('rp-f2', 'c2', again.files, { env, nowMs: T0 + 120_000 });
  assert.equal(againCtx.repeated, true);
  const guided = withMaterialAnalysisGuide(againCtx);
  assert.equal(guided, againCtx, '重复附件不加分析要求');
  const marker = '〔附件：IMG_9.jpg · 图片 · 26 B〕';
  const rr = reply(['帮我看看这份文件\n' + marker, '这张图是米黄墙、空调和器械架。', '帮我看看这份文件\n' + marker], { attachmentContext: guided });
  assert.equal(rr.responsePlan.flags.repeatAttachment, true);
  assert.doesNotMatch(system(rr), /材料分析要求|一句结论 \+ 3–6 条关键事实/);
  assert.match(system(rr), /简短说一句刚看过/);

  // ③ 旧附件对话里的「车将」：仍是未知词先确认（旧图不让它变成「附件轮」）
  const rc = reply(['车将'], { attachmentContext: withMaterialAnalysisGuide(chatFilesContext('rp-f2', 'c2', [], { env, nowMs: T0 + 180_000 })) });
  assert.equal(rc.responsePlan.reason, 'unknown_term');
  assert.match(system(rc), /你说的「车将」是指什么？/);
  assert.doesNotMatch(system(rc), /材料分析要求/);
  // 带官方旧图引用的形态也一样
  const rd = reply(['车将'], { attachmentContext: docsLater });
  assert.equal(rd.responsePlan.reason, 'unknown_term');
});

test('审计 F3：「做完了」不是要文档——不给生成工具、不注入活材料引导；真要交付物照常', () => {
  for (const t of ['周报做好了', '方案我自己写好了', '今天的报告写完了', '我刚写完一份报告', 'PPT做好了']) {
    const p = plan(t);
    assert.notEqual(p.mode, 'deliver', t);
    assert.equal(p.artifact_allowed, false, t);
    const r = reply([t], { noTools: false });
    for (const n of ARTIFACT_TOOLS) assert.ok(!toolNames(r).includes(n), t + ' 不给 ' + n);
    assert.doesNotMatch(system(r), /【活材料/, t);
  }
  for (const t of ['帮我写一份周报', '帮我把报告写完', '做好一份PPT给我', '写好的报告再改一版']) {
    assert.equal(plan(t).artifact_allowed, true, t);
  }
});

test('审计 F4：愿望类目标不套「围绕…列个下一步清单」；有依据的目标照常', () => {
  assert.equal(S.suggestionValueGate({ template: 'memory-next', factType: 'goal', topic: '换辆车', factText: '用户想换辆车' }).action, 'skip');
  assert.equal(S.suggestionValueGate({ template: 'memory-next', factType: 'goal', topic: '明年创业', factText: '用户打算明年创业' }).action, 'skip');
  assert.equal(S.suggestionValueGate({ template: 'memory-next', factType: 'goal', topic: '产品评审', factText: '用户下周要进行产品评审，需要把准备工作拆成待办步骤' }).action, 'show');
  const NOW = Date.parse('2026-12-17T02:00:00Z');
  const r = S.suggestionsFromSignals({
    owner: 'rp-wish', now: NOW,
    eligibleUserFacts: [{ factId: 'w1', text: '用户想换辆车', type: 'goal', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'normal' }],
  }, { now: NOW, limit: 5 });
  assert.ok(!r.items.some((i) => /换辆车/.test(i.text)), JSON.stringify(r.items.map((i) => i.text)));
});

test('审计 F5：自我宣告（我要换工作了/我要换房子/我们要装修了）不是派活，不追问；真派活照旧追问 1 个', () => {
  for (const t of ['我要换工作了', '我要换房子', '我们要装修了']) {
    assert.equal(isTaskRequest(t), false, t);
    const p = plan(t);
    assert.notEqual(p.mode, 'action', t);
    const r = reply([t]);
    assert.deepEqual(r.questions, [], t);
    assert.doesNotMatch(system(r), /【任务缺件】/, t);
  }
  for (const t of ['帮我把客厅装一下吧', '帮我买个车', '我要装修客厅，你帮我盯一下', '我们要推进展台项目']) {
    assert.equal(isTaskRequest(t), true, t);
    assert.equal(reply([t]).questions.length, 1, t);
  }
});

test('审计 F6：ask_user 也受 plan 管——闲聊/偏好/简单问句不给；行动/交付轮给但只许 1 题，执行时硬截到 1 题', () => {
  for (const t of ['我喜欢法拉利', '今天有什么安排', '你好']) {
    assert.ok(!toolNames(reply([t], { noTools: false })).includes('ask_user'), t);
  }
  const d = reply(['帮我写一份项目交付计划'], { noTools: false });
  const ask = (d.tools || []).find((x) => x.function.name === 'ask_user');
  assert.ok(ask, '交付轮仍可问');
  assert.equal(ask.function.parameters.properties.questions.maxItems, 1);
  assert.doesNotMatch(ask.function.description, /1-3 个问题/);
  const clamped = RPL.clampAskArgs('ask_user', { questions: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] });
  assert.deepEqual(clamped.questions.map((q) => q.title), ['A']);
  assert.deepEqual(RPL.clampAskArgs('weather_get', { x: 1 }), { x: 1 });
  // 全局 schema 不动（后台任务等其他主体仍按各自口径）
  assert.ok(RPL.gateAskTool([{ type: 'function', function: { name: 'ask_user', parameters: { properties: { questions: { maxItems: 3 } } } } }], null)[0].function.parameters.properties.questions.maxItems === 3);
});

test('审计 F16 / T3：plan 缺失（决策异常降级）时也最多 1 问；旧「最多三问」提示与人设里的「最多三个」都已删除', () => {
  const out = RPL.judgmentGuidance([{ role: 'user', content: '把客厅装一下吧' }], null, null, null, null);
  assert.equal(out.questions.length, 1, JSON.stringify(out.questions));
  assert.ok(out.asks.length <= 1);
  assert.match(out.text, /【任务缺件】只问下面这一个澄清问题/);
  assert.doesNotMatch(out.text, /最多三问|一行一个/);
  const src = fs.readFileSync(new URL('./chat/reply.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /最多三问/);
  const persona = fs.readFileSync(new URL('../../lib/prompts.js', import.meta.url), 'utf8');
  assert.doesNotMatch(persona, /最多三个/);
});

// ———————————————— 同类问题审计第二批（F7 / F9 / F10）————————————————
test('审计 F7：灵感不对库存机械套句——琐事不做时间线/拆步骤、非会议不出会前清单、1 项安排不做可视化页；有依据的照出', () => {
  const NOW = Date.parse('2026-12-15T02:00:00Z');
  const at = (s) => Date.parse(s);
  const r = S.suggestionsFromSignals({
    owner: 'rp-f7', now: NOW, businessDate: '2026-12-15', timezone: 'Asia/Shanghai',
    openTasks: [
      { id: 'k1', title: '买牛奶', status: 'queued', taskType: 'plan', dueAt: at('2026-12-16T10:00:00+08:00') },
      { id: 'k2', title: '带豆包去洗澡', status: 'queued', taskType: 'plan', dueAt: at('2026-12-19T10:00:00+08:00') },
      { id: 'k3', title: '倒垃圾', status: 'queued', taskType: 'plan', dueAt: null },
      { id: 'k4', title: '车将', status: 'queued', taskType: 'plan', dueAt: null },
      { id: 'k5', title: '提交季度报告', status: 'queued', taskType: 'plan', dueAt: at('2026-12-18T10:00:00+08:00') },
      { id: 'k6', title: '整理年度复盘材料', status: 'queued', taskType: 'plan', dueAt: null },
    ],
    todayEvents: [{ id: 'v1', title: '睡觉', startAt: '2026-12-15T22:00:00+08:00', allDay: false }],
    weekEvents: [
      { id: 'v2', title: '和老婆吃饭', startAt: '2026-12-17T19:00:00+08:00', allDay: false },
      { id: 'v3', title: '妈妈生日', startAt: '2026-12-18T00:00:00+08:00', allDay: true },
      { id: 'v4', title: '客户方案评审会', startAt: '2026-12-17T10:00:00+08:00', allDay: false },
    ],
    eligibleUserFacts: [], pendingExtract: [], pendingHold: [], artifacts: [], projects: [], recentTopics: [],
  }, { now: NOW, limit: 50 });
  const all = r.items;
  const texts = all.map((i) => i.text);
  for (const bad of [/「买牛奶」.*时间线/, /「带豆包去洗澡」.*时间线/, /「倒垃圾」.*拆成/, /「车将」.*拆成/, /「和老婆吃饭」.*会前清单/, /「妈妈生日」.*会前清单/, /把今天的 1 项安排做成可视化页/]) {
    assert.ok(!texts.some((t) => bad.test(t)), bad + ' 不应出现: ' + JSON.stringify(texts));
  }
  assert.ok(texts.some((t) => /「提交季度报告」.*时间线/.test(t)), '要准备的事照出时间线: ' + JSON.stringify(texts));
  assert.ok(texts.some((t) => /「客户方案评审会」准备一份会前清单/.test(t)), '会议照出会前清单: ' + JSON.stringify(texts));
  assert.equal(S.suggestionValueGate({ template: 'task-breakdown', subjectTitle: '整理年度复盘材料' }).action, 'show');
  for (const [template, subjectTitle] of [['task-timeline', '买牛奶'], ['task-timeline', '带豆包去洗澡'], ['task-breakdown', '倒垃圾'], ['task-breakdown', '车将'], ['event-prep', '和老婆吃饭'], ['event-prep', '妈妈生日'], ['event-prep', '牙医复诊']]) {
    assert.equal(S.suggestionValueGate({ template, subjectTitle }).action, 'skip', template + ' ' + subjectTitle);
  }
  assert.equal(S.suggestionValueGate({ template: 'event-prep', subjectTitle: '客户方案评审会' }).action, 'show');
  assert.equal(S.suggestionValueGate({ template: 'today-visual', itemCount: 2 }).action, 'show');
  assert.equal(S.suggestionValueGate({ template: 'today-visual', itemCount: 1 }).action, 'skip');
  assert.ok(r.dropped.byValue >= 5, JSON.stringify(r.dropped));
});

test('审计 F9：宾语前置的交付请求照常交付；明说不要/做完了的不交付', () => {
  for (const t of ['今天的日报帮我写一下', '周报你帮我弄一下', '会议纪要整理一下', 'PPT帮我做出来']) {
    const p = plan(t);
    assert.equal(p.mode, 'deliver', t);
    assert.equal(p.artifact_allowed, true, t);
  }
  for (const t of ['我的周报不用写', '周报别写了', '日报写好了', '这份报告写得怎么样']) {
    assert.equal(plan(t).artifact_allowed, false, t);
  }
});

test('审计 F10：重复附件只在「上次真看过且没隔太久」时成立——上次没回复/隔了很久都按正常附件处理', async () => {
  const { REPEAT_WINDOW_MS } = await import('./application/chatFiles.js');
  const env = { STORE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'rp-f10-')) };
  const T0 = Date.parse('2026-12-17T05:00:00Z');
  const parse = async () => ({ ok: true, text: '米黄墙', format: 'image', mime: 'image/jpeg', bytes: 9 });
  const opts = (ms) => ({ env, nowMs: ms, parse, ocr: parse, upload: async () => ({ ok: false, code: 'off' }) });
  const img = Buffer.from('f10-image').toString('base64');
  const a = await addChatFile('rp-f10', { name: 'IMG_7.jpg', mime: 'image/jpeg', base64: img }, opts(T0));
  attachToTurn('rp-f10', [a.file.fileId], 'c10', { env, nowMs: T0 });
  // 隔了超过窗口再发同一张：不算重复
  const late = T0 + REPEAT_WINDOW_MS + 60_000;
  const b = await addChatFile('rp-f10', { name: 'IMG_7.jpg', mime: 'image/jpeg', base64: img }, opts(late));
  const bt = attachToTurn('rp-f10', [b.file.fileId], 'c10', { env, nowMs: late });
  assert.equal(chatFilesContext('rp-f10', 'c10', bt.files, { env, nowMs: late }).repeated, undefined, '隔太久不算重复');
  // 窗口内再发：服务层标重复，但上一次那条后面没有助手回复（失败/没回）→ 仍按正常附件看
  const soon = late + 60_000;
  const c = await addChatFile('rp-f10', { name: 'IMG_7.jpg', mime: 'image/jpeg', base64: img }, opts(soon));
  const ct = attachToTurn('rp-f10', [c.file.fileId], 'c10', { env, nowMs: soon });
  const ctx = chatFilesContext('rp-f10', 'c10', ct.files, { env, nowMs: soon });
  assert.equal(ctx.repeated, true);
  const marker = '〔附件：IMG_7.jpg · 图片 · 9 B〕';
  const failedBefore = reply([{ role: 'user', content: '帮我看看这份文件\n' + marker }, { role: 'user', content: '帮我看看这份文件\n' + marker }], { attachmentContext: ctx });
  assert.notEqual(failedBefore.responsePlan.flags.repeatAttachment, true, '上次没看成：这次是重试');
  const answered = reply(['帮我看看这份文件\n' + marker, '这张图是米黄墙。', '帮我看看这份文件\n' + marker], { attachmentContext: ctx });
  assert.equal(answered.responsePlan.flags.repeatAttachment, true, '上次真看过：简短说刚看过');
});

// ———————————————— 同类问题审计第三批（F8 / F12 / F13 / F15）————————————————
test('审计 F8：「做一份今天的出行攻略 / 做个今天的行程安排」是要一份内容，不建日程/任务；整理已有行程、提醒、真去旅游照旧', async () => {
  const { routeIntent, composerRoute } = await import('./intentRouter.js');
  for (const t of ['帮我做一份今天的出行攻略', '帮我做一份明天的旅游攻略', '帮我做个今天的行程安排', '出个三亚5日游攻略', '帮我做份旅行计划', '给我列个明天的行程表']) {
    const r = routeIntent(t);
    assert.equal(r.intent, 'document', t + ' → ' + r.reasonCode);
    assert.equal(composerRoute(t).route, 'chat', t + ' 输入框不出行动草案');
    assert.equal(plan(t).mode, 'deliver', t);
  }
  assert.equal(routeIntent('明天去杭州旅游').intent, 'event', '真去旅游仍建日程');
  assert.equal(routeIntent('提醒我明天看一下行程').intent, 'event', '显式提醒仍走提醒');
  assert.equal(routeIntent('帮我订明天的机票').intent, 'task', '订票仍是到点动作');
  for (const t of ['帮我看看攻略', '攻略做好了', '周末的攻略写好了吗', '帮我规划一下明天的行程', '明天的行程帮我排一下', '今天出行有什么安排']) {
    assert.notEqual(routeIntent(t).intent, 'document', t);
  }
});

test('审计 F12：省主语的愿望进待确认；「发我」是请求壳；长期偏好按 candidate 保留（不直写、不丢）', () => {
  for (const t of ['明年想换个房子', '最近想减肥', '明年想去日本玩', '今年打算学吉他']) {
    assert.deepEqual(RP.memoryActionOf(t), { action: 'candidate', reason: 'wish_or_plan' }, t);
  }
  for (const t of ['以后都用PDF', '以后回复简短点', '以后都用中文回答', '每次都给我发PDF']) {
    assert.deepEqual(RP.memoryActionOf(t), { action: 'candidate', reason: 'long_term_preference' }, t);
  }
  assert.equal(RP.memoryActionOf('发我邮箱吧').action, 'skip');
  for (const t of ['想吃火锅', '准备开会', '以后每天8点提醒我喝水', '以后回复简短点吗']) {
    assert.notEqual(RP.memoryActionOf(t).reason, 'long_term_preference', t);
    assert.notEqual(RP.memoryActionOf(t).reason, 'wish_or_plan', t);
  }
  assert.equal(RP.memoryActionOf('我喜欢法拉利').action, 'profile', '稳定自述照旧');
});

test('审计 F13：单条一次性口令在事实层也挡住（混在长句里时）；长期偏好与正常事实不误挡', () => {
  for (const t of ['用Word吧', '用PPT', '改成英文', '再来一版', '详细一点', '用中文', '就用这个', '不要了', '用户说用Word吧', '用户要求改成英文']) {
    assert.equal(isOneOffDirective(t), true, t);
  }
  for (const t of ['以后都用PDF', '用户以后都用PDF', '我用PPT做汇报', '用户喜欢用中文', '用户下周去上海']) {
    assert.equal(isOneOffDirective(t), false, t);
  }
  const { commit, pending } = splitForCommit([{ text: '用户要用Word' }, { text: '用Word吧' }, { text: '用户下周去上海出差' }], '做成word，另外我下周去上海出差');
  const kept = [...commit, ...pending].map((f) => f.text);
  assert.ok(!kept.includes('用Word吧'), JSON.stringify(kept));
  assert.ok(kept.includes('用户下周去上海出差'), JSON.stringify(kept));
});

test('审计 F15：交付轮给模型一句「不认识的词先问一句」引导；代码层不拦', () => {
  const p = plan('帮我做个车将的PPT');
  assert.equal(p.mode, 'deliver');
  assert.equal(p.artifact_allowed, true);
  assert.match(RP.planGuidance(p), /确实不认识、猜错就会做错的词[\s\S]*先只问这一个词是什么/);
  assert.doesNotMatch(RP.planGuidance(plan('我喜欢法拉利')), /猜错就会做错的词/);
});
