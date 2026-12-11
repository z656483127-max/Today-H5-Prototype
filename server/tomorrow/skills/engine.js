// 技能执行器（L2 判断层）——把用户输入交给模型，产出结构化结果。
//
// 分层边界：
// - 只 import L1 能力（lib/llm）与同批 L3 读取（./ownerDigest，单级依赖）；
// - 文档渲染（L4 documents）与任务写入（L4 owner store 经入口注入的 createTask）一律走 ctx，
//   不在本层 import，避免新增跨级边（archtest 只减不增）。
// - ctx.complete 可注入模型调用（测试/替换用），默认 lib/llm.complete。

import { complete as defaultComplete } from '../../../lib/llm.js';
import { collectOwnerDigest, digestText } from './ownerDigest.js';
import { createOwnerTask } from './ownerTasks.js';
import { MEETING_SYSTEM, WEEKLY_SYSTEM, TODO_SYSTEM, TABLE_SYSTEM, DRAFT_SYSTEM, REVIEW_SYSTEM } from '../prompts/files.js';

const MAX_TOKENS = 1800;
const TEMPERATURE = 0.2;

function stripCodeFences(text) {
  const raw = String(text || '').trim();
  const match = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i.exec(raw);
  return (match ? match[1] : raw).trim();
}

async function ask(ctx, { system, user, maxTokens = MAX_TOKENS }) {
  const complete = ctx && typeof ctx.complete === 'function' ? ctx.complete : defaultComplete;
  let result;
  try {
    result = await complete({
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: TEMPERATURE,
      maxTokens,
      thinking: false,
    });
  } catch (error) {
    return { ok: false, code: 'skill.model_error', text: '模型调用失败：' + String((error && error.message) || error).slice(0, 160) };
  }
  if (!result || result.ok === false) {
    const reason = (result && (result.message || result.code)) || '无返回';
    return { ok: false, code: 'skill.model_unavailable', text: '模型暂时不可用（' + String(reason).slice(0, 120) + '），稍后再试。' };
  }
  if (result.mocked) {
    return { ok: false, code: 'skill.model_unavailable', text: '当前环境没有接入真实模型，这个技能需要模型能力才能执行。' };
  }
  const text = stripCodeFences(result.content);
  if (!text) {
    return { ok: false, code: 'skill.empty_output', text: '模型没有返回内容，请把需求补充得更具体一点再试。' };
  }
  return { ok: true, text };
}

function inputOf(args, key, label) {
  const value = args && args[key];
  if (typeof value !== 'string' || !value.trim()) return { ok: false, code: 'skill.invalid_input', text: '还缺内容：' + label + '。补充后我再执行。' };
  return { ok: true, text: value.trim() };
}

function tableLines(text) {
  return String(text || '').split(/\r?\n/).filter((line) => /^\s*\|.*\|\s*$/.test(line));
}

/** 从模型输出里抽出 Markdown 表格（含表头/分隔行/数据行）。抽不到返回 null。 */
export function extractMarkdownTable(text) {
  const lines = tableLines(text);
  if (lines.length < 2) return null;
  const first = lines[0];
  const second = lines[1];
  if (!/^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(second)) return null;
  const body = lines.slice(2);
  return [first, second, ...body].join('\n');
}

function stepsFromChecklist(text) {
  const steps = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*[-*]\s*\[[ xX]?\]\s*(.+)$/.exec(line) || /^\s*\d+[.、)]\s*(.+)$/.exec(line);
    if (match && match[1].trim()) steps.push(match[1].trim());
    if (steps.length >= 5) break;
  }
  return steps;
}

// 写待办：优先用入口注入的 ctx.createTask（正常应用层实现），失败时回落到 L3 写入口。
// 两条路都失败 → 如实告诉用户“没写成”，不假装成功。
async function writeTaskStep(ctx, input) {
  if (ctx && typeof ctx.createTask === 'function') {
    try {
      const response = await ctx.createTask(input);
      if (response && response.ok) return true;
    } catch {
      /* 注入实现失败：走回落 */
    }
  }
  if (ctx && typeof ctx.actor === 'string' && ctx.actor.trim()) {
    const response = createOwnerTask(ctx.actor, input);
    if (response && response.ok) return true;
  }
  return false;
}

