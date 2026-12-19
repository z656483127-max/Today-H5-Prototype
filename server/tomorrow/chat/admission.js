import { extractFacts } from '../memoryExtract.js';
import { addPending, extractRelations } from '../extractStore.js';
import { withoutKnownFacts } from '../memory/extractConfirmation.js';
import { candidatePipelineEnabled } from '../candidatePipeline.js';
// L3 模块经判定层入口（L2）取得模型调用能力——modelAccess 契约：读取模型经本模块，不得直连 L1 lib/llm。
import { complete } from '../judge/modelAccess.js';
import { createMemoryStore } from '../memory.js';
import { sideSemanticGate } from '../memory/sideSemanticGate.js';
import { mergeCandidates } from '../memory/mergeCandidates.js';
import { replaceableFacts, mightRestate, outdatedPrompt, parseOutdated, outdatedMaxOf } from '../memory/outdated.js';
import { needsGloss, glossPrompt, parseGloss } from '../memory/gloss.js';
import { maintenancePrompt, parseMaintenance } from '../memory/maintenance.js';
import { mentionsPerson, relationEdges, jobChangeSignal } from '../memory/relationExtract.js';
import { createRelationStore } from '../relationGraph.js';
import { shouldGlossHistory } from '../memory/episodes.js';
import { createMessageStore } from '../messageStore.js';
import { ensureSummary } from '../memory/summaryService.js';
import { roleComplete, roleConfig } from '../judge/roleModel.js';
import { MAX_LABELS_PER_CALL, MAX_REVIEWS_PER_CALL } from '../memory/steward.js';
import { untopicedFacts } from '../memory/topics.js';
import { explicitTabooIntent } from '../intentRouter.js';
// 任务卡 20261217-01：本轮记忆权限上限（ResponsePlan.memory_action，默认 skip）
import { memoryActionOf } from '../responsePlan.js';
import { detectStatementConflicts } from '../memory/conflictReconcile.js';
// 调度内核（AGENT-ROLES §6.3）：每轮后的记忆作业都经 runJob 进入——同一人记忆车道串行（维护 → 画像不并发写），统一开关/预算/超时/审计
import { runJob } from '../kernel/scheduler.js';
import { autoCommitEnabled, splitForCommit, noRecordTurn, AUTO_COMMIT_SOURCE, ONE_OFF_REQUEST, isJunkFact } from '../memory/autoCommit.js';
// G4 治理（2026-12-11）：按账号灰度的统一读法（全关/白名单/全开），不在这里直接读 env
import { flagEnabled } from '../contracts/flagRollout.js';

// ---- 记忆抽取结构化输出（2026-12-05 · DeepSeek 全家桶接入第一批）----
// 契约：deepseek-chat + output_schema 结构化。lib/llm 真路径发 response_format=json_object 并把 schema
// 拼进首条 system（官方未文档化顶层 output_schema 字段，本客户端不发明 wire 字段）；本端口对解析结果做
// 本地形状校验降级路径——extractFacts 结果始终是稳定 JSON（{memories:[...]}），模型偏离形状 → 显式 bad_shape
// （fail closed），由 extractFacts 既有逻辑回落规则模板并如实标注。模型档不在此覆盖：lib/llm 默认 chat 档。
export const MEMORY_OUTPUT_SCHEMA = Object.freeze({
  name: 'memory_extraction',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['memories'],
    properties: {
      memories: {
        type: 'array',
        maxItems: 5,
        items: {
          type: 'object',
          required: ['content'],
          properties: {
            content: { type: 'string', maxLength: 1000 },
            domain: { type: 'string' },
            kind: { type: 'string' },
            subject: { type: 'string' },
            evidence: { type: 'string' },
          },
        },
      },
    },
  },
});

// 判定（judgeMemoryWorth）与抽取（extractFactsWithModel）共用同一 request 签名（见 memoryExtract.js）：
// 只有抽取调用（system 含抽取提示的 "memories" 形状）挂 outputSchema；判定调用保持裸 json 请求原样，
// 不改变判定协议。返回形状与 server/ports/structuredModel.js 的 requestModelJson 对齐。
export function createStructuredExtractRequest({ transport = complete, schema = MEMORY_OUTPUT_SCHEMA, model } = {}) {
  return async function structuredExtractRequest({ messages, temperature, signal, mockMessage } = {}) {
    const system = Array.isArray(messages) && messages[0] && messages[0].role === 'system' ? String(messages[0].content || '') : '';
    const isExtraction = system.includes('"memories"');
    const reply = await transport({
      messages,
      json: true,
      temperature,
      signal,
      ...(isExtraction ? { outputSchema: schema } : {}),
      ...(model !== undefined ? { model } : {}),
    });
    if (!reply || reply.ok === false) {
      return { ok: false, code: reply?.code || 'provider_error', message: reply?.message || 'model failed' };
    }
    if (reply.mocked) return { ok: false, code: 'model_not_enabled', message: mockMessage };
    let value;
    try {
      value = JSON.parse(reply.content || '{}');
    } catch {
      return { ok: false, code: 'bad_json', message: '模型输出不是合法 JSON' };
    }
    if (!isExtraction) return { ok: true, value };
    // 本地形状校验降级路径（output_schema 客户端契约）：偏离即显式失败，不静默、不伪装成功。
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.memories)) {
      return { ok: false, code: 'bad_shape', message: '模型输出缺少候选清单（memories）' };
    }
    return { ok: true, value };
  };
}

// 候选抽取用记忆管家的「抽取」任务配置（judge/roleModel.js：flash 不思考，12-08 抽取测评选定）；每次调用时取配置，覆盖即时生效
const structuredExtractRequest = createStructuredExtractRequest({ transport: (opts) => roleComplete('memory_steward', process.env, { task: 'extract' })(opts) });

