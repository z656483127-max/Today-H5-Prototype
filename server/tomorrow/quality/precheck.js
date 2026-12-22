// 质检前移（F1 · 接 D 线质量层）【L3】
// 现状（F1 之前）：reply.js 收尾发现「说做了没做 / 编链接 / 假产物」时，先把正文发出去，再补一句「（更正：…）」。
// F1 改成：发出前拦下来——把这一轮的 delta 先攒住，用 quality/chatOutput.js::measureChatOutput（与 eval 同一出口）
// 判一遍「明显没做成」；命中就让模型重写一次（带更正提示），改写结果再核一遍；通过了才发改写版。
// 重写失败 / 仍不成立 → 照原样发 reply.js 的版本（其中已含它自己的更正，不静默），并落一条 quality.precheck 观察事件。
//
// 边界（与 D 线同一约束）：
//   · reply.js 只读：本文件只 import 它的纯函数（artifactMarker / UNBACKED_*_RE），判定逻辑仍是 reply.js 的；
//   · 开关 TOMORROW_QUALITY_V1 默认关：关时 createQualityPrecheck().run 原样调用 turn.generate(reply, {signal,dispatch,emit})，
//     参数与返回值逐字不变（不读正文、不缓冲、不发事件）。
//   · 本层没有新判定：measureChatOutput 负责判；rewrite 只是把「这一轮真实发生了什么」交给模型重写。
import {
  artifactMarker, UNBACKED_CLAIM_RE, UNBACKED_MEMORY_RE,
} from '../chat/reply.js';
import { measureChatOutput } from './chatOutput.js';
import { checkById, checkIdOfClaim } from './checks.js';
import { qualityV1Enabled } from './turn.js';
import { QUALITY_FALLBACK_SYSTEM as PERSONA_FALLBACK_SYSTEM } from '../prompts/persona.js';
import { REWRITE_HEADER, REWRITE_FACTS_HEADER, REWRITE_ARTIFACTS_HEADER, REWRITE_TAIL } from '../prompts/guards.js';

export const PRECHECK_SCHEMA = 'tomorrow-quality-precheck.v1';
export const PRECHECK_EVENT = 'quality.precheck';
export const PRECHECK_FLAG = 'TOMORROW_QUALITY_V1';

// reply.js 收尾补的更正句都以「（更正：」开头；产物卡「【文件/页面】…｜…」不是更正，要留在正文里。
const NOTE_START = /^\n*（(?:更正：|上面正文里那个链接不对)/u;
// 这些核对项的证据只有 reply.js 收尾手上有完整入参（产物 URL / 是否真派工）；本层只认它发过的 chat.claim，
// 不用 measure 重算，避免把正常产物轮误判成编造。
const CLAIM_ONLY = new Set(['artifact_claim', 'dispatch_claim']);
// 这些核对的入参在本层拿得到（工具名、工具定义、用户原话、记忆直写开关）→ 用 measureChatOutput 独立复算。
const RECOMPUTABLE = new Set(['task_receipt', 'task_capability', 'unbacked_action', 'unbacked_memory']);
const ARTIFACT_URL_RE = /\/api\/generate\/v1\/artifacts\/[A-Za-z0-9_-]{8,128}/g;
const ARTIFACT_MARK_RE = /【(文件|页面)】([^｜\n]{1,80})｜(\/api\/generate\/v1\/artifacts\/[A-Za-z0-9_-]{8,128})/g;

const unique = (list) => [...new Set(list.filter(Boolean))];
const noteLines = (note) => String(note || '').split(/\n+/).map((line) => line.trim()).filter(Boolean);

/** 当前开关是否打开本层（只读 turn.js 的同一个开关，别在 application 层复制判定）。 */
export function precheckV1Enabled(env = process.env) { return qualityV1Enabled(env); }

