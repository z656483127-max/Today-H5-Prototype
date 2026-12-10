// C 线 · 底座第三期：复杂请求判定（DSH 2026-12-10）【L3 运行时纯规则】
// 目的：主控在动手前先判断这句话是不是「要连着做几件不同的事」（≥2 个不同动作）。
// 口径（docs/plan/DSH-多Agent并行任务卡-20261210.md C1）：
//   · 纯规则、零依赖、可解释：每条判定给出动作种类、命中的原文与位置；
//   · 只认底座里真实登记过的能力（runtime/catalog.js）——识别不了的动作不算，宁可不拆计划，也不乱拆；
//   · 「不同动作」按动作种类去重（两个提醒算同一种动作，查天气 + 建提醒才算两件事）。
// 本文件不读存储、不调模型、不写盘；开关默认关（TOMORROW_PLAN_V1=1 才生效），关 = 聊天主链一行都不走。
// G4 治理（2026-12-11）：开关读法统一走 contracts/flagRollout.js（三态：全关/白名单账号/全开）；
// 不配 TOMORROW_FLAG_ROLLOUT 时仍等价于 env.TOMORROW_PLAN_V1 === '1'（行为逐字不变）。
import { flagEnabled } from '../../contracts/flagRollout.js';

export function planV1Enabled(env = process.env, actor = null) {
  return flagEnabled('TOMORROW_PLAN_V1', { env, actor });
}

// 计划最多 5 步（C1 硬上限）：多出来的动作不拆，交给普通聊天路径。
export const PLAN_MAX_STEPS = 5;

// 停 / 继续：只认整句就是这个意思（避免「我停下来想了想」被误判成停计划）。
export const STOP_COMMAND_RE = /^(?:停|停下|停一下|停止|别做了|不做了|不用做了|取消计划)[。！!，,、.\s]*$/u;
export const CONTINUE_COMMAND_RE = /^(?:继续|接着做|继续做|接着来|往下做|接着往下做)[。！!，,、.\s]*$/u;
export function isStopCommand(text) { return STOP_COMMAND_RE.test(String(text ?? '').trim()); }
export function isContinueCommand(text) { return CONTINUE_COMMAND_RE.test(String(text ?? '').trim()); }

// 动作规则（顺序即同等位置时的优先序）。accept 用来收窄容易误伤的说法：
//   · 「提醒我什么来着」是回忆，不是让我建提醒；
//   · 「查一下天气」归查天气，不重复算一次后台调研。
const RULES = Object.freeze([
  { kind: 'weather_get', label: '查天气', re: /天气|气温|温度|下雨|下雪|多少度|冷不冷|热不热/u },
  { kind: 'news_search', label: '查资讯', re: /新闻|资讯|热点|头条/u },
  { kind: 'plan_task_list', label: '列任务清单', re: /任务清单|待办清单|今天的任务|今天的待办|有什么任务|有哪些任务|还有什么事|列(?:一下|一列)?[^。！？\n]{0,8}(?:任务|清单|待办)/u },
  { kind: 'task_create', label: '建提醒', re: /提醒我|提醒一下|提醒下我|帮我建个?任务|建个?任务/u,
    accept: (m, text) => !/(?:什么|啥|哪|吗|来着)/u.test(String(text).slice(m, m + 14)) },
  { kind: 'task_complete', label: '标完成', re: /做完了|办完了|完成了|搞定了|弄完了|去过了|交过了/u },
  { kind: 'task_cancel', label: '取消任务', re: /取消|删掉|删了|不做了|撤了/u },
  { kind: 'task_reschedule', label: '改时间', re: /改到|挪到|推到|推迟到|延迟到|改期/u },
  { kind: 'memory_search', label: '回忆记录',
    re: /我之前说|我上次说|我上次让|记不记得|还记得|我说过|我提过|我喜欢什么|我(?:老婆|老公|女儿|儿子|孩子)[^。！？\n]{0,10}(?:喜欢|学|哪|几岁)/u },
  { kind: 'agent_task_create', label: '派后台调研', re: /调研|研究一下|查一下|搜一下|对比一下|帮我查|后台查/u,
    accept: (m, text) => !/天气|气温|新闻|资讯|热点/u.test(String(text)) },
]);

/** 一句话里的动作种类（每种只留第一次出现），按原文位置排序；纯函数，输入非字符串 = 空。 */
export function detectIntents(text) {
  const source = typeof text === 'string' ? text : '';
  if (!source.trim()) return [];
  const hits = [];
  for (const rule of RULES) {
    const re = new RegExp(rule.re.source, 'u');
    const m = re.exec(source);
    if (!m) continue;
    if (typeof rule.accept === 'function' && !rule.accept(m.index, source)) continue;
    hits.push({ kind: rule.kind, label: rule.label, at: m.index, matched: m[0] });
  }
  hits.sort((a, b) => a.at - b.at || a.kind.localeCompare(b.kind));
  const seen = new Set();
  return hits.filter((hit) => (seen.has(hit.kind) ? false : (seen.add(hit.kind), true)));
}

/** 复杂请求 = ≥2 个不同动作（C1 判定口径）。 */
export function isComplexRequest(text) { return detectIntents(text).length >= 2; }