// The answer is already durable. Bound the independent candidate receipt even
// when an extraction provider ignores cancellation.
async function admitChatMemory({ text, actor, conversationId, turnId, observedAt, signal }) {
  const extractionSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  let onAbort;
  const interrupted = new Promise((resolve) => {
    onAbort = () => resolve({
      ok: false, code: signal.aborted ? 'extract.cancelled' : 'extract.timeout',
      reasonCode: signal.aborted ? 'client_aborted' : 'extract_timeout', message: '回复已保存，记忆抽取未完成，请重试',
    });
    if (extractionSignal.aborted) onAbort();
    else extractionSignal.addEventListener('abort', onAbort, { once: true });
  });

  // 记忆架构补强 #2：把已有的「关于他」正文当上下文，抽取时才能判「反复回来的目标」（反复提及这一路）。
  // 读失败不阻塞抽取（最多少判一次反复提及）。
  let priorTexts = [];
  try {
    const l = createMemoryStore().list({ actor, scope: 'global' });
    priorTexts = l.ok ? l.items.slice(-80).map((f) => f.text) : [];
  } catch { priorTexts = []; }
  try {
    const extracted = await Promise.race([
      extractFacts({ actor, text, priorTexts, turn: { requestId: turnId }, signal: extractionSignal }, structuredExtractRequest), interrupted,
    ]);
    if (!extracted?.ok) return extracted || { ok: false, code: 'extract.failed', message: '记忆抽取未完成' };
    if (extractionSignal.aborted) {
      return { ok: false, code: 'extract.cancelled', reasonCode: 'client_aborted', message: '记忆抽取已取消' };
    }
    const { mode, llmImplemented, note, fallbackCode, fallbackReason } = extracted;
    const metadata = { mode, llmImplemented, note, fallbackCode, fallbackReason };
    // 已在记忆里的说法不再进候选（NOOP），避免让用户反复确认已知的事
    const fresh = withoutKnownFacts(actor, extracted.facts).facts;
    // P0-B：确定性更正对账（零模型）——明确自述/更正即使模型没抽到，也按现有待确认契约给候选（带 conflictWith）。
    let corr = { facts: [] };
    try { corr = deterministicCorrectionCandidates({ actor, text, at: Date.parse(observedAt || '') || Date.now() }); } catch { corr = { facts: [] }; }
    const freshAll = [...(Array.isArray(fresh) ? fresh : [])];
    for (const cf of corr.facts || []) if (!freshAll.some((f) => f && String(f.text).replace(/\s+/g, '') === String(cf.text).replace(/\s+/g, ''))) freshAll.push(cf);
    if (!freshAll.length) {
      return { ok: true, added: 0, candidateAdmissions: [], ...metadata };
    }
    const saved = addPending(actor, freshAll.map(f=>({...f,requiresConfirmation:true})), { originText: text, originId: JSON.stringify([conversationId, turnId]), observedAt,
      ...(conversationId ? { conversationId } : {}), ...(turnId ? { turnId, messageId: 'user-' + turnId } : {}) });
    // 关系自动抽取（P1 修复 2026-12-03：此前只在手动 POST /extract 触发，对话链路没接）：
    // 对话里出现「我爸/王总/客户」→ 落关系图；失败不影响记忆候选。
    let relationAdds = 0;
    try { relationAdds = ((await extractRelations(actor, text)) || {}).added || 0; } catch (_) { relationAdds = 0; }
    return { ...saved, relationAdds, ...metadata };
  } catch {
    return { ok: false, code: 'extract.failed', reasonCode: 'extract_failed', message: '回复已保存，记忆候选未保存，请重试' };
  } finally {
    extractionSignal.removeEventListener('abort', onAbort);
  }
}

// M1 事实层（cc 2026-12-08）：他这句话让哪些旧记忆不再是现状 → 失效不删除（见 memory/outdated.js）。
// 独立于候选抽取（抽取失败也照做），失败只少一次对账、不影响回复。TOMORROW_MEMORY_SUPERSEDE=0 关闭。
export async function reconcileStatement({ actor, text, at = Date.now(), signal, env = process.env, transport = roleComplete('memory_steward', process.env, { task: 'maintain' }), store = createMemoryStore() } = {}) {
  if (env.TOMORROW_MEMORY_SUPERSEDE === '0' || !mightRestate(text)) return { ok: true, superseded: [] };
  const listed = store.list({ actor, scope: 'global' });
  const said = String(text).replace(/\s+/g, '');
  const facts = replaceableFacts(listed.ok ? listed.items : [], at).filter((f) => !said.includes(String(f.text).replace(/\s+/g, '')));
  if (!facts.length) return { ok: true, superseded: [] };
  const reply = await transport({ messages: outdatedPrompt(facts, text), json: true, temperature: 0, signal });
  if (reply && reply.mocked) return { ok: true, superseded: [], skipped: 'model_not_enabled' }; // 没开真模型：不对账（规则槽照旧降级）
  if (!reply || reply.ok === false) return { ok: false, code: reply?.code || 'model_unavailable' };
  let value; try { value = JSON.parse(reply.content || '{}'); } catch { return { ok: false, code: 'bad_json' }; }
  const items = parseOutdated(value, facts, { max: outdatedMaxOf(env) });
  return items.length ? store.supersedeByStatement(actor, items, { text, at }) : { ok: true, superseded: [] };
}

