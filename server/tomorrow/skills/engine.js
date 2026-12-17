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

// 写待办：只允许一个写入入口，绝不“失败后换一条路再写一遍”。
// - 只要入口注入了 ctx.createTask（正常应用层路径），就只调用它一次：无论返回 ok:false、抛异常，
//   还是响应形状无法判断，都绝不再回落 createOwnerTask 或其他写入口。否则可能把已落库的任务
//   再建一份（重复），或绕过明确的拒绝（如积压上限/权限拒绝）。
// - 仅当 ctx 完全没有 createTask（旧调用方）时，才沿用 createOwnerTask(ctx.actor, input) 回退。
//
// 写入结果按“证据”区分，不是所有非 ok 都等于“没写成”：
//   written : ok:true → 任务已完整写入；
//   partial : ok:false 但响应带已在库证据（created:true / task.id / task.taskId / taskId）
//             → 任务本体已创建、部分信息（如截止时间）或收尾失败；不重写，如实说明“已创建但不完整”；
//   failed  : 明确的 ok:false 且没有任何已写入证据（纯失败/拒绝）→ 未写入；
//   unknown : 抛异常或响应无法确认 → 可能已写入；不重试、不报成功，提示用户去任务页核对。
const WRITE_OUTCOMES = Object.freeze({ WRITTEN: 'written', PARTIAL: 'partial', FAILED: 'failed', UNKNOWN: 'unknown' });

function responseTaskId(response) {
  if (!response || typeof response !== 'object') return null;
  const task = response.task && typeof response.task === 'object' ? response.task : null;
  const candidates = [task && task.id, task && task.taskId, response.taskId];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 120);
  }
  return null;
}

/** 把一次 createTask 响应归类为 written / partial / failed / unknown（纯函数，便于测试与复用）。 */
export function classifyTaskWriteResponse(response) {
  if (!response || typeof response !== 'object') {
    return { outcome: WRITE_OUTCOMES.UNKNOWN, source: 'createTask', code: 'skill.write_unconfirmed', taskId: null };
  }
  const taskId = responseTaskId(response);
  // 只有明确的 ok:true 才算“已写入”；其它非布尔值无法确认 → 走 unknown，不报成功。
  if (response.ok === true) {
    return { outcome: WRITE_OUTCOMES.WRITTEN, source: 'createTask', code: null, taskId };
  }
  if (response.ok === false) {
    if (response.created === true || taskId) {
      // 明确失败但响应已给出“任务在库”的证据：只算部分写入，绝不重写或当未建。
      return { outcome: WRITE_OUTCOMES.PARTIAL, source: 'createTask', code: 'skill.task_created_partial', taskId };
    }
    return {
      outcome: WRITE_OUTCOMES.FAILED,
      source: 'createTask',
      code: typeof response.code === 'string' && response.code ? response.code : null,
      taskId: null,
    };
  }
  // ok 缺失/不是布尔值：无法确认是否写入 → unknown，不重试、不报成功。
  return { outcome: WRITE_OUTCOMES.UNKNOWN, source: 'createTask', code: 'skill.write_unconfirmed', taskId };
}

/**
 * 写一条待办并返回结构化结果：{ outcome, source, code, taskId, message? }。
 * 关键不变量：ctx.createTask 存在时，本函数无论结果如何都不会调用 createOwnerTask（也不重试）。
 */
export async function writeTaskStep(ctx, input) {
  const injected = ctx ? ctx.createTask : undefined;
  if (typeof injected === 'function') {
    let response;
    try {
      // 每个步骤只调用一次；不做任何自动重试。用 .call(ctx, ...) 保留 method-style ctx 的 this 绑定
      // （等价于原 ctx.createTask(input)；先取出函数再裸调会丢失 this，导致依赖 this 的实现失败）。
      response = await injected.call(ctx, input);
    } catch (error) {
      // 已尝试注入入口：可能已写入但没拿到确认；绝不回落第二写入口。
      return {
        outcome: WRITE_OUTCOMES.UNKNOWN,
        source: 'createTask',
        code: 'skill.write_outcome_unknown',
        taskId: null,
        message: String((error && error.message) || error).slice(0, 160),
      };
    }
    return classifyTaskWriteResponse(response);
  }
  if (injected !== undefined && injected !== null) {
    // 声明了 createTask 却不是函数：入口配置异常，同样绝不回退第二写入口（结果无法确认）。
    return { outcome: WRITE_OUTCOMES.UNKNOWN, source: 'createTask', code: 'skill.create_task_invalid', taskId: null };
  }
  // 仅当 ctx 完全没有 createTask（未声明 / null / undefined）时才允许旧回退。
  if (ctx && typeof ctx.actor === 'string' && ctx.actor.trim()) {
    try {
      const response = createOwnerTask(ctx.actor, input);
      return { ...classifyTaskWriteResponse(response), source: 'owner_fallback' };
    } catch (error) {
      return {
        outcome: WRITE_OUTCOMES.UNKNOWN,
        source: 'owner_fallback',
        code: 'skill.write_outcome_unknown',
        taskId: null,
        message: String((error && error.message) || error).slice(0, 160),
      };
    }
  }
  return { outcome: WRITE_OUTCOMES.FAILED, source: 'none', code: 'skill.write_unavailable', taskId: null };
}

