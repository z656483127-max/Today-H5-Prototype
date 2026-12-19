// 写入许可（收敛 T5b 原在 chat/reply.js，2026-12-19 S2 第 3 步移出为纯模块）：
// 回复计划（responsePlan）与写工具越界闸共用同一份判断——「他这一轮有没有让系统新建东西」只判一次口径。
// 纯函数零依赖；reply.js 仍原样导出 writeRequested（调用方与测试不变）。
// 「新建」类写工具（建提醒/日程/例程/任务）只在他这一轮确实提出了要求时执行：
//   ① 他的话里有动作/安排类说法；② 他只回了「嗯/好/要/可以」，而上一条助手消息正是在问「要不要我帮你…？」；
//   ③ 他在回答助手关于建提醒/日程/任务的追问；④ 他在更正助手刚建的东西。
const WRITE_REQUEST_RE = /提醒|叫我|喊我|叫醒|记|别忘|待办|任务|日程|日历|闹钟|安排|排进|排到|放进|放到|加到|加进|建|加上|添加|创建|设(?:个|一个|一下|好|置)|定(?:个|一个|一下|好)|改|取消|删|推迟|提前|挪|每天|每周|每月|每晚|每早|以后每|到点|准时|帮我|给我|替我|请你?|麻烦|\d{1,2}\s*[点:：时]|(?:分钟|小时|天)(?:后|以后|之后)|今天|明天|后天|今晚|明早|明晚|周[一二三四五六日天]|星期|下周|月底|月初/u;
export const AFFIRM_ONLY_RE = /^(?:嗯+|好+|好的|好呀|好啊|行|可以|要|要的|对|对的|是|是的|ok|OK|没问题|来吧|那就这样|就这样|麻烦了|嗯嗯|设吧|建吧|弄吧)[。！!～~，,.]*$/u;
export const OFFER_QUESTION_RE = /(?:要不要|需不需要|要我|我来|我帮你|帮你|给你|替你)[^。！？!?\n]{0,24}[？?]|(?:要|需要)[^。！？!?\n]{0,16}吗[？?]/u;
// ③ 他在回答助手关于建提醒/日程/任务的追问（「提醒你什么事？」→「交电费」）；
// ④ 他在更正助手刚建的东西（「已设提醒：…开会」→「不是开会，是面试」）——改名/改时间需要删旧建新。
const WRITE_TOPIC_RE = /提醒|日程|任务|待办|例程|闹钟|设|建|记到|记成/u;
export const askedAboutWrite = (a) => String(a || '').split(/(?<=[。！!\n])/u).some((sent) => /[？?]/u.test(sent) && WRITE_TOPIC_RE.test(sent));
const WRITE_RECEIPT_RE = /已设提醒|已记到|已经记到|已建|建好|设好|记好|已改|改好|已经改/u;
const CORRECTION_TURN_RE = /^(?:不是|不对|错了|说错|改成|换成|应该是|其实是)/u;
export function writeRequested(userText, lastAssistantText = '') {
  const u = String(userText || '').trim();
  const a = String(lastAssistantText || '');
  if (!u) return false;
  if (WRITE_REQUEST_RE.test(u)) return true;
  if (AFFIRM_ONLY_RE.test(u) && OFFER_QUESTION_RE.test(a)) return true;
  if (askedAboutWrite(a)) return true;
  if (CORRECTION_TURN_RE.test(u) && WRITE_RECEIPT_RE.test(a)) return true;
  return false;
}

/** 只看上下文的那几条（②③④）：他这句是不是在接助手上一句关于「新建/刚建」的话。回复计划用它判「办」。 */
export function writeContextOf(userText, lastAssistantText = '') {
  const u = String(userText || '').trim();
  const a = String(lastAssistantText || '');
  if (!u || !a) return null;
  if (AFFIRM_ONLY_RE.test(u) && OFFER_QUESTION_RE.test(a)) return 'accept_write_offer';
  if (CORRECTION_TURN_RE.test(u) && WRITE_RECEIPT_RE.test(a)) return 'correct_recent_write';
  if (askedAboutWrite(a)) return 'answer_write_question';
  return null;
}