// M2 检索注：结合他最近 3 天说的几句，给这句写一行索引用的注（只进情景记忆索引，见 memory/gloss.js）
const GLOSS_CONTEXT_MS = 3 * 864e5;
// 某句话之前 3 天内（至多 8 句）他说过的话，作写注的上下文
function glossContext(all, item) {
  const at = Date.parse(item.ts);
  return all.filter((e) => e !== item && e.text !== item.text && Date.parse(e.ts) <= at && at - Date.parse(e.ts) <= GLOSS_CONTEXT_MS)
    .slice(0, 8).reverse();
}
async function writeGloss({ actor, item, all, signal, transport, messages }) {
  const reply = await transport({ messages: glossPrompt(glossContext(all, item), item.text), json: true, temperature: 0, signal });
  if (reply && reply.mocked) return { ok: true, skipped: 'model_not_enabled' };
  if (!reply || reply.ok === false) return { ok: false, code: reply?.code || 'model_unavailable' };
  let value; try { value = JSON.parse(reply.content || '{}'); } catch { return { ok: false, code: 'bad_json' }; }
  const gloss = parseGloss(value);
  if (!gloss) return { ok: true, skipped: 'empty' };
  return messages.setGloss({ actor, conversationId: item.conversationId || 'main', text: item.text, gloss });
}
// 补注：历史刚跨过阈值时，之前的原话都没有注。每轮顺带补至多 N 句（新的优先），直到补完——成本有界、不另起作业。
export function glossBackfillPerTurn(env = process.env) {
  const n = Number(env.TOMORROW_MEMORY_GLOSS_BACKFILL);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), 20) : 1; // A2：默认每轮补 1 句（原 3），控成本
}

export async function glossUtterance({ actor, text, conversationId, at = Date.now(), signal, env = process.env, transport = roleComplete('memory_steward', process.env, { task: 'maintain' }), messages = createMessageStore() } = {}) {
  if (env.TOMORROW_MEMORY_GLOSS === '0') return { ok: true, skipped: 'not_needed' };
  // 原话总量没到写注门槛时，情景记忆整段给模型、不走检索，注用不上：不花这次调用（轻度用户零成本）。
  // 门槛见 memory/episodes.js glossGateChars：默认 3000 字（inf INF-01 修复：原 30000 字在真实历史 3888 字下永远达不到，
  // gloss 恒 0 → 检索档/memory_search 的索引增强是死的）；到门槛就逐句预热，跨进检索档时索引里已有注。
  const all = messages.userEpisodes({ actor, limit: 5000 });
  if (!shouldGlossHistory(all, env)) return { ok: true, skipped: 'small_history' };
  const own = needsGloss(text) ? all.find((e) => e.text === text && !e.gloss && (e.conversationId || 'main') === (conversationId || 'main')) : null;
  const first = own ? await writeGloss({ actor, item: { ...own, ts: own.ts || new Date(at).toISOString() }, all, signal, transport, messages }) : { ok: true, skipped: 'not_needed' };
  if (first.ok === false) return first;
  let backfilled = 0;
  for (const item of all.filter((e) => e !== own && !e.gloss && needsGloss(e.text)).slice(0, glossBackfillPerTurn(env))) {
    const r = await writeGloss({ actor, item, all, signal, transport, messages });
    if (r.ok === false) break;
    if (r.updated) backfilled++;
  }
  return { ...first, backfilled };
}

