// C 线 · 底座第三期：≤5 步计划（DSH 2026-12-10）【L3 运行时纯规则】
// 输入：用户原话 + detectIntents 判出的动作；输出 JSON：{ steps:[{ n, action, capability, args, dependsOn }] }。
// 口径（任务卡 C1）：步骤 / 用哪个能力 / 依赖；最多 5 步；只排底座里真登记过的能力（runtime/catalog.js）。
// 关键取舍：不调模型、不猜参数——标题/任务名/时间都从原话里按规则抠，抠不出来就不把这一步排进计划
//（宁可退回普通聊天，也不替用户编一个任务名去写库）。依赖只表达「先看清单再动清单里的事」这一种真实数据依赖。
import { createHash } from 'node:crypto';
import { detectIntents, PLAN_MAX_STEPS } from './detect.js';

const WRITE_KINDS = new Set(['task_complete', 'task_cancel', 'task_reschedule']);

function clip(value, limit) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit).trim() : text;
}

export function planIdOf({ text, turnId = null }) {
  return 'plan-' + createHash('sha1').update(String(turnId || '') + '\u0000' + String(text || '')).digest('hex').slice(0, 16);
}

// 中文口语里的时间前缀（时间已经单独进 dueAt；标题只留「要办的事」）。
const LEADING_TIME_RE = /^(?:今天|明天|后天|大后天|今晚|明早|明晚|这周末|周末|上午|下午|晚上|中午|早上|凌晨|(?:周|下周|下下周)[一二三四五六日天])?(?:(?:[一二三四五六七八九十两]{1,2}|\d{1,2})[点时](?:半|(?:[一二三四五六七八九十两]{1,2}|\d{1,2})分?)?(?:钟)?)?/u;

export function extractCreateTitle(text) {
  const source = String(text || '');
  const m = /(?:提醒我一下|提醒一下我|提醒下我|提醒我|提醒一下|帮我建个?任务|建个?任务)[：:\s]*(?<title>[^。！？\n]{1,60})/u.exec(source);
  if (!m || !m.groups) return null;
  let title = m.groups.title.trim().split(/[，,；;]/u)[0].trim();
  title = title.replace(LEADING_TIME_RE, '');
  title = title.replace(/^[、的\s]+/u, '').replace(/[。！？\s]+$/u, '').trim();
  return title.length >= 2 ? clip(title, 60) : null;
}

function cleanName(value) {
  let text = String(value || '').split(/[，,。！？\n]/u).filter(Boolean).pop() || '';
  text = text.trim();
  for (let i = 0; i < 4; i += 1) {
    text = text
      .replace(/^(?:把|将)/u, '')
      .replace(/^(?:我|俺)/u, '')
      .replace(/^(?:那个|这个|那件|这件)/u, '')
      .replace(/(?:那个|这个|那件|这件|的任务|任务|的)$/u, '')
      .trim();
  }
  text = text.replace(/^[的地得]+|[的地得]+$/gu, '').trim();
  return text.length >= 2 && text.length <= 40 ? text : null;
}

export function extractTaskName(text, kind) {
  const source = String(text || '');
  const patterns = {
    reschedule: [/把(.{1,40}?)(?:那个|这个|那件|这件)?(?:改到|挪到|推到|推迟到|延迟到|改期)/u, /([^，。！？\n]{2,30}?)(?:改到|挪到|推到|推迟到|延迟到)/u],
    cancel: [/把(.{1,40}?)(?:那个|这个|那件|这件)?(?:取消|删掉|删了|撤了)/u, /([^，。！？\n]{2,30}?)(?:取消|删掉|删了)/u],
    complete: [/把?(.{1,40}?)(?:那个|这个|那件|这件)?(?:任务)?(?:做完了|办完了|完成了|搞定了|弄完了)/u, /([^，。！？\n]{2,30}?)(?:做完了|办完了|完成了)/u],
  };
  for (const re of patterns[kind] || []) {
    const m = re.exec(source);
    const name = m && cleanName(m[1]);
    if (name) return name;
  }
  return null;
}