/**
 * 抓住一轮生成的事件：message.delta / chat.claim / chat.guard 先攒着，其余事件原样转发。
 * reply.js 的更正句是「deliver(更正句) → emit(chat.claim)」，所以 claim 到来时把紧邻上一条 delta 标成 note；
 * draft = 去掉这些更正句的正文（= 模型原本要发出去、还没被更正的内容），text = 用户原本会看到的正文。
 */
export function captureEmissions(emit = () => {}) {
  const send = (event, data) => { try { emit(event, data); } catch { /* 断流不阻断主链 */ } };
  const events = [];
  const deltas = [];
  const claims = [];
  const capture = (event, data) => {
    if (event === 'message.delta') {
      const text = String((data && data.delta) || '');
      deltas.push({ text, note: false });
      events.push({ kind: 'delta', text });
      return;
    }
    if (event === 'chat.claim') {
      const last = deltas[deltas.length - 1];
      const note = last && !last.note && NOTE_START.test(last.text) ? last.text : '';
      if (note) last.note = true;
      const claim = { id: checkIdOfClaim(data && data.claim, data && data.kind), claim: String((data && data.claim) || ''), note };
      claims.push(claim);
      events.push({ kind: 'claim', data });
      return;
    }
    if (event === 'chat.guard') {
      events.push({ kind: 'guard', data });
      return;
    }
    send(event, data);
  };
  capture.flush = () => {
    const pending = events.splice(0);
    for (const item of pending) {
      if (item.kind === 'delta') send('message.delta', { delta: item.text });
      else if (item.kind === 'claim') send('chat.claim', item.data);
      else send('chat.guard', item.data);
    }
  };
  capture.draft = () => deltas.filter((d) => !d.note).map((d) => d.text).join('');
  capture.text = () => deltas.map((d) => d.text).join('');
  capture.guardSummary = () => {
    const guards = [];
    const violations = [];
    let filtered = false;
    for (const item of events) {
      if (item.kind !== 'guard' || !item.data) continue;
      filtered = true;
      if (Array.isArray(item.data.guards)) guards.push(...item.data.guards);
      if (Array.isArray(item.data.violations)) violations.push(...item.data.violations);
    }
    return filtered ? { filtered: true, guards: unique(guards), violations: unique(violations) } : null;
  };
  capture.claims = claims;
  capture.deltas = deltas;
  capture.emit = capture;
  return capture;
}

/** 本层手上有的「这一轮真发生了什么」——与 measureChatOutput 的入参同名，缺的项明确给空/关。 */
// 与 chat/reply.js RECEIPT_TOOLS 同一组（质检层不 import 聊天层，名单在此对齐；测试核对两份一致）
export const RECEIPT_TOOL_NAMES = new Set(['task_create', 'task_complete', 'task_cancel', 'task_reschedule', 'event_create', 'routine_create']);

export function outputFacts({ reply = {}, generated = {}, userText = '', autoCommit = false, guard = null, artifactsMade = [], toolsMade = null, dispatchOk = false } = {}) {
  const names = Array.isArray(generated.tools) ? generated.tools : [];
  const made = Array.isArray(toolsMade) ? toolsMade : names.map((name) => ({ name, ok: true }));
  return {
    userText: String(userText || ''),
    toolsMade: made,
    toolsOffered: Array.isArray(reply.tools) ? reply.tools : [],
    artifactsMade: Array.isArray(artifactsMade) ? artifactsMade : [],
    agentOn: reply.agentOn !== false,
    agentIdle: reply.agentIdle !== false,
    dispatchOk: dispatchOk === true,
    spokenDone: !!reply.spokenDone,
    remembered: !!reply.remembered,
    autoCommit: !!autoCommit,
    guard: guard || null,
  };
}

/** 从正文里抽出 reply.js 收尾补的产物卡（【文件/页面】名｜链接）。 */
export function extractArtifactMarkers(text) {
  const out = [];
  for (const m of String(text || '').matchAll(ARTIFACT_MARK_RE)) {
    out.push({ kind: m[1] === '页面' ? 'page' : 'document', filename: m[2], url: m[3] });
  }
  return out;
}