// A2 合并（cc 2026-12-08，v3 方案）：作废判断 + 检索注 一次调用。两件都不需要 → 0 次调用；
// 只需其一也走同一个提示词（同一套规则）。补注仍按 glossBackfillPerTurn 单独小调用（默认每轮 1 句）。
// TOMORROW_MEMORY_POSTTURN_MERGED=0 → 退回原来的两次独立调用（reconcileStatement + glossUtterance）。
export async function maintainMemory({ actor, text, conversationId, at = Date.now(), trivialTurn = false, signal, env = process.env, transport = roleComplete('memory_steward', process.env, { task: 'maintain' }), store = createMemoryStore(), messages = createMessageStore(), relations = null } = {}) {
  /* 审计 F14：本轮被记忆门判成问候/应答、一次性口令或明说别记（trivialTurn）时，这句话不拿去判「旧事实是否过时」、
     也不抽关系——「算了吧」「好的」「做成pdf吧」不是对他现状的新陈述。与这句话无关的维护（敏感度标注/槽位复核/合并/主题/补注）照旧。 */
  const listed = trivialTurn || env.TOMORROW_MEMORY_SUPERSEDE === '0' || !mightRestate(text) ? null : store.list({ actor, scope: 'global' });
  const said = String(text).replace(/\s+/g, '');
  const facts = listed && listed.ok ? replaceableFacts(listed.items, at).filter((f) => !said.includes(String(f.text).replace(/\s+/g, ''))) : [];
  const wantOutdated = facts.length > 0;
  let all = [];
  let own = null;
  if (env.TOMORROW_MEMORY_GLOSS !== '0') {
    all = messages.userEpisodes({ actor, limit: 5000 });
    // 同一门槛口径（min(全量档一半, 预热 3000 字)）：到门槛才把检索注算进这次合并调用（inf INF-01）
    const big = shouldGlossHistory(all, env);
    if (!big) all = [];
    else if (needsGloss(text)) own = all.find((e) => e.text === text && !e.gloss && (e.conversationId || 'main') === (conversationId || 'main')) || null;
  }
  const wantGloss = !!own;
  // P1 记忆管家：没标敏感度的条目、规则槽位刚判失效还没复核的，并进同一次调用（TOMORROW_MEMORY_STEWARD=0 关）
  const steward = env.TOMORROW_MEMORY_STEWARD !== '0';
  const labelFacts = steward ? unlabeledFacts(store, actor, at) : [];
  const reviews = steward ? store.slotSupersedesToReview(actor, { limit: MAX_REVIEWS_PER_CALL }) : [];
  // 记忆成熟度 #3：没归主题的条目顺带归类 + 判目标（TOMORROW_MEMORY_TOPICS=1，默认关）
  // G4：读法走统一灰度口（白名单账号可单独开；不配 TOMORROW_FLAG_ROLLOUT 时等价于 env === '1'）
  let topicFacts = [];
  if (steward && flagEnabled('TOMORROW_MEMORY_TOPICS', { env, actor })) {
    try { const snap = store.profileSnapshot(actor); topicFacts = snap.ok ? untopicedFacts(snap.state.facts.filter((f) => (f.subject || 'self') === 'self'), { now: at }) : []; } catch { topicFacts = []; }
  }
  // B3 图谱自动生长：提到身边的人才在同一次调用里顺带抽关系（TOMORROW_RELATION_EXTRACT=1，默认关）
  const wantRelations = !trivialTurn && env.TOMORROW_RELATION_EXTRACT === '1' && mentionsPerson(text);
  // 记忆整理第二层：说法不同、意思可能一样的几对（规则挑候选、模型判；判过「不是」的不再问）。TOMORROW_MEMORY_MERGE=0 关
  let mergePairs = [];
  if (steward && env.TOMORROW_MEMORY_MERGE !== '0') {
    try {
      const own = store.list({ actor, scope: 'global' });
      const pool = own && own.ok ? own.items.filter((f) => ['fact', 'goal', undefined, null].includes(f.type) && (f.subject || 'self') === 'self' && f.certainty !== 'denied') : [];
      mergePairs = mergeCandidates(pool);
    } catch { mergePairs = []; }
  }
  const out = { ok: true, calls: 0, superseded: [], glossed: false, backfilled: 0, labeled: 0, restored: [], related: 0, merged: 0 };
  // L2 关系时效：跳槽/离职信号 → 旧「同事」边转 ended（前同事）。与模型是否抽到关系无关——
  // 「我跳槽到网易了」本身不提人名，但仍要写旧同事关系的失效（这条是模型维护入口的降级路径，规则入口见 extractStore）。
  // 不跟 TOMORROW_RELATION_EXTRACT 同闸是有意的：失效只让旧数据更准（开关开过时写下的同事边，关掉后也该能转前同事），
  // 见 relation-temporal.test「跳槽句即使不调模型也写旧同事边失效」（cc 12-09 复核时误加过闸，被该测试拦下后撤回）。
  if (jobChangeSignal(text)) {
    try { (relations || createRelationStore()).markFormerColleagues(actor, { at }); } catch (_) { /* 失效写入失败不阻塞记忆维护 */ }
  }
  if (wantOutdated || wantGloss || wantRelations || labelFacts.length || reviews.length || mergePairs.length || topicFacts.length) {
    const recent = wantGloss ? glossContext(all, { ...own, ts: own.ts || new Date(at).toISOString() }) : [];
    out.calls++;
    const reply = await transport({ messages: maintenancePrompt({ facts, recent, text, wantOutdated, wantGloss, wantRelations, labelFacts, reviews, mergePairs, topicFacts }), json: true, temperature: 0, signal });
    if (reply && reply.mocked) return { ...out, skipped: 'model_not_enabled' };
    if (!reply || reply.ok === false) return { ...out, ok: false, code: reply?.code || 'model_unavailable' };
    let value; try { value = JSON.parse(reply.content || '{}'); } catch { return { ...out, ok: false, code: 'bad_json' }; }
    const parsed = parseMaintenance(value, facts, { labelFacts, reviews, maxOutdated: outdatedMaxOf(env), mergePairs, topicFacts });
    if (parsed.topics.length) { const r = store.labelTopics(actor, parsed.topics, { writer: 'steward' }); if (r.ok) out.topics = r.labeled.length; }
    if (parsed.merge.length) { const r = store.mergeChosen(actor, parsed.merge, { at }); if (r.ok) out.merged = r.merged.length; }
    if (parsed.labels.length) { const r = store.labelSensitivity(actor, parsed.labels, { writer: 'steward' }); if (r.ok) out.labeled = r.labeled.length; }
    if (parsed.review.length) { const r = store.reviewSlotSupersedes(actor, parsed.review, { writer: 'steward' }); if (r.ok) out.restored = r.restored; }
    if (wantOutdated && parsed.outdated.length) {
      const r = store.supersedeByStatement(actor, parsed.outdated, { text, at });
      if (r.ok) out.superseded = r.superseded;
    }
    if (wantRelations && parsed.relations.length) {
      const rs = relations || createRelationStore();
      // at=这句话的时间：边的 validFrom 记消息事件时间（与写入时间 updatedAt 分开，G-06）。
      for (const e of relationEdges(parsed.relations)) if (rs.upsert(actor, { ...e, at }).ok) out.related++;
    }
    if (wantGloss && parsed.gloss) out.glossed = !!messages.setGloss({ actor, conversationId: own.conversationId || 'main', text, gloss: parsed.gloss }).updated;
  }
  if (all.length) {
    for (const item of all.filter((e) => e !== own && !e.gloss && needsGloss(e.text)).slice(0, glossBackfillPerTurn(env))) {
      out.calls++;
      const r = await writeGloss({ actor, item, all, signal, transport, messages });
      if (r.ok === false) break;
      if (r.updated) out.backfilled++;
    }
  }
  return out;
}

// 还没标敏感度（或正文改过）的生效条目：全局 + 主题，事实与禁忌都标（禁忌本身也可能是高敏），最近的优先
function unlabeledFacts(store, actor, at) {
  try {
    const snap = store.profileSnapshot(actor);
    if (!snap.ok) return [];
    return snap.state.facts.filter((f) => (f.expiresAt == null || f.expiresAt > at) && f.certainty !== 'denied' &&
      !(typeof f.sensitivity === 'string' && f.sensitivityText === f.text))
      .slice(-MAX_LABELS_PER_CALL);
  } catch { return []; }
}

