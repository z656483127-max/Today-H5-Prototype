// 侧聊写入语义闸（阶段 0/A 方案，2026-12-12 DSH）
//
// 为什么存在：侧聊→主对话链路刚打通时，侧聊把"问句 + 错误回复"当成事实写进记忆
// （实测污染：`评审材料准备到哪一步了 → 你说过的没说与发布会有关的：没有这条记录` 被写成 fact）。
// 主对话注入后模型看到"问句"，反而更困惑。所以在写入前判语义：只写"用户陈述的事实/结论"。
//
// 口径（复用 application/explicitMemory.js 的成熟做法，不另立一套）：
//   · 问句（？/吗/呢/哪/什么/怎么/几点…）不写——问句不是事实；
//   · 助手"没听你提过/没有记录/查不到"类错误回复不写——回复错了不能当事实沉淀；
//   · 空/过短/过长不写；
//   · 其余照写。判据可被 event 观测（memory.side_skip），误杀可回溯。
//
// 注意：这是"纯函数、零 IO、零依赖"，L1 shared-contract 层，被 L4 admission 调用。

const MAX_LEN = 300;
const MIN_LEN = 2;
// 2026-12-14 第三轮 P0-quality：复用 autoCommit 的非陈述判定（问句/寒暄/纯请求）；
// 事故：「我睡得好不好」（A不A 问句）与「你好」（寒暄）曾从侧聊写入 facts。
import { isQuestionLike, isGreetingOrAck, isRequestLike, isExplicitRemember } from './autoCommit.js';

// 问号结尾 / 语气词结尾（"…吗 / …呢"）
const QUESTION_TAIL = /[？?]\s*$|[吗呢]\s*[。！!～~…]?\s*$/u;
// 句中出现问号
const QUESTION_MARK = /[？?]/u;
// 疑问特征词（中文问句常见）：出现在"用户原话"部分时按问句处理
const INTERROGATIVE = /(?:哪[天里个次位条]?|什么|怎么|为什么|多少|几点|何时|谁|是否|是不是|有没有|能不能|可不可以|要不要|多久|多远)/u;
// 助手明确"没有这条记录"类回复：这类内容是"没查到"，不能当事实沉淀
const NO_ANSWER = /(?:没听你提过|没有这条记录|没有记录|没有相关记录|查不到|不知道|没看到|没有提到|没跟我说过)/u;
// 纯应答/语气词（"好的""嗯嗯""收到"）
const FILLER = /^(?:嗯+|嗯嗯|哦+|噢+|好+的?|好吧|行+|可以|ok|OK|收到|知道了?|明白了?|懂了|谢谢|谢了|多谢|对|是的?|没问题)[啊呀吧哈～~！!。，,\s]*$/u;

/**
 * 侧聊内容是否应写进记忆（true=写，false=跳过）。
 * @param {string} text 侧聊里用户原话（可能带 " → 助手结论"）
 * @returns {boolean}
 */
export function sideSemanticGate(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return false;
  if (s.length < MIN_LEN || s.length > MAX_LEN) return false;
  if (FILLER.test(s)) return false;

  // "用户原话 → 助手结论"：分别判两段（问号只判原话，助手回复里的问号不拦——助手反问很正常）
  const idx = s.indexOf(' → ');
  if (idx > 0) {
    const ask = s.slice(0, idx).trim();
    const conclusion = s.slice(idx + 3).trim();
    // 原话是问句 → 整体跳过（问句本身不是事实）
    if (QUESTION_MARK.test(ask) || QUESTION_TAIL.test(ask)) return false;
    if (INTERROGATIVE.test(ask)) return false;
    if (isQuestionLike(ask) || isGreetingOrAck(ask) || (isRequestLike(ask) && !isExplicitRemember(ask))) return false;
    // 助手结论是"没查到/不知道" → 跳过（错误回复不沉淀）
    if (NO_ANSWER.test(conclusion)) return false;
    return conclusion.length >= MIN_LEN;
  }

  // 没有分隔：整句判（问号/语气词/疑问词）
  if (QUESTION_MARK.test(s) || QUESTION_TAIL.test(s)) return false;
  if (isGreetingOrAck(s) || isQuestionLike(s) || (isRequestLike(s) && !isExplicitRemember(s))) return false;
  if (INTERROGATIVE.test(s)) {
    // 例外：疑问词出现在引号/书名号里（引用），放行
    if (!/["'「『《][^"'」』》]*["'」』》]/u.test(s)) return false;
  }
  if (NO_ANSWER.test(s)) return false;
  return true;
}

export const SIDE_GATE_LIMITS = Object.freeze({ MIN_LEN, MAX_LEN });