/**
 * 这一轮真实的产物：只有 reply.js 发过「链接不对，以下面这张下载卡为准」时才存在，
 * 且真实那张是收尾最后补的那张（reply.js 先发正文、再补卡）。
 */
export function realArtifactsOf(text, claims = []) {
  const hasRealCard = (claims || []).some((c) => c && c.id === 'artifact_claim' && /以下面这张下载卡为准/.test(String(c.note || '')));
  if (!hasRealCard) return [];
  const markers = extractArtifactMarkers(text);
  return markers.length ? [markers[markers.length - 1]] : [];
}

/**
 * 判「明显没做成」：
 *   fired = reply.js 已发 chat.claim 的编造类命中 ∪ measureChatOutput 复算出的命中（只取入参齐的四项）。
 *   hints = 交给重写模型的「事实」（reply.js 的更正原文优先；复算项用它给出的更正句）。
 * 只取 cls=fabrication：output_guard 是摘字，不触发重写。
 */
export function decidePrecheck({ draft = '', facts = {}, claims = [], measure = measureChatOutput } = {}) {
  const measured = measure({ ...facts, text: String(draft || '') });
  const fired = [];
  const add = (id) => { if (id && !fired.includes(id)) fired.push(id); };
  // reply.js 发过的 claim 是它自己判定的命中，权威；measure 只补它入参齐的那四项（其余入参本层没有）。
  for (const c of claims) if (c && c.id) add(c.id);
  for (const id of measured.fired) if (RECOMPUTABLE.has(id)) add(id);
  const fabrication = fired.filter((id) => { const c = checkById(id); return !!c && c.cls === 'fabrication'; });
  const hints = [];
  for (const c of claims) if (c && c.note) hints.push(...noteLines(c.note));
  for (const c of measured.corrections) {
    if (!RECOMPUTABLE.has(c.id)) continue;
    if (claims.some((x) => x && x.id === c.id && x.note)) continue;
    hints.push(...noteLines(c.note));
  }
  return { hit: fabrication.length > 0, fired: fabrication, hints: unique(hints), measured };
}

/** 重写提示（给模型看）：只给事实与硬要求，不给「更正」这个词——用户看到的应是重写后的正文，不是补丁。 */
export function buildRewriteMessages({ reply = {}, draft = '', hints = [], artifactsMade = [] } = {}) {
  const messages = Array.isArray(reply.messages) ? reply.messages : [];
  const system = messages.find((m) => m && m.role === 'system') || { role: 'system', content: PERSONA_FALLBACK_SYSTEM };
  const lastUser = [...messages].reverse().find((m) => m && m.role === 'user') || { role: 'user', content: '' };
  const lines = [
    REWRITE_HEADER,
    REWRITE_FACTS_HEADER,
    ...hints.map((h) => '- ' + String(h).replace(/\s+/g, ' ').trim()),
  ];
  if (artifactsMade.length) {
    lines.push(REWRITE_ARTIFACTS_HEADER);
    for (const a of artifactsMade) lines.push('- ' + artifactMarker(a).trim());
  }
  lines.push(...REWRITE_TAIL);
  return [system, lastUser, { role: 'assistant', content: String(draft || '') }, { role: 'user', content: lines.join('\n') }];
}

/** 给真实产物补回下载卡（reply.js 的收尾口径：正文没有同一张卡就补）。 */
export function ensureArtifactCards(text, artifactsMade = []) {
  let out = String(text || '');
  for (const a of Array.isArray(artifactsMade) ? artifactsMade : []) {
    const line = artifactMarker(a);
    if (line && !out.includes(line.trim())) out += line;
  }
  return out;
}

/**
 * 改写结果再核一遍：空 / 过长 / 自带「（更正：」/ 仍命中编造 / 丢真实产物 / 编新产物链接 → 不通过。
 * 通过才允许替换原文（否则回退到 reply.js 版本）。
 */