const stewardTimeout = () => roleConfig('memory_steward', process.env, { task: 'maintain' }).timeoutMs;

// 审计 F14：这几类被跳过的轮次不是对现状的陈述，不参与「旧事实是否过时」判断
const TRIVIAL_TURN_REASONS = new Set(['empty', 'greeting_or_ack', 'one_off_directive', 'user_said_do_not_record']);

function maintainInBackground(args) {
  runJob('memory.maintain', { actor: args.actor, key: (args.conversationId || 'main') + ':' + args.at, trigger: 'turn', timeoutMs: stewardTimeout() },
    (signal) => maintainMemory({ ...args, signal })).then((r) => {
    if (r && r.ok === false) console.warn('[chat] memory maintenance unavailable:', r.code);
  }).catch(() => {}).finally(() => pregenSummary(args.actor));
}

// B4（对齐 Today：画像后台预先写好）：每轮记忆维护后检查画像——事实变了（作废 / 有新记的且距上次超过 10 分钟）就后台重写，
// 下一轮聊天直接内联新鲜的画像，不必等他打开记忆页。没有可写的事实、画像还新鲜时不调模型（ensureSummary 自带单飞与退避；
// 重写本身经内核 memory.profile 作业，与本人的记忆维护同车道串行）。
function pregenSummary(actor) {
  try { ensureSummary(actor, { trigger: 'turn' }); } catch (_) { /* 画像只是加速项，失败不影响对话 */ }
}

function glossInBackground(args) {
  runJob('memory.gloss', { actor: args.actor, trigger: 'turn', timeoutMs: stewardTimeout() },
    (signal) => glossUtterance({ ...args, signal })).then((r) => {
    if (r && r.ok === false) console.warn('[chat] episode gloss unavailable:', r.code);
  }).catch(() => {});
}

function reconcileInBackground(args) {
  runJob('memory.reconcile', { actor: args.actor, trigger: 'turn', timeoutMs: stewardTimeout() },
    (signal) => reconcileStatement({ ...args, signal })).then((r) => {
    if (r && r.ok === false) console.warn('[chat] memory reconcile unavailable:', r.code);
  }).catch(() => {}).finally(() => pregenSummary(args.actor));
}

// P0-1 写侧来源（R7.1，additive）：本轮真实会话/消息/轮次上下文；user 消息 id 由 openChatTurn 固定为 user-<turnId>。
// 只有真实存在的上下文才写入；无 turnId 就不写 messageId/turnId（不编造）。
function turnFactSource(origin, { conversationId = null, turnId = null } = {}) {
  return {
    origin,
    ...(typeof conversationId === 'string' && conversationId.trim() ? { conversationId: conversationId.trim().slice(0, 100) } : {}),
    ...(typeof turnId === 'string' && turnId.trim() ? { turnId: turnId.trim().slice(0, 100), messageId: ('user-' + turnId.trim()).slice(0, 120) } : {}),
  };
}

// 2026-12-19 记忆口径 A（用户拍板，回到 12-14「自动记忆，用户只负责改/删」）：直写模式下一轮抽出的事实怎么分「直写 / 待确认」。
//   - 逐条先过 splitForCommit（autoCommitEligible：他说的 stated、非敏感、非推断、非问句、非一次性事件才直写，其余待确认）；
//   - 调用方明确要求复核（requireReview），或整轮是「长期偏好口令 / 提问里带的自述」→ 整轮待确认；
//   - 愿望/打算轮（「我想换辆车我喜欢法拉利」）逐条看原话锚点：锚点自己就是稳定自述（「我喜欢法拉利」）才直写，愿望那条待确认；
//   - 拿不准的自述（「我搬到杭州了」「我在上海工作」）不再整轮压进待确认，逐条交给上面的口径。
// 此前（12-16 起）聊天入口对非「记住…」句一律 requireReview，普通自述全部积压在待确认、从不进长期记忆。
const TURN_REVIEW_REASONS = new Set(['long_term_preference', 'question_with_self_info']);
function factAnchoredToStableSelf(fact) {
  const evidence = String(fact && fact.evidence || '').trim();
  if (!evidence) return false;
  try { return memoryActionOf(evidence).action === 'profile'; } catch { return false; }
}
export function partitionTurnFacts(facts, text, { requireReview = false } = {}) {
  if (noRecordTurn(text)) return { commit: [], pending: [] };
  const { commit, pending } = splitForCommit(facts, text);
  const gate = memoryActionOf(text);
  if (requireReview || (gate.action === 'candidate' && TURN_REVIEW_REASONS.has(gate.reason))) {
    pending.push(...commit.splice(0));
  } else if (gate.action === 'candidate' && gate.reason === 'wish_or_plan') {
    for (let i = commit.length - 1; i >= 0; i -= 1) {
      if (!factAnchoredToStableSelf(commit[i])) pending.unshift(...commit.splice(i, 1));
    }
  }
  return { commit, pending };
}