const RUNNERS = {
  async meeting_minutes(args, ctx) {
    const transcript = inputOf(args, 'transcript', '会议记录原文');
    if (!transcript.ok) return transcript;
    const head = [
      args.title ? '会议标题：' + args.title : '',
      args.attendees ? '参会人：' + args.attendees : '',
      '会议记录：',
      transcript.text,
    ].filter(Boolean).join('\n');
    const result = await ask(ctx, { system: MEETING_SYSTEM, user: head });
    if (!result.ok) return result;
    return { ok: true, text: result.text, data: { structure: '议题与讨论/结论/待办' } };
  },

  async weekly_report(args, ctx) {
    const points = inputOf(args, 'points', '这周做的事/要点');
    if (!points.ok) return points;
    const user = [
      args.audience ? '读者：' + args.audience : '',
      '本周工作要点：',
      points.text,
    ].filter(Boolean).join('\n');
    const result = await ask(ctx, { system: WEEKLY_SYSTEM, user });
    if (!result.ok) return result;
    return { ok: true, text: result.text, data: { audience: args.audience || null } };
  },

  async todo_breakdown(args, ctx) {
    const task = inputOf(args, 'task', '要拆解的一件事');
    if (!task.ok) return task;
    const user = [
      '要拆解的事：' + task.text,
      args.deadline ? '截止时间/节点：' + args.deadline : '',
    ].filter(Boolean).join('\n');
    const result = await ask(ctx, { system: TODO_SYSTEM, user });
    if (!result.ok) return result;
    const steps = stepsFromChecklist(result.text);
    let text = result.text;
    const created = [];
    if (args.createTasks === true && steps.length) {
      for (const step of steps) {
        const written = await writeTaskStep(ctx, { title: step.slice(0, 120), dueAt: args.deadline || undefined });
        if (written) created.push(step);
      }
      text += created.length === steps.length
        ? '\n\n已写入待办：' + created.length + ' 条。'
        : created.length === 0
          ? '\n\n待办这次没写成（任务存储写入失败），以上步骤可直接复制使用。'
          : '\n\n已写入待办：' + created.length + '/' + steps.length + ' 条（其余写入失败，可手动添加）。';
    }
    return { ok: true, text, data: { steps, createdCount: created.length } };
  },

  async data_table(args, ctx) {
    const description = inputOf(args, 'description', '数据描述/原始数据');
    if (!description.ok) return description;
    const user = [
      args.title ? '表格标题：' + args.title : '',
      '数据描述：',
      description.text,
    ].filter(Boolean).join('\n');
    const result = await ask(ctx, { system: TABLE_SYSTEM, user });
    if (!result.ok) return result;
    const table = extractMarkdownTable(result.text);
    const data = { table: table || null };
    let text = result.text;
    if (!table) {
      return { ok: true, text, data };
    }
    if (typeof ctx.generateDocument !== 'function') {
      text += '\n\n（当前入口没接入 Excel 导出，上面的表格可直接复制使用。）';
      return { ok: true, text, data };
    }
    try {
      const generated = await ctx.generateDocument({
        format: 'xlsx',
        title: String(args.title || '数据表格').slice(0, 60),
        markdown: table,
      });
      if (generated && generated.ok) {
        const size = generated.buffer && Number.isFinite(generated.buffer.length) ? generated.buffer.length : null;
        data.filename = generated.filename;
        data.mime = generated.mime;
        data.size = size;
        text += '\n\n已生成 Excel 文件：' + generated.filename + (size === null ? '' : '（' + size + ' 字节）') + '。';
      } else {
        text += '\n\n（Excel 这次没生成：' + String((generated && generated.message) || '渲染不可用').slice(0, 120) + '，上面的表格可直接复制使用。）';
      }
    } catch (error) {
      text += '\n\n（Excel 生成失败：' + String((error && error.message) || error).slice(0, 120) + '，上面的表格可直接复制使用。）';
    }
    return { ok: true, text, data };
  },

  async message_draft(args, ctx) {
    const intent = inputOf(args, 'intent', '想表达的意思/要达成的目的');
    if (!intent.ok) return intent;
    const channel = args.channel === 'message' ? 'message' : 'email';
    const user = [
      '渠道：' + (channel === 'email' ? '邮件' : '即时消息'),
      args.recipient ? '收件人/称呼对象：' + args.recipient : '',
      args.tone ? '语气：' + args.tone : '',
      '要表达的意思：' + intent.text,
    ].filter(Boolean).join('\n');
    const result = await ask(ctx, { system: DRAFT_SYSTEM, user });
    if (!result.ok) return result;
    return { ok: true, text: result.text, data: { channel } };
  },

  async daily_review(args, ctx) {
    const actor = ctx && typeof ctx.actor === 'string' ? ctx.actor.trim() : '';
    if (!actor) {
      return {
        ok: false,
        code: 'skill.actor_required',
        text: '每日复盘要读取你今天的任务和记忆，但当前入口拿不到你的账号上下文。可以在「我的」页入口重试，或把今天做的事直接告诉我，我再帮你复盘。',
      };
    }
    const digest = typeof ctx.collectDigest === 'function' ? ctx.collectDigest(actor) : collectOwnerDigest(actor);
    if (!digest.ok) {
      return { ok: false, code: digest.code || 'skill.digest_unavailable', text: '今天的任务和记忆读取失败：' + (digest.message || '存储不可用') };
    }
    if (!digest.tasks.length && !digest.memories.length) {
      return {
        ok: false,
        code: 'skill.no_data',
        text: '今天没读到你的任务或记忆记录，暂时没东西可复盘。你可以把今天做的事简述给我，我再帮你整理。',
      };
    }
    const user = [
      digestText(digest),
      args.focus ? '\n想重点看的角度：' + args.focus : '',
    ].filter(Boolean).join('\n');
    const result = await ask(ctx, { system: REVIEW_SYSTEM, user });
    if (!result.ok) return result;
    return {
      ok: true,
      text: result.text,
      data: { date: digest.date, taskCount: digest.tasks.length, memoryCount: digest.memories.length, notes: digest.notes },
    };
  },
};

export const SKILL_EXECUTOR_IDS = Object.freeze(Object.keys(RUNNERS));

/** 统一执行入口：按 skill.executor 找执行器；未知执行器显式失败。 */
export async function runSkill(skill, args, ctx = {}) {
  const executorId = skill && (skill.executor || skill.id);
  const runner = RUNNERS[executorId];
  if (typeof runner !== 'function') {
    return { ok: false, code: 'skill.executor_missing', text: '技能执行器未注册：' + String(executorId || 'unknown') };
  }
  return runner(args || {}, ctx || {});
}

export { RUNNERS as SKILL_RUNNERS, stripCodeFences };