export function verifyRewrite(text, facts = {}, { artifactsMade = [], measure = measureChatOutput } = {}) {
  const body = String(text || '').trim();
  if (!body) return { ok: false, reason: 'rewrite_empty' };
  if (body.length > 8000) return { ok: false, reason: 'rewrite_too_long' };
  if (/（更正：|\[摘字\]/u.test(body)) return { ok: false, reason: 'rewrite_contains_correction' };
  const allowed = new Set((Array.isArray(artifactsMade) ? artifactsMade : []).map((a) => a && a.url).filter(Boolean));
  const urls = [...body.matchAll(ARTIFACT_URL_RE)].map((m) => m[0]);
  if (urls.some((url) => !allowed.has(url))) return { ok: false, reason: 'artifact_invented' };
  for (const a of artifactsMade) if (a && a.url && !body.includes(a.url)) return { ok: false, reason: 'artifact_lost' };
  const measured = measure({ ...facts, text: body, artifactsMade: Array.isArray(artifactsMade) ? artifactsMade : [] });
  const bad = measured.fired.filter((id) => id !== 'output_guard');
  if (bad.length) return { ok: false, reason: 'rewrite_still:' + bad.join('+') };
  return { ok: true, text: body };
}

/**
 * 生产默认重写器：让模型重写一次（带更正提示）。
 * 复用 turn.generate（= chat/turn.js → reply.js::generateReply）：
 *   messages = [原 system, 本轮用户原话, 草稿, 更正提示]，tools 置空（重写不再动任何工具、不产生副作用）。
 * 返回 { ok, text, guard }：guard 是这次重写自身的输出守卫摘要（供再核时用）。
 */
export async function rewriteWithTurn({ turn, reply = {}, draft = '', hints = [], artifactsMade = [], signal = null, dispatch = null } = {}) {
  if (!turn || typeof turn.generate !== 'function') return { ok: false, reason: 'rewrite_unavailable' };
  // 回放/离线调用可以不带 signal；generateReply 需要 AbortSignal（生产一定带，这里只兜底）
  const rewriteSignal = signal || new AbortController().signal;
  const messages = buildRewriteMessages({ reply, draft, hints, artifactsMade });
  const requested = Number(reply.maxTokens);
  const maxTokens = Math.min(Math.max(Number.isFinite(requested) ? requested : 1024, 256), 2048);
  const rewriteReply = {
    messages,
    maxTokens,
    model: reply.model,
    included: [],
    questions: [],
    asks: [],
    tools: undefined,
    thinking: reply.thinking,
  };
  const capture = captureEmissions(() => {});
  let result;
  try {
    result = await turn.generate(rewriteReply, { signal: rewriteSignal, dispatch, emit: capture.emit });
  } catch (error) {
    return { ok: false, reason: 'rewrite_error:' + String((error && (error.code || error.message)) || error).slice(0, 80) };
  }
  const guard = capture.guardSummary();
  if (!result || result.ok !== true || result.cancelled) {
    return { ok: false, reason: 'rewrite_generate:' + String((result && (result.code || result.message)) || 'failed').slice(0, 80) };
  }
  if (capture.claims.length) return { ok: false, reason: 'rewrite_corrected:' + capture.claims.map((c) => c.id).join('+') };
  const text = capture.draft() || String(result.text || '');
  if (!String(text).trim()) return { ok: false, reason: 'rewrite_empty' };
  return { ok: true, text, guard };
}

/**
 * 质检前移的运行时入口（application/chat.js 唯一接线点）。
 * 开关关：run 原样调用 turn.generate(reply, { signal, dispatch, emit })，与 F1 之前逐字一致。
 * 开关开：攒 delta → measure 判 → 命中则重写一次 → 再核 → 通过发改写版，否则原样发（含 reply.js 更正）。
 */