// 2026-12-19（收敛 T1 / B12）：省略主语的更正（「说错了，是杭州」「不对，是周四开始」）单看这一句判不出是关于他自己，
// 记忆门会判 skip；但同一轮的记忆维护会据此把旧事实判过时 → 旧值删了、新值没写，长期记忆里这一项变空。
// 只在「句首是更正口吻」且「本会话上一句用户原话本身是关于他自己的事」时，把这一轮当更正处理：抽取时带上上一句原话。
const CORRECTION_HEAD_RE = /^(?:不对|不是|说错了?|记错了?|搞错了?|更正(?:一下)?|改口|口误)[，,。！!：:\s]*/u;
function previousUserText(actor, conversationId, text) {
  try {
    const listed = createMessageStore().list({ actor, conversationId: conversationId || 'main', limit: 20 });
    const users = listed && listed.ok ? (listed.items || []).filter((m) => m && m.role === 'user' && typeof m.text === 'string') : [];
    let i = users.length - 1;
    if (i >= 0 && users[i].text.trim() === String(text || '').trim()) i -= 1;
    return i >= 0 ? users[i].text.trim() : '';
  } catch { return ''; }
}
// 更正轮抽出的事实：新值（「说错了，是杭州」里的「杭州」）就是他原话里说的 → 按「他说的」算，不因模型标了 guess 进待确认
// （验收 E07 1/3：旧值被维护判过时删掉、新值却进了待确认，长期记忆里又变空）。只认新值字面出现在更正原话里的那条。
export function correctionStated(fact, correctionText) {
  if (!fact || typeof fact !== 'object' || fact.certainty === 'stated') return fact;
  const value = String(correctionText || '').replace(CORRECTION_HEAD_RE, '').replace(/^(?:是|应该是|其实是)/u, '').replace(/[，,。.！!？?\s]/gu, '');
  if (value.length < 2 || value.length > 20) return fact;
  return String(fact.text || '').includes(value) ? { ...fact, certainty: 'stated' } : fact;
}

export function correctionContext({ actor, conversationId, text, memoryGate, previous = null } = {}) {
  if (!memoryGate || memoryGate.action !== 'skip' || memoryGate.reason !== 'not_about_user') return null;
  if (!CORRECTION_HEAD_RE.test(String(text || '').trim())) return null;
  const prev = previous != null ? String(previous).trim() : previousUserText(actor, conversationId, text);
  if (!prev || prev.length > 200 || memoryActionOf(prev).action === 'skip') return null;
  return { gate: { action: 'candidate', reason: 'correction' }, extractionText: '（他上一句：' + prev + '）\n他更正：' + String(text).trim() };
}