export function extractMemoryQuery(text) {
  const source = String(text || '');
  const m = /(?:我之前说|我上次说|我上次让|记不记得|还记得|我说过|我提过)(?<rest>[^。！？\n]{1,40})/u.exec(source);
  const raw = m && m.groups ? m.groups.rest : source;
  return clip(String(raw || '').replace(/^(?:过|的|我|你|让)/u, ''), 40) || null;
}

export function extractResearch(text) {
  const source = String(text || '');
  const m = /(?:帮我)?(?:调研一下|研究一下|调研|查一下|搜一下|对比一下|帮我查|后台查)(?<subject>[^。！？\n]{0,40})/u.exec(source);
  const subject = m && m.groups ? String(m.groups.subject || '').trim() : '';
  return { name: clip(subject, 20) || clip(source, 20) || '后台调研', kind: 'research', brief: clip(source, 300) };
}

function stepFor(intent, { text, dueAt, listStepNo }) {
  switch (intent.kind) {
    case 'weather_get':
      return { capability: 'weather_get', action: '查天气', args: {}, dependsOn: [] };
    case 'news_search':
      return { capability: 'news_search', action: '查资讯', args: {}, dependsOn: [] };
    case 'plan_task_list':
      return { capability: 'plan_task_list', action: '列任务清单', args: {}, dependsOn: [] };
    case 'task_create': {
      const title = extractCreateTitle(text);
      if (!title) return null;
      return { capability: 'task_create', action: '建提醒：' + title, args: dueAt ? { title, dueAt } : { title }, dependsOn: [] };
    }
    case 'memory_search': {
      const query = extractMemoryQuery(text);
      if (!query) return null;
      return { capability: 'memory_search', action: '回忆记录：' + clip(query, 20), args: { query }, dependsOn: [] };
    }
    case 'agent_task_create': {
      const research = extractResearch(text);
      return { capability: 'agent_task_create', action: '派后台调研：' + research.name, args: research, dependsOn: [] };
    }
    case 'task_complete':
    case 'task_cancel':
    case 'task_reschedule': {
      const name = extractTaskName(text, intent.kind.replace(/^task_/u, ''));
      if (!name) return null;
      const dependsOn = listStepNo ? [listStepNo] : [];
      if (intent.kind === 'task_reschedule') {
        if (!dueAt) return null; // 没说新时间就先问，不猜
        return { capability: 'task_reschedule', action: '改时间：' + name, args: { name, dueAt }, dependsOn };
      }
      const verb = intent.kind === 'task_complete' ? '标完成：' : '取消：';
      return { capability: intent.kind, action: verb + name, args: { name }, dependsOn };
    }
    default:
      return null;
  }
}

/**
 * 组装计划；不足 2 步（或参数抠不出来）返回 null —— 调用方按普通聊天路径走，行为不变。
 * dueAt：ISO 字符串（由调用方用 dueTime.js 的单一口径算好），没有就 null（不编时间）。
 */
export function buildPlan({ text, intents = detectIntents(text), dueAt = null, turnId = null, nowMs = Date.now() } = {}) {
  const source = typeof text === 'string' ? text : '';
  const list = Array.isArray(intents) ? intents : [];
  const steps = [];
  let listStepNo = null;
  for (const intent of list) {
    if (steps.length >= PLAN_MAX_STEPS) break;
    if (!intent || !intent.kind) continue;
    const step = stepFor(intent, { text: source, dueAt, listStepNo });
    if (!step) continue;
    step.n = steps.length + 1;
    steps.push(step);
    if (intent.kind === 'plan_task_list') listStepNo = step.n;
  }
  if (steps.length < 2) return null;
  return {
    version: 1,
    planId: planIdOf({ text: source, turnId }),
    request: clip(source, 160),
    createdAt: new Date(nowMs).toISOString(),
    maxSteps: PLAN_MAX_STEPS,
    truncated: list.length > steps.length,
    steps,
  };
}

export { WRITE_KINDS };