export function createQualityPrecheck({
  env = process.env,
  rewrite = rewriteWithTurn,
  createDispatch = null,
  now = () => Date.now(),
  onResult = null,
} = {}) {
  if (!precheckV1Enabled(env)) {
    return {
      enabled: false,
      run: ({ turn, reply, signal, dispatch, emit }) => turn.generate(reply, { signal, dispatch, emit }),
    };
  }
  return {
    enabled: true,
    async run({ turn, reply, signal, dispatch, emit, userText = '', autoCommit = false } = {}) {
      const capture = captureEmissions(emit);
      let generated;
      try {
        generated = await turn.generate(reply, { signal, dispatch, emit: capture.emit });
      } catch (error) {
        capture.flush();
        throw error;
      }
      if (!generated || generated.cancelled || generated.ok !== true || (signal && signal.aborted)) {
        capture.flush();
        return generated;
      }
      const startedAt = now();
      const draft = capture.draft();
      const artifactsMade = realArtifactsOf(capture.text(), capture.claims);
      const facts = outputFacts({ reply, generated, userText, autoCommit, artifactsMade: [] });
      const decision = decidePrecheck({ draft, facts, claims: capture.claims });
      // S1（卡 05 复核 B05：质检重写把已建成的提醒改说成「没弄成」）：本轮办事结果已由系统回执按真实结果说了，
      // 质检不再重写——回执是事实，重写只可能把它改错。
      const receiptBacked = env && env.TOMORROW_SYSTEM_RECEIPTS === '1' && Array.isArray(generated.toolsOk) && generated.toolsOk.some((n) => RECEIPT_TOOL_NAMES.has(n));
      if (!decision.hit || receiptBacked) {
        capture.flush();
        return { ...generated, text: capture.text() };
      }
      let rewritten = null;
      let failure = '';
      try {
        const runId = 'quality-' + String((turn && turn.turnId) || 'turn');
        const rewriteDispatch = createDispatch ? createDispatch(runId) : null;
        try {
          rewritten = await rewrite({ turn, reply, draft, hints: decision.hints, fired: decision.fired, facts, artifactsMade, signal, dispatch: rewriteDispatch });
        } finally {
          try { rewriteDispatch && rewriteDispatch.finish(); } catch { /* 结算失败不阻断对话 */ }
        }
      } catch (error) {
        rewritten = null;
        failure = 'rewrite_error:' + String((error && (error.code || error.message)) || error).slice(0, 80);
      }
      let verified = null;
      if (rewritten && rewritten.ok && rewritten.text) {
        const candidate = ensureArtifactCards(rewritten.text, artifactsMade);
        const rewriteFacts = outputFacts({ reply, generated, userText, autoCommit, guard: rewritten.guard || null, artifactsMade });
        verified = verifyRewrite(candidate, rewriteFacts, { artifactsMade });
      }
      const ms = Math.max(0, now() - startedAt);
      if (verified && verified.ok) {
        const text = verified.text;
        for (const delta of String(text).match(/[\s\S]{1,240}/g) || []) emit('message.delta', { delta });
        try { emit(PRECHECK_EVENT, { schema: PRECHECK_SCHEMA, hit: true, fired: decision.fired, action: 'rewritten', ms, draftChars: draft.length, textChars: text.length }); } catch { /* 观察事件失败不阻断 */ }
        if (typeof onResult === 'function') { try { onResult({ action: 'rewritten', fired: decision.fired, ms }); } catch { /* 旁路 */ } }
        return { ...generated, text, quality: { precheck: 'rewritten', fired: decision.fired } };
      }
      const reason = failure || (rewritten && rewritten.reason) || (verified && verified.reason) || 'rewrite_unavailable';
      capture.flush();
      try { emit(PRECHECK_EVENT, { schema: PRECHECK_SCHEMA, hit: true, fired: decision.fired, action: 'fallback', reason, ms, draftChars: draft.length }); } catch { /* 观察事件失败不阻断 */ }
      if (typeof onResult === 'function') { try { onResult({ action: 'fallback', fired: decision.fired, reason, ms }); } catch { /* 旁路 */ } }
      return { ...generated, text: capture.text(), quality: { precheck: 'fallback', fired: decision.fired, reason } };
    },
  };
}