// Candidate admissions carry a stable origin and may be retried after replay.
export function storeCompletedTurnMemory({ actor, requireReview = false, text, conversationId, turnId, observedAt, signal, replay, assistantText = '' }) {
  const autoSource = turnFactSource('auto_commit', { conversationId, turnId });
  // 2026-12-14 工作闭环：显式禁忌（「别再提X」）已由本轮主控确定性自动生效（workActions.applyExplicitTaboo：
  // 记忆 taboo + 屏蔽规则），不再走候选抽取/待确认队列（否则队列里会堆 explicit taboo）。只跳过这一句，其余抽取不变。
  if (explicitTabooIntent(text)) {
    return { ok: true, via: 'explicit_taboo', skipped: true };
  }
  /* 任务卡 20261217-01 记忆质量门（代码层）：先判本轮 memory_action，默认 skip。
     skip（问候/应答、「做成pdf吧/自己看/默认都」这类一次性口令、没说自己的事的请求/提问、明说别记）→ 不抽取、不直写、不进待确认、侧聊也不写；
     candidate（愿望/打算、提问里带了自己的事、拿不准的自述）→ 可以抽；哪些直写、哪些待确认见 partitionTurnFacts（12-19 口径 A）；
     profile（明说「记住」、稳定自述）→ 照旧（逐条仍过 autoCommitEligible）。不删除/不改动任何已有记忆。 */
  let memoryGate = memoryActionOf(text);
  const correction = correctionContext({ actor, conversationId, text, memoryGate });
  if (correction) memoryGate = correction.gate;
  const extractionText = correction ? correction.extractionText : text;
  const trivialTurn = memoryGate.action === 'skip' && TRIVIAL_TURN_REASONS.has(memoryGate.reason);
  // 2026-12-12 侧聊→主对话（加性：开关关完全不变）：侧聊里用户说的话写一条带 source=side:<id> 的记忆，
  // 主对话注入按 source 过滤后带出来（见 memory/inject.js 的 sideSummaries 段）。
  // 放在函数最前面：候选管线（admitChatMemory）与 legacy 分支都要覆盖，且不受「是否事实」提前 return 影响。
  if (process.env.TOMORROW_SIDE_MEMORY === '1' && conversationId && conversationId !== 'main' && memoryGate.action !== 'skip') {
    // 2026-12-14 产品修复（对照 Today）：记忆里只放"你说的话"，不把助手回复拼进去。
    // 之前存成「原话 → 回复」整段，记忆页出现长条污染（如「记住：女儿生日… → 记住了…要提醒吗？」）。
    const sideText = String(text || '').trim().slice(0, 120);
    // 2026-12-12 语义闸（A 方案）：侧聊只沉淀"用户陈述的事实/结论"。
    // 问句、助手"没听你提过/没有记录"类错误回复一律跳过——否则注入后模型看到"问句"更困惑。
    if (!sideSemanticGate(sideText) || isJunkFact(sideText)) {
      // 可观测：跳过原因能回溯（cc 式：静默 = 永远不知道坏了）；日志不带他的原话，只记长度（数据安全核对 2026-12-19）
      try { console.warn('[chat] memory.side_skip:', JSON.stringify({ conversationId, reason: 'semantic_gate', chars: String(sideText).length })); } catch (_) { /* logging 失败不影响 */ }
    } else {
      try {
        const saved = createMemoryStore().saveAs('chat', actor, {
          text: sideText,
          scope: 'global',
          certainty: 'stated',
          type: 'fact',
          source: 'side:' + conversationId,
          provenance: 'user_statement',
          origin: 'user_statement', sourceKind: 'side_chat',
          ...(typeof conversationId === 'string' && conversationId.trim() ? { conversationId: conversationId.trim().slice(0, 100) } : {}),
          ...(typeof turnId === 'string' && turnId.trim() ? { turnId: turnId.trim().slice(0, 100), messageId: ('user-' + turnId.trim()).slice(0, 120) } : {}),
        });
        // fail-closed：saveAs 可能返回 {ok:false} 而不抛异常（权限拒绝/存储降级）——必须可观测，不能假写入
        if (!saved || saved.ok === false) {
          try { console.warn('[chat] memory.side_write_failed:', JSON.stringify({ conversationId, reason: String((saved && (saved.code || saved.reasonCode)) || 'saveAs_not_ok').slice(0, 120) })); } catch (_) { /* logging 失败不影响 */ }
        }
      } catch (e) {
        // 可观测：写失败留事件（不静默吞错）
        try { console.warn('[chat] memory.side_write_failed:', JSON.stringify({ conversationId, reason: String(e && e.message || e).slice(0, 120) })); } catch (_) { /* logging 失败不影响 */ }
      }
    }
  }
  if (!replay) {
    const at = Date.parse(observedAt || '') || Date.now();
    if (process.env.TOMORROW_MEMORY_POSTTURN_MERGED === '0') {
      if (!trivialTurn) reconcileInBackground({ actor, text, at });
      glossInBackground({ actor, text, conversationId, at });
    } else {
      maintainInBackground({ actor, text, conversationId, at, trivialTurn });
    }
  }
  if (memoryGate.action === 'skip') {
    if (candidatePipelineEnabled()) return Promise.resolve({ ok: true, added: 0, candidateAdmissions: [], memoryAction: 'skip', memoryGateReason: memoryGate.reason });
    if (!replay && autoCommitEnabled()) return Promise.resolve({ ok: true, via: 'auto', committed: [], pendingAdded: 0, memoryAction: 'skip', memoryGateReason: memoryGate.reason });
    return null;
  }
  if (candidatePipelineEnabled()) {
    // 候选抽取：即时车道（回复已存，调用方在等回执），内核只管开关/预算/审计；admitChatMemory 自带 5 秒上限与取消
    return runJob('memory.extract', { actor, key: turnId ? 'turn:' + turnId : null, trigger: replay ? 'replay' : 'turn', timeoutMs: 10000 },
      () => admitChatMemory({ actor, text, conversationId, turnId, observedAt, signal }));
  }
  if (!replay) {
    // The legacy queue runs in the background and only receives new answers.
    // 关系抽取（legacy 分支，fire-and-forget；与候选管线并行）
    try { extractRelations(actor, text).catch(() => {}); } catch (_) {}
    const autoCommit = autoCommitEnabled();
    const job = runJob('memory.extract', { actor, trigger: 'turn.legacy', timeoutMs: 30000 },
      () => extractFacts({ actor, text: extractionText }, structuredExtractRequest)).then((extracted) => {
      if (extracted?.ok === false) console.warn('[chat] memory extraction unavailable:', extracted.code);
      const fresh = extracted?.ok ? withoutKnownFacts(actor, extracted.facts).facts : [];
      // P0-B：确定性更正对账（零模型）——「我搬到杭州了/不是西安了」「不对，我喜欢的是拿铁」等明确自述，即使模型没抽到也落候选/直写。
      let corr = { facts: [] };
      try { corr = deterministicCorrectionCandidates({ actor, text, at }); } catch { corr = { facts: [] }; }
      const corrFacts = corr.facts || [];
      const freshAll = correction ? fresh.map((f) => correctionStated(f, text)) : [...fresh];
      for (const cf of corrFacts) if (!freshAll.some((f) => f && String(f.text).replace(/\s+/g, '') === String(cf.text).replace(/\s+/g, ''))) freshAll.push(cf);
      // 直写（TOMORROW_MEMORY_AUTO_COMMIT=1）：他亲口说的当场记、回执「记忆已更新」；推断/禁忌/问句仍进待确认
      const { commit, pending } = autoCommit ? partitionTurnFacts(freshAll, text, { requireReview }) : { commit: [], pending: freshAll };
      const committed = commit.length ? commitStated(actor, commit, { source: autoSource }) : [];
      // 直写更正：带 conflictWith 的旧冲突事实失效（居住地槽位已自动 supersede 的会跳过——幂等、不删历史）。
      if (committed.length && corrFacts.length) {
        try {
          const mem = createMemoryStore();
          for (const cf of corrFacts) {
            if (!cf || !commit.some((c) => String(c.text).trim() === String(cf.text).trim())) continue;
            const ids = Array.isArray(cf.conflictWith) ? cf.conflictWith : [];
            if (ids.length) mem.supersedeByStatement(actor, ids.map((factId) => ({ factId, reason: '新说法更正（' + (cf.topic || '同域') + '）' })), { text, at });
          }
        } catch { /* 对账失败不影响直写结果 */ }
      }
      // 记忆整理：刚写进来的和旧条目说的是同一件事 → 合并成一条（确定性、零模型调用；失效不删除，记忆页可撤回）
      if (committed.length && process.env.TOMORROW_MEMORY_MERGE !== '0') { try { createMemoryStore().mergeDuplicates(actor, { oneOff: ONE_OFF_REQUEST }); } catch { /* 整理失败不影响写入 */ } }
      if (pending.length) {
        const saved = addPending(actor, pending.map(f=>({...f,requiresConfirmation:true})), { originText: text, ...(conversationId ? { conversationId } : {}), ...(turnId ? { turnId, messageId: 'user-' + turnId } : {}) });
        if (!saved.ok) console.warn('[chat] extract queue unavailable:', saved.code);
      }
      return { ok: true, via: 'auto', committed, pendingAdded: pending.length };
    }).catch(() => ({ ok: false, code: 'extract.failed', committed: [] }));
    // 直写时回复流等一小会儿（抽取 p50≈0.9s）好在本轮气泡下出回执；超时不丢——照样写进记忆，只是这轮不出回执
    if (autoCommit) {
      return Promise.race([job, new Promise((resolve) => {
        const t = setTimeout(() => resolve({ ok: true, via: 'auto', committed: [], late: true }), autoCommitWaitMs());
        if (typeof t.unref === 'function') t.unref();
      })]);
    }
  }
  return null;
}

