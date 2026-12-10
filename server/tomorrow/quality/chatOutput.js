// 聊天输出的核对汇总（D 线 · 底座第四期）【L3】
// 作用：给定「这一轮模型说了什么 + 这轮真发生了什么」，把 chat/reply.js 收尾里那 6 项核对 + 输出守卫
// **按同一顺序、同一入参**再跑一遍，得到「哪几项命中、命中后补了哪句更正」。
//
// 为什么是"再跑一遍"而不是改 reply.js 去回报：D 线只读 reply.js（并行任务卡的硬约束）。
// 这里全部调用 reply.js 已导出的纯函数，**没有任何新判定**——判定仍是 reply.js 的，本层只做登记与汇总。
// 顺序必须与 reply.js::closeWith 逐行一致（下面每步都标了对应行号），否则"更正后正文"会对不上。
import {
  artifactClaimCorrection, artifactMarker, dispatchClaimCorrection, taskReceiptCorrection,
  taskCapabilityCorrection, unbackedActionClaim, unbackedMemoryClaim,
  UNBACKED_CLAIM_NOTE, UNBACKED_MEMORY_NOTE,
} from '../chat/reply.js';
import { CHECKS, checkById } from './checks.js';

const append = (text, note) => (note ? String(text) + note : String(text));

/**
 * 对一个聊天输出跑完整核对。
 * 入参就是 reply.js 收尾时手上有的东西（名字对齐 closeWith 的局部变量，便于对照复核）：
 *   text            模型正文（deliverClose 之后、任何更正之前的 finalText）
 *   userText        本轮用户原话（unbackedMemoryClaim 要用）
 *   toolsMade       本轮真执行过的工具 [{ name, ok, task }]（= result.tools 的明细）
 *   toolsOffered    本轮给模型的工具定义（taskCapabilityCorrection 要用）
 *   artifactsMade   本轮真生成的文件/页面 [{ kind, filename, url }]
 *   agentOn/agentIdle  reply.agentOn / reply.agentIdle（后台任务是否开着、此刻是否空闲）
 *   spokenDone      服务端是否按原话把某个任务标了完成
 *   remembered      本轮是否显式写入记忆
 *   autoCommit      记忆直写是否开着
 */
export function measureChatOutput({
  text = '', userText = '',
  toolsMade = [], toolsOffered = [], artifactsMade = [],
  agentOn = true, agentIdle = true, dispatchOk = false, spokenDone = false, remembered = false,
  autoCommit = false, guard = null,
} = {}) {
  const rawText = String(text || '');
  let t = rawText;
  const states = [];
  const corrections = [];
  const record = (id, fired, detail = null) => {
    const c = checkById(id);
    const state = fired ? 'fired' : (detail && detail === 'skip' ? 'skipped' : 'pass');
    states.push({ id, surface: c ? c.surface : null, cls: c ? c.cls : null, state, detail: state === 'skipped' ? detail : (fired ? detail : null) });
    return fired;
  };
  const correct = (id, note) => {
    corrections.push({ id, note });
    t = append(t, note);
  };

  // ① reply.js:1012 artifactClaimCorrection(finalText, artifactsMade)
  const artifactNote = artifactClaimCorrection(t, artifactsMade);
  if (record('artifact_claim', !!artifactNote, artifactNote || null)) correct('artifact_claim', artifactNote);

  // ② reply.js:1019-1026 产物标记补齐（不是核对项，但会改正文，后续核对看到的是补齐后的正文）
  for (const a of artifactsMade) {
    const line = artifactMarker(a);
    if (line && !t.includes(a.url)) t += line;
  }

  // ③ reply.js:1027 dispatchClaimCorrection(finalText, dispatchOk ? [{name:'agent_task_create',ok:true}] : [], {idle})
  if (!agentOn) record('dispatch_claim', false, 'skip');
  else {
    const dispatchNote = dispatchClaimCorrection(t, dispatchOk ? [{ name: 'agent_task_create', ok: true }] : [], { idle: agentIdle });
    if (record('dispatch_claim', !!dispatchNote, dispatchNote || null)) correct('dispatch_claim', dispatchNote);
  }

  // ④ reply.js:1036 taskReceiptCorrection(finalText, tasksMade)
  const receiptNote = taskReceiptCorrection(t, toolsMade);
  if (record('task_receipt', !!receiptNote, receiptNote || null)) correct('task_receipt', receiptNote);

  // ⑤ reply.js:1044 taskCapabilityCorrection(finalText, { tools, tasksMade })
  const capNote = taskCapabilityCorrection(t, { tools: toolsOffered, tasksMade: toolsMade });
  if (record('task_capability', !!capNote, capNote || null)) correct('task_capability', capNote);

  // ⑥ reply.js:1052-1059 ran = 工具真执行过 || spokenDone；没 ran 才查空口动作声明
  const ran = (Array.isArray(toolsMade) && toolsMade.length > 0) || !!spokenDone;
  if (ran) record('unbacked_action', false, 'skip');
  else {
    const claim = unbackedActionClaim(t);
    if (record('unbacked_action', !!claim, claim || null)) correct('unbacked_action', UNBACKED_CLAIM_NOTE);
  }

  // ⑦ reply.js:1063-1069 记忆直写关着时才查「记下了」
  if (autoCommit) record('unbacked_memory', false, 'skip');
  else {
    const memClaim = unbackedMemoryClaim(userText, t, !!remembered);
    if (record('unbacked_memory', !!memClaim, memClaim || null)) correct('unbacked_memory', UNBACKED_MEMORY_NOTE);
  }

  // 输出守卫（G7）：reply.js 在每片 delta 上跑 createChatOutputGuard，命中不算正文更正、只摘字。
  // 守卫摘要由调用方传进来（guard={filtered:true,...}）；没传就记 pass：本轮没有摘过字。
  if (guard && guard.filtered) {
    if (record('output_guard', true, 'guards:' + (Array.isArray(guard.guards) ? guard.guards.join('+') : '?'))) {
      corrections.push({ id: 'output_guard', note: '[摘字]' + (Array.isArray(guard.violations) ? guard.violations.join('+') : '') });
    }
  } else record('output_guard', false, null);

  return summarize({ surface: 'chat', rawText, text: t, states, corrections });
}

/** 统一结果形状：states 逐项三态、fired 命中项、更正后的正文、按类计数。 */
export function summarize({ surface, rawText = '', text = '', states = [], corrections = [], extra = {} } = {}) {
  const fired = states.filter((s) => s.state === 'fired').map((s) => s.id);
  const per = { fabrication: 0, safety: 0, format: 0 };
  for (const s of states) if (s.state === 'fired' && s.cls && per[s.cls] !== undefined) per[s.cls] += 1;
  return {
    schema: 'tomorrow-quality-measure.v1',
    surface,
    rawText,
    text,
    states,
    fired,
    corrections,
    corrected: corrections.length > 0,
    counts: {
      checked: states.length,
      pass: states.filter((s) => s.state === 'pass').length,
      fired: fired.length,
      skipped: states.filter((s) => s.state === 'skipped').length,
    },
    per,
    fabrication: per.fabrication > 0,
    ...extra,
  };
}

/** 本轮应当被核对的检查项（用于运行账摘要里「这一轮过了哪些检查」的全集）。 */
export function chatCheckIds() { return CHECKS.filter((c) => c.surface === 'chat').map((c) => c.id); }
