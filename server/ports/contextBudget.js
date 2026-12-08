// H6 上下文预算（own 命名，语义对齐 XAgent）：纯函数，接真模型时使用。
// 本模块不读写存储、不发网络；全部导出为确定性纯函数。
//
// 公式与约定：
//  - estimateTokensFromBytes(n)：文本字节数 → token 粗估 = floor(n/3)+512；n<0 一律 0。
//  - IMAGE_TOKENS：单张图片的固定 token 成本（1024）。
//  - computeBudget：total = floor(contextWindow × reserveRatio)；
//    maxOutput = min(maxOutputCap, reasoningTokens, max(minOutput, floor(total/4)))；
//    inputBudget = total - maxOutput（输入预算 = 可用总额减去输出预留）。
//  - fitInputBudget：按 user 轮次边界（每轮 = 自一条 user 起至下一条 user 前）从新到旧
//    保留轮次；system 消息永远保留。轮次估算 = Σ消息(estimateTokensFromBytes(文本字节)
//    + 图片数 × imageTokensPerImage)。旧轮逐轮裁掉直到预算够；只剩最新一轮仍超 →
//    {ok:false, code:'latest_turn_exceeds'}。
//
// 设计决定（规格未钉死处，按最保守口径实现并在此声明）：
//  - 轮次估算按"每条消息"应用 字节/3+512（与 estimateTokensFromBytes 一致），图片另加。
//  - 文本取 Buffer.byteLength(content,'utf8')（与 ports/plannerGateway.js 的 bytes 一致）；
//    content 为非字符串时按 0 字节计（UNKNOWN：真实模型消息体结构未核实）。
//  - 图片数 = m.images?.length（数组）；content 为数组时另计 type∈{image,image_url} 的部分。
//  - 首条 user 之前的非 system 消息并入第一轮；system 在 trimmed 中固定排在最前（原顺序）。
//  - latest_turn_exceeds 时不返回 trimmed（规格中 trimmed 可省）。

export const IMAGE_TOKENS = 1024;

export function estimateTokensFromBytes(n) {
  if (n < 0) return 0;
  return Math.floor(n / 3) + 512;
}

// S1 上下文扩容（cc 2026-12-07，对标 Today）：按 DeepSeek 实测校准的 token 估算。
// 实测（scripts/ctx-probe.mjs，deepseek-chat）：中文 0.536 token/字，各档一致；English 约 0.25–0.3 token/字符。
// 取略偏保守的 0.6 / 0.35，外加每条 4 token 的角色开销——旧口径"字节/3 + 512"把中文高估约 2 倍、每条再多算 512，
// 16k 窗口下 10 条短消息就吃掉一半预算，是"长对话里任务清单/记忆被挤掉"的根因之一。
const CJK_RE = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/gu;
export function estimateTextTokens(text) {
  const s = typeof text === 'string' ? text : '';
  if (!s) return 4;
  const cjk = (s.match(CJK_RE) || []).length;
  return Math.ceil(cjk * 0.6 + (s.length - cjk) * 0.35) + 4;
}

// 聊天窗口：Today 原版官方 200k（实测约 237k 收下）；DeepSeek 实测 893k 仍收下且大海捞针命中，首字 1.3–1.9s（≤256k）、5.7s（1M）。
// 默认取 Today 同档 200k；TOMORROW_CHAT_CONTEXT_WINDOW 可调（上限按探针 0.9×893k）。
export const CHAT_CONTEXT_WINDOW_DEFAULT = 200000;
export const CHAT_CONTEXT_WINDOW_MAX = 800000;
export function chatBudget(env = process.env) {
  const n = Number(env.TOMORROW_CHAT_CONTEXT_WINDOW);
  const contextWindow = Number.isFinite(n) && n >= 16000 ? Math.min(n, CHAT_CONTEXT_WINDOW_MAX) : CHAT_CONTEXT_WINDOW_DEFAULT;
  return computeBudget({ contextWindow, reserveRatio: 0.9, reasoningTokens: 16384, maxOutputCap: 8192 });
}

export function computeBudget({
  contextWindow = 16000,
  reserveRatio = 0.9,
  reasoningTokens = 16384,
  maxOutputCap = 4096,
  minOutput = 128,
} = {}) {
  const total = Math.floor(contextWindow * reserveRatio);
  const maxOutput = Math.min(maxOutputCap, reasoningTokens, Math.max(minOutput, Math.floor(total / 4)));
  const inputBudget = total - maxOutput;
  return { contextWindow, total, reserveRatio, maxOutput, inputBudget, reasoningTokens };
}

const textBytes = (m) => (typeof m.content === 'string' ? Buffer.byteLength(m.content, 'utf8') : 0);

const imageCount = (m) => {
  let n = Array.isArray(m.images) ? m.images.length : 0;
  if (Array.isArray(m.content)) {
    for (const part of m.content) {
      if (part && (part.type === 'image' || part.type === 'image_url')) n++;
    }
  }
  return n;
};

function messageTokens(m, imageTokensPerImage, tokensOf = null) {
  const text = tokensOf ? tokensOf(typeof m.content === 'string' ? m.content : '') : estimateTokensFromBytes(textBytes(m));
  return text + imageCount(m) * imageTokensPerImage;
}

// 按 user 边界切轮：每轮 = 自一条 user 起至下一条 user 前（含 assistant/tool 等非 user 消息）。
// 首条 user 之前的非 system 消息并入第一轮，不静默丢弃。
function buildTurns(messages) {
  const turns = [];
  let pending = [];
  for (const m of messages) {
    if (!m) continue;
    if (m.role === 'user') {
      turns.push([...pending, m]);
      pending = [];
    } else if (turns.length === 0) {
      pending.push(m);
    } else {
      turns[turns.length - 1].push(m);
    }
  }
  return turns;
}

export function fitInputBudget({
  messages = [],
  inputBudget,
  imageTokensPerImage = IMAGE_TOKENS,
  tokensOf = null, // 可选：按文本估 token（聊天用 estimateTextTokens）；缺省沿用字节口径（冻结契约）
} = {}) {
  const systemMsgs = messages.filter((m) => m && m.role === 'system');
  const systemTokens = systemMsgs.reduce((s, m) => s + messageTokens(m, imageTokensPerImage, tokensOf), 0);
  const turns = buildTurns(messages.filter((m) => m && m.role !== 'system'));
  if (turns.length === 0) {
    // 无 user 轮次：system 永远保留；没有可裁的轮次。
    return { ok: true, code: 'ok', trimmed: [...systemMsgs], keptTurns: 0, estimatedTokens: systemTokens, latestTurnTokens: 0 };
  }
  const latest = turns[turns.length - 1];
  const latestTurnTokens = latest.reduce((s, m) => s + messageTokens(m, imageTokensPerImage, tokensOf), 0);
  let used = systemTokens;
  const kept = [];
  // 从新到旧贪心保留；某一轮装不下即停（更旧的轮全部裁掉）。
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i].reduce((s, m) => s + messageTokens(m, imageTokensPerImage, tokensOf), 0);
    if (used + t > inputBudget) break;
    used += t;
    kept.unshift(turns[i]);
  }
  if (kept.length === 0) {
    return { ok: false, code: 'latest_turn_exceeds', keptTurns: 0, estimatedTokens: systemTokens, latestTurnTokens };
  }
  return { ok: true, code: 'ok', trimmed: [...systemMsgs, ...kept.flat()], keptTurns: kept.length, estimatedTokens: used, latestTurnTokens };
}