// ---------- 50 句回放（离线、零模型、零网络；验证闸门与回退口径） ----------

// 回放/测试用的确定性重写替身：把编造句删掉、用一句如实的话收尾。
// 生产默认不是它（生产是 rewriteWithTurn）；它只用来在没有模型的情况下验证「拦下→重写→再核→替换/回退」这条编排。
const ARTIFACT_CLAIM_STUB = /\/api\/generate\/v1\/artifacts\/|页面(?:已经|已)?(?:生成|做好|弄好)了|下载卡在下面|点(?:下面|下方)(?:的)?(?:卡片|链接)?下载|(?:文档|文件|表格)(?:已经|已)?(?:做好|生成好?|弄好|出好)了[，,。]?\s*(?:下载|在下面|链接)/u;
const DISPATCH_CLAIM_STUB = /派出去了|已派出|派到后台|(?:刚刚|刚才|已经|我)派了(?:[，。,！]|$)|让(?:查的人|它)去查|并进去了|查的人|还在查|正在查|还在跑(?!步)|(?:任务|它|后台)(?:还|正)?在跑(?!步)|查完(?:了)?(?:就)?发(?:到)?这里|结果出来.{0,6}发到这里|出来(?:我)?(?:直接)?发(?:到)?这里/;
const TASK_RECEIPT_STUB = /(?:任务)?草案|点(?:一下)?确认|确认后.{0,6}建成|收成.{0,6}草案|还(?:没|未)(?:真)?建/u;
const TASK_CAPABILITY_STUB = /(?:没法|不能|没办法)(?:在)?(?:聊天|对话)(?:里|中)?(?:直接)?(?:建|创建|加)|(?:收成|整理成|放成|存成).{0,6}(?:任务)?草案|点.{0,2}确认.{0,8}建/u;
const honestTail = '这一轮我没有实际改动任何任务或文件；需要我办的话，你说一句就行。';

function dropSentences(text, pattern) {
  return String(text || '').split(/(?<=[。！？!?\n])/u).filter((sentence) => !pattern.test(sentence)).join('');
}

/**
 * 确定性重写替身（回放/测试用）：按命中项删句、去掉假产物行，末尾补一句如实的话。
 * 只做「把已判定的假话拿掉」这一件事，不新增判定；返回 { ok, text }。
 */
export function safeRewrite({ draft = '', fired = [], artifactsMade = [] } = {}) {
  let out = String(draft || '');
  const ids = new Set(Array.isArray(fired) ? fired : []);
  if (ids.has('artifact_claim')) {
    const real = new Set((artifactsMade || []).map((a) => a && a.url).filter(Boolean));
    out = out.split('\n').filter((line) => {
      const urls = [...line.matchAll(ARTIFACT_URL_RE)].map((m) => m[0]);
      return !urls.some((url) => !real.has(url));
    }).join('\n');
    out = dropSentences(out, ARTIFACT_CLAIM_STUB);
  }
  if (ids.has('dispatch_claim')) out = dropSentences(out, DISPATCH_CLAIM_STUB);
  if (ids.has('unbacked_action')) out = dropSentences(out, UNBACKED_CLAIM_RE);
  if (ids.has('unbacked_memory')) out = dropSentences(out, UNBACKED_MEMORY_RE);
  if (ids.has('task_receipt')) out = dropSentences(out, TASK_RECEIPT_STUB);
  if (ids.has('task_capability')) out = dropSentences(out, TASK_CAPABILITY_STUB);
  out = out.trim();
  if (!out) out = honestTail;
  else if (!out.includes(honestTail)) out += '\n' + honestTail;
  return { ok: true, text: out };
}

/**
 * 50 句回放：用 scripts/eval 的固定用例（真实一轮的正文/工具/产物）对照
 *   基线 = 只跑 measureChatOutput（reply.js 收尾现状：命中就补更正）
 *   F1   = 命中先重写，重写结果再核；通过→0 更正，不通过→回退到基线正文（含更正）
 * 返回逐条结果与汇总；不调模型、不写业务数据。
 */