function autoCommitWaitMs() {
  const n = Number(process.env.TOMORROW_MEMORY_AUTO_COMMIT_WAIT_MS);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 20000) : 6000;
}

// P0-B 确定性更正对账（零模型，调用方按 autoCommit 决定直写/待确认）：明确自述 vs 现有 active 事实按时间线比对；
// 只有新说法更新（at >= 事实时间）且值不同才产出候选；旧原话不覆盖新事实（newer:false 不入候选、不改事实）。
// 候选带 conflictWith（旧事实 factId 列表）：居住地确认入库时由既有城市槽自动 supersede；口味等无槽位域由确认/直写路径显式失效旧事实。
export function deterministicCorrectionCandidates({ actor, text, at = Date.now(), store = null, env = process.env } = {}) {
  if (env.TOMORROW_MEMORY_CONFLICT === '0') return { facts: [], conflicts: [] };
  try {
    const mem = store || createMemoryStore();
    const listed = mem.list({ actor, scope: 'global' });
    if (!listed || !listed.ok) return { facts: [], conflicts: [] };
    const res = detectStatementConflicts(listed.items || [], text, { at, now: at });
    const newer = res.conflicts.filter((c) => c.newer);
    if (!newer.length) return { facts: [], conflicts: res.conflicts, action: res.action || 'none' };
    const facts = [];
    for (const domain of [...new Set(newer.map((c) => c.domain))]) {
      const ds = newer.filter((c) => c.domain === domain);
      const value = ds[0].newValue;
      const conflictWith = [...new Set(ds.map((c) => c.factId))];
      if (domain === 'residence') facts.push({ text: '我搬到' + value + '了', type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', topic: '居住生活', conflictWith, correction: true });
      else if (domain === 'coffee') facts.push({ text: '我喜欢喝' + value, type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', topic: '饮食', conflictWith, correction: true });
    }
    return { facts, conflicts: newer, action: 'update_or_candidate' };
  } catch { return { facts: [], conflicts: [] }; }
}

// 他亲口说的事实直写记忆（与明说「记住」同一来源标签与槽位对账口径，见 application/explicitMemory.js）
export function commitStated(actor, facts, { store = null, source = null } = {}) {
  const out = [];
  let mem;
  try { mem = store || createMemoryStore(); } catch { return out; }
  // P0-1 写侧来源（R7.1，additive）：直写时把真实上下文（origin/conversationId/messageId/turnId/sourceKind）随事实落盘。
  const src = source && typeof source === 'object' && !Array.isArray(source) ? source : {};
  const pick = (key, max) => (typeof src[key] === 'string' && src[key].trim() ? { [key]: src[key].trim().slice(0, max) } : {});
  const sourceFields = { ...pick('origin', 60), ...pick('conversationId', 100), ...pick('messageId', 120), ...pick('turnId', 100), ...pick('sourceKind', 40) };
  let beforeText = new Map();
  try { beforeText = new Map((mem.list({ actor, scope: 'global' }).items || []).map((f) => [f.factId, f.text])); } catch {}
  for (const f of facts) {
    try {
      const saved = mem.saveAs('chat', actor, { text: String(f.text).trim(), scope: f.scope || 'global', certainty: 'stated', source: AUTO_COMMIT_SOURCE,
        ...sourceFields,
        ...(['self', 'other'].includes(f.subject) ? { subject: f.subject } : {}), ...(typeof f.domain === 'string' && f.domain ? { domain: f.domain } : {}),
         // 记忆架构补强 #1/#2：直写也要带上主题与目标类（此前只带 domain，直写会把抽取时的归类丢掉）
         ...(f.type === 'goal' ? { type: 'goal' } : {}), ...(typeof f.topic === 'string' && f.topic ? { topic: f.topic } : {}),
         ...(f.goal === true ? { goal: true } : {}), ...(typeof f.goalReason === 'string' && f.goalReason ? { goalReason: f.goalReason } : {}),
         // P0-2 时间归一：抽取候选上的 timeContext/timeUnconfirmed 直写时也带上（时间没定死的候选已降 inferred，不会走到这里）
         ...(f.timeContext ? { timeContext: f.timeContext } : {}), ...(f.timeUnconfirmed ? { timeUnconfirmed: true } : {}),
         // S3：更正候选带着它要顶掉的旧事实 → 同一事务里一起失效（不再写完新值后另起一次）
         ...(Array.isArray(f.conflictWith) && f.conflictWith.length ? { supersedes: f.conflictWith.filter((id) => typeof id === 'string').map((factId) => ({ factId, reason: '新说法更正（' + (f.topic || '同域') + '）' })) } : {}) });
      if (!saved || !saved.ok || !saved.fact) continue;
      const superseded = (saved.slotUpdates || []).filter((u) => u.op === 'supersede')
        .map((u) => beforeText.get(u.factId)).filter(Boolean).map((t) => String(t).slice(0, 80));
      out.push({ factId: saved.fact.factId, text: saved.fact.text, op: saved.duplicate ? 'duplicate' : 'create', ...(superseded.length ? { superseded } : {}) });
    } catch { /* 单条失败不影响其余 */ }
  }
  return out;
}