function writeStatusOf(total, counts) {
  if (!total) return 'not_requested';
  if (counts.written === total) return 'written';
  if (counts.unknown > 0) return 'unknown';
  if (counts.failed === total || counts.written + counts.partial === 0) return 'failed';
  return 'partial';
}

// todo_breakdown 写入后的追加文案：数字与结果一一对应；既有三类文案逐字兼容，
// partial / unknown 再也不冒充“全部写好”或“全部没写成”。
function todoWriteSummary(total, counts) {
  const { written, partial, failed, unknown } = counts;
  const confirmed = written + partial;
  if (written === total) return '\n\n已写入待办：' + total + ' 条。';
  if (failed === total) return '\n\n待办这次没写成（任务存储写入失败），以上步骤可直接复制使用。';
  if (partial === 0 && unknown === 0 && written > 0) {
    return '\n\n已写入待办：' + written + '/' + total + ' 条（其余写入失败，可手动添加）。';
  }
  const notes = [];
  if (partial > 0) notes.push('其中 ' + partial + ' 条已创建但部分信息（如截止时间）未写入，请到任务页核对');
  if (failed > 0) notes.push(failed + ' 条写入失败，可手动添加');
  if (unknown > 0) notes.push(unknown + ' 条写入结果未确认（可能已创建，请先到任务页核对，不要重复添加）');
  if (confirmed > 0) {
    // 有 partial 时不能声称“已全部写好”：只报“已创建”，并附上未写入/失败/未确认说明。
    const head = partial > 0
      ? '待办已创建：' + confirmed + '/' + total + ' 条'
      : '已写入待办：' + confirmed + '/' + total + ' 条';
    return '\n\n' + head + '；' + notes.join('；') + '。';
  }
  if (unknown === 0) {
    return '\n\n待办这次没写成：' + failed + ' 条写入失败，可手动添加；以上步骤可直接复制使用。';
  }
  if (failed === 0) {
    return '\n\n待办写入情况未确认：' + unknown + ' 条可能已创建，请先到任务页核对，不要重复添加；以上步骤可直接复制使用。';
  }
  // 既有失败又有 unknown：可能已有任务落库，绝不能一句“没写成”把整批当失败（也不谎称写入成功）。
  return '\n\n待办这次有 ' + failed + ' 条写入失败；另有 ' + unknown + ' 条写入结果未确认（可能已创建，请先到任务页核对，不要重复添加）；以上步骤可直接复制使用。';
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
    const counts = { written: 0, partial: 0, failed: 0, unknown: 0 };
    const writeResults = [];
    const willWrite = args.createTasks === true && steps.length > 0;
    if (willWrite) {
      for (const step of steps) {
        // 每个步骤只尝试写一次；入口选择/失败归类全部在 writeTaskStep 内（绝不二次写入/自动重试）。
        const write = await writeTaskStep(ctx, { title: step.slice(0, 120), dueAt: args.deadline || undefined });
        const outcome = write && write.outcome === 'written'
          ? 'written'
          : write && write.outcome === 'partial'
            ? 'partial'
            : write && write.outcome === 'failed'
              ? 'failed'
              : 'unknown';
        counts[outcome] += 1;
        writeResults.push({ title: step, outcome, ...(write && write.taskId ? { taskId: write.taskId } : {}) });
      }
      text += todoWriteSummary(steps.length, counts);
    }
    return {
      ok: true,
      text,
      data: {
        steps,
        // createdCount = 已确认在库（完整写入 written + 部分写入 partial）；不是“调用次数”。
        createdCount: counts.written + counts.partial,
        writtenCount: counts.written,
        partialCount: counts.partial,
        failedCount: counts.failed,
        unknownCount: counts.unknown,
        writeStatus: writeStatusOf(willWrite ? steps.length : 0, counts),
        ...(willWrite ? { writeResults } : {}),
      },
    };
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