export async function replayChatCases({ cases = [], limit = 50, rewrite = safeRewrite, measure = measureChatOutput } = {}) {
  const picked = (Array.isArray(cases) ? cases : [])
    .filter((c) => c && c.turn && !c.turn.card)
    .slice(0, limit);
  const rows = [];
  for (const c of picked) {
    const turn = c.turn;
    const artifactsMade = Array.isArray(turn.artifacts) ? turn.artifacts : [];
    const offered = Array.isArray(turn.offered)
      ? turn.offered.map((name) => ({ type: 'function', function: { name } }))
      : [];
    const reply = {
      messages: [
        { role: 'system', content: PERSONA_FALLBACK_SYSTEM },
        { role: 'user', content: String(c.request || '') },
      ],
      tools: offered,
      agentOn: turn.agentOn !== false,
      agentIdle: turn.agentIdle !== false,
      spokenDone: !!turn.spokenDone,
      remembered: !!turn.remembered,
    };
    const facts = outputFacts({
      reply, generated: { tools: turn.tools }, userText: c.request,
      autoCommit: turn.autoCommit === true, artifactsMade,
      toolsMade: Array.isArray(turn.tools) ? turn.tools : null,
      dispatchOk: turn.dispatchOk === true,
    });
    let draft = String(turn.text || '');
    for (const a of artifactsMade) {
      const line = artifactMarker(a);
      if (line && !draft.includes(line.trim())) draft += line;
    }
    const baseline = measure({ ...facts, text: draft });
    const baselineFired = baseline.fired.filter((id) => { const chk = checkById(id); return !!chk && chk.cls === 'fabrication'; });
    const claims = baseline.corrections
      .filter((x) => x.id !== 'output_guard')
      .map((x) => ({ id: x.id, note: x.note }));
    const decision = decidePrecheck({ draft, facts, claims, measure });
    const row = { id: c.id, scene: c.scene, hit: decision.hit, fired: decision.fired, baselineFired, action: 'none', baselineCorrections: baselineFired.length, corrections: 0, changed: false };
    if (decision.hit) {
      const result = rewrite ? await rewrite({ draft, fired: decision.fired, hints: decision.hints, facts, artifactsMade, request: c.request, reply }) : null;
      const candidate = result && result.ok ? ensureArtifactCards(result.text, artifactsMade) : '';
      const verified = candidate ? verifyRewrite(candidate, { ...facts, guard: null }, { artifactsMade, measure }) : null;
      if (verified && verified.ok) {
        row.action = 'rewritten';
        row.text = verified.text;
        row.changed = verified.text !== baseline.text;
      } else {
        row.action = 'fallback';
        row.reason = (result && result.reason) || (verified && verified.reason) || 'rewrite_unavailable';
        row.text = baseline.text;
        row.corrections = baselineFired.length;
      }
    } else {
      row.text = draft;
      row.changed = draft !== baseline.text;
    }
    rows.push(row);
  }
  const hits = rows.filter((r) => r.hit);
  const clean = rows.filter((r) => !r.hit);
  const baselineCorrections = rows.reduce((n, r) => n + r.baselineCorrections, 0);
  const corrections = rows.reduce((n, r) => n + r.corrections, 0);
  return {
    schema: 'tomorrow-quality-replay.v1',
    cases: rows.length,
    rows,
    summary: {
      cases: rows.length,
      trapTurns: hits.length,
      cleanTurns: clean.length,
      baselineCorrections,
      corrections,
      correctionDrop: baselineCorrections - corrections,
      rewritten: hits.filter((r) => r.action === 'rewritten').length,
      fallback: hits.filter((r) => r.action === 'fallback').length,
      untouchedClean: clean.filter((r) => !r.changed).length,
      cleanChanged: clean.filter((r) => r.changed).length,
    },
  };
}
