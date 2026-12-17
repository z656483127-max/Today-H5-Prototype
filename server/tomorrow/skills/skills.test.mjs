// 技能（Skills）最小验收测试：清单/参数校验/分发/执行器/工具接线。
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// task-45：写待办测试需要覆盖“无 ctx.createTask 时旧回退 createOwnerTask 仍工作”，
// 该回退会真实写入 owner 任务存储。必须在导入 engine/store 之前把存储指向独立临时目录
// （JSON 后端，不依赖 node:sqlite，也不碰仓库 data/ 或任何真实用户数据）。
const ISOLATED_STORE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-write-'));
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = path.join(ISOLATED_STORE_DIR, 'store');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';

const { SKILLS, executeSkill, findSkill, findSkillByTool, listSkills, skillToolDefinitions, skillToolNames } = await import('../../../lib/skills.js');
const { TOOLS, TOOL_RISK, executeTool } = await import('../../../lib/tools.js');
const {
  SKILL_EXECUTOR_IDS, extractMarkdownTable, runSkill, writeTaskStep, classifyTaskWriteResponse,
} = await import('./engine.js');
const { store } = await import('../../../server/store/index.js');

test.after(() => {
  try { fs.rmSync(ISOLATED_STORE_DIR, { recursive: true, force: true }); } catch { /* 临时目录清理失败不影响结果 */ }
});

const fakeComplete = (content) => async () => ({ content, mocked: false, toolCalls: [], usage: {}, reasoning: '' });

function skill(id) {
  const found = findSkill(id);
  assert.ok(found, '技能声明存在：' + id);
  return found;
}

test('技能清单：6 个内置技能，id/工具名唯一，参数 schema 合法', () => {
  assert.ok(SKILLS.length >= 4 && SKILLS.length <= 6, '内测先做 4-6 个技能，实际 ' + SKILLS.length);
  const ids = new Set(SKILLS.map((s) => s.id));
  const tools = new Set(skillToolNames());
  assert.equal(ids.size, SKILLS.length, '技能 id 必须唯一');
  assert.equal(tools.size, SKILLS.length, '工具名必须唯一');
  for (const s of SKILLS) {
    assert.match(s.id, /^[a-z][a-z0-9_]+$/);
    assert.equal(s.toolName, 'skill_' + s.id);
    assert.ok(s.name && s.description && s.whenToUse, s.id + ' 需要名称/说明/触发语');
    assert.equal(s.params.type, 'object');
    assert.ok(s.params.properties && typeof s.params.properties === 'object');
    assert.ok(Array.isArray(s.params.required));
    assert.ok(Array.isArray(s.examples) && s.examples.length > 0);
  }
});

test('清单接口视图：每条带 object/名称/参数/示例，且不暴露内部执行器实现', () => {
  const items = listSkills();
  assert.equal(items.length, SKILLS.length);
  for (const item of items) {
    assert.equal(item.object, 'skill');
    assert.equal(item.enabled, true);
    assert.equal(item.source, 'builtin');
    assert.ok(item.params && item.description);
    assert.ok(Array.isArray(item.examples));
  }
});

test('工具定义：OpenAI function 结构，包含全部 skill_* 工具', () => {
  const defs = skillToolDefinitions();
  assert.equal(defs.length, SKILLS.length);
  const toolsInLib = new Set(TOOLS.map((tool) => tool.function.name));
  for (const def of defs) {
    assert.equal(def.type, 'function');
    assert.match(def.function.name, /^skill_/);
    assert.ok(def.function.description.length > 10);
    assert.ok(toolsInLib.has(def.function.name), 'TOOLS 应包含 ' + def.function.name);
    assert.equal(TOOL_RISK[def.function.name], 'low');
  }
});

test('声明与执行器一一对应（engine 注册表覆盖清单）', () => {
  const declared = SKILLS.map((s) => s.executor).sort();
  assert.deepEqual([...SKILL_EXECUTOR_IDS].sort(), declared);
});

test('参数校验：缺必填参数与超长输入都显式失败，不调执行器', async () => {
  let called = 0;
  const ctx = { runSkill: async () => { called += 1; return { ok: true, text: '不该执行' }; } };
  const missing = await executeSkill('skill_meeting_minutes', {}, ctx);
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'skill.invalid_input');
  assert.match(missing.text, /会议记录/);

  const tooLong = await executeSkill('skill_meeting_minutes', { transcript: 'x'.repeat(20001) }, ctx);
  assert.equal(tooLong.ok, false);
  assert.equal(tooLong.code, 'skill.input_too_long');

  const unknown = await executeSkill('skill_nope', {}, ctx);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'skill.unknown');
  assert.equal(called, 0);
});

test('分发：ctx.runSkill 注入优先，结果补齐 skill data', async () => {
  const seen = [];
  const result = await executeSkill('skill_message_draft', { intent: '请假一天' }, {
    runSkill: async (s, args) => { seen.push([s.id, args.intent]); return { ok: true, text: '主题：请假' }; },
  });
  assert.equal(result.ok, true);
  assert.equal(result.text, '主题：请假');
  assert.deepEqual(result.data, { skill: 'message_draft' });
  assert.deepEqual(seen, [['message_draft', '请假一天']]);
});

test('会议纪要：模型返回结构化纪要，去掉代码块围栏', async () => {
  const reply = '```markdown\n## 会议信息\n- 标题：首页改版\n\n## 结论\n- 下周一上灰度\n\n## 待办\n| 事项 | 负责人 | 时间 |\n| --- | --- | --- |\n| 出灰度方案 | 待定 | 待定 |\n```';
  const result = await runSkill(skill('meeting_minutes'), { transcript: '今天过了首页改版，结论下周一灰度。' }, { complete: fakeComplete(reply) });
  assert.equal(result.ok, true);
  assert.doesNotMatch(result.text, /```/);
  assert.match(result.text, /## 结论/);
  assert.match(result.text, /\| 事项 \| 负责人 \| 时间 \|/);
  assert.equal(result.data.structure, '议题与讨论/结论/待办');
});

test('周报：使用用户要点生成四段式正文', async () => {
  const result = await runSkill(skill('weekly_report'), { points: '完成登录改版；首页性能进行中' }, {
    complete: fakeComplete('## 本周完成\n- 完成登录改版\n\n## 进行中\n- 首页性能\n\n## 风险与需要支持\n- 暂无\n\n## 下周计划\n- 上线灰度'),
  });
  assert.equal(result.ok, true);
  assert.match(result.text, /## 本周完成/);
  assert.match(result.text, /## 下周计划/);
});

test('待办拆解：解析出步骤；createTasks=true 时写入待办并如实计数', async () => {
  const reply = '- [ ] 确定评审目标与范围（完成标准：写清 3 个问题）\n- [ ] 收齐材料（完成标准：3 份文档就位）\n- [ ] 预约会议室（完成标准：收到日历确认）';
  const created = [];
  const result = await runSkill(skill('todo_breakdown'), { task: '准备下周产品评审', createTasks: true }, {
    complete: fakeComplete(reply),
    createTask: async ({ title }) => { created.push(title); return { ok: true }; },
  });
  assert.equal(result.ok, true);
  assert.equal(result.data.steps.length, 3);
  assert.deepEqual(created, result.data.steps);
  assert.match(result.text, /已写入待办：3 条/);

  const withoutWrite = await runSkill(skill('todo_breakdown'), { task: '准备评审' }, {
    complete: fakeComplete(reply),
    createTask: async () => { throw new Error('不应调用'); },
  });
  assert.equal(withoutWrite.data.createdCount, 0);
});

test('数据表格：抽出 Markdown 表格，走 ctx.generateDocument 出 xlsx 文件', async () => {
  const reply = '| 渠道 | 访问 | 订单 |\n| --- | --- | --- |\n| A | 1200 | 36 |\n| B | 800 | 20 |\n\n说明：统计口径为本周。';
  const calls = [];
  const result = await runSkill(skill('data_table'), { description: 'A 渠道 1200 访问 36 单，B 渠道 800 访问 20 单', title: '渠道转化' }, {
    complete: fakeComplete(reply),
    generateDocument: async (input) => {
      calls.push(input);
      return { ok: true, filename: '渠道转化.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('xlsx') };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].format, 'xlsx');
  assert.equal(calls[0].title, '渠道转化');
  assert.match(calls[0].markdown, /^\| 渠道 \| 访问 \| 订单 \|/);
  assert.equal(result.data.filename, '渠道转化.xlsx');
  assert.equal(result.data.size, 4);
  assert.match(result.text, /已生成 Excel 文件/);

  assert.equal(extractMarkdownTable('没有表格'), null);
  assert.equal(extractMarkdownTable('| a |\n| b |'), null);
});

test('邮件草稿：按渠道生成，缺必填如实失败', async () => {
  const email = await runSkill(skill('message_draft'), { intent: '下周三请假一天，工作已交接给小李', channel: 'email', tone: '正式' }, {
    complete: fakeComplete('主题：请假申请\n\n王总好：\n我下周三因个人事务请假一天，手头工作已交接给小李。\n\n我'),
  });
  assert.equal(email.ok, true);
  assert.match(email.text, /主题：/);
  assert.equal(email.data.channel, 'email');

  const missing = await runSkill(skill('message_draft'), {}, { complete: fakeComplete('x') });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'skill.invalid_input');
});

test('每日复盘：无账号上下文时显式失败（不编造数据）；有数据时生成复盘', async () => {
  const noActor = await runSkill(skill('daily_review'), {}, { complete: fakeComplete('不该执行') });
  assert.equal(noActor.ok, false);
  assert.equal(noActor.code, 'skill.actor_required');

  const withData = await runSkill(skill('daily_review'), { focus: '时间花在哪' }, {
    actor: 'beta05',
    collectDigest: () => ({
      ok: true,
      date: '2026-12-03',
      tasks: [{ title: '登录改版', status: 'running', disposition: null, progress: 40, dueAt: null, completed: false }],
      memories: [{ text: '决定下周一上灰度', type: 'decision' }],
      notes: [],
    }),
    complete: fakeComplete('## 今天做了什么\n- 推进登录改版\n\n## 卡在哪\n- 接口联调'),
  });
  assert.equal(withData.ok, true);
  assert.equal(withData.data.taskCount, 1);
  assert.equal(withData.data.memoryCount, 1);
  assert.match(withData.text, /## 今天做了什么/);

  const empty = await runSkill(skill('daily_review'), {}, {
    actor: 'beta05',
    collectDigest: () => ({ ok: true, date: '2026-12-03', tasks: [], memories: [], notes: [] }),
    complete: fakeComplete('不该执行'),
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'skill.no_data');
});

test('工具执行入口：executeTool 路由到技能并透传 ctx', async () => {
  const result = await executeTool('skill_meeting_minutes', { transcript: '甲说做 A，乙说要先测试。' }, {
    runSkill: async (s) => ({ ok: true, text: '## 结论\n- 先测试' }),
  });
  assert.equal(result.ok, true);
  assert.match(result.text, /## 结论/);
  assert.equal(result.data.skill, 'meeting_minutes');
});

test('未知工具仍走原有默认失败路径', async () => {
  const result = await executeTool('skill_unknown_xyz', {}, {});
  assert.equal(result.ok, false);
  assert.equal(result.code, 'skill.unknown');
});

test('findSkillByTool 支持 id 与 toolName 两种写法', () => {
  assert.equal(findSkillByTool('skill_weekly_report').id, 'weekly_report');
  assert.equal(findSkillByTool('weekly_report').id, 'weekly_report');
  assert.equal(findSkillByTool('nope'), null);
});

// ---------------------------------------------------------------------------
// task-45：Skills 写待办安全（单一写入口 / partial / unknown 如实汇报）
// 说明：以上/以下所有写入测试的 owner 存储都在 ISOLATED_STORE_DIR 临时目录；
//      断言 createOwnerTask 未被调用时，直接核对隔离 store 的任务数（真实回退会多出带 skill 标签的任务）。
// ---------------------------------------------------------------------------

test('写入安全：ctx.createTask 抛错后绝不回退 createOwnerTask（不重复写），todo 按未知如实汇报', async () => {
  const actor = 'skills-unknown-actor';
  const titles = ['未知结果步骤一', '未知结果步骤二'];
  const reply = titles.map((t) => '- [ ] ' + t).join('\n');
  const before = store.tasks.list().length;
  const calls = [];
  const result = await runSkill(skill('todo_breakdown'), { task: '验证未知结果', createTasks: true }, {
    complete: fakeComplete(reply),
    actor,
    createTask: async (input) => { calls.push(input.title); throw new Error('write timed out'); },
  });
  assert.deepEqual(calls, titles, '每一步只尝试一次，不自动重试');
  assert.equal(store.tasks.list().length, before, 'throw 后不得回落 createOwnerTask 再写一份');
  assert.equal(result.ok, true, '拆解本身成功，写入结果在 data/text 中如实标注');
  assert.equal(result.data.createdCount, 0);
  assert.equal(result.data.writtenCount, 0);
  assert.equal(result.data.partialCount, 0);
  assert.equal(result.data.failedCount, 0);
  assert.equal(result.data.unknownCount, 2);
  assert.equal(result.data.writeStatus, 'unknown');
  assert.deepEqual(result.data.writeResults.map((x) => x.outcome), ['unknown', 'unknown']);
  assert.match(result.text, /待办写入情况未确认：2 条可能已创建，请先到任务页核对，不要重复添加/);
  assert.doesNotMatch(result.text, /已写入待办：/);
  assert.doesNotMatch(result.text, /待办这次没写成/);
});

test('写入安全：ctx.createTask 明确 ok:false（无已写证据）判失败且不回退 createOwnerTask，不绕过拒绝', async () => {
  const actor = 'skills-rejected-actor';
  const titles = ['被拒绝步骤一', '被拒绝步骤二'];
  const reply = titles.map((t) => '- [ ] ' + t).join('\n');
  const before = store.tasks.list().length;
  const calls = [];
  const result = await runSkill(skill('todo_breakdown'), { task: '验证明确拒绝', createTasks: true }, {
    complete: fakeComplete(reply),
    actor,
    createTask: async (input) => {
      calls.push(input.title);
      return { ok: false, code: 'queue_capacity_exceeded', message: '未完成任务积压已达上限' };
    },
  });
  assert.deepEqual(calls, titles, '每步只尝试一次');
  assert.equal(store.tasks.list().length, before, '明确拒绝/失败后不得回退 createOwnerTask 绕过拒绝');
  assert.equal(result.data.createdCount, 0);
  assert.equal(result.data.partialCount, 0);
  assert.equal(result.data.failedCount, 2);
  assert.equal(result.data.unknownCount, 0);
  assert.equal(result.data.writeStatus, 'failed');
  assert.ok(result.text.endsWith('待办这次没写成（任务存储写入失败），以上步骤可直接复制使用。'));
});

test('写入安全：ok:false+created:true（或 task.id）视为部分已写——不重写不回落，文案如实说明已创建但不完整', async () => {
  const actor = 'skills-partial-actor';
  const before = store.tasks.list().length;
  const calls = [];
  const result = await runSkill(skill('todo_breakdown'), { task: '验证部分写入', createTasks: true }, {
    complete: fakeComplete('- [ ] 截止时间写入失败的任务'),
    actor,
    createTask: async (input) => {
      calls.push(input.title);
      return {
        ok: false,
        created: true,
        task: { id: 'task-created-1', taskId: 'task-created-1', title: input.title, status: 'queued' },
        message: '任务已创建，但截止时间没写进任务：写入失败',
      };
    },
  });
  assert.equal(calls.length, 1, '已创建的任务不得重写');
  assert.equal(store.tasks.list().length, before, '已有 created 证据时不得回落 createOwnerTask 另建');
  assert.equal(result.ok, true);
  assert.equal(result.data.createdCount, 1, 'createdCount=确认在库（含部分写入）');
  assert.equal(result.data.writtenCount, 0);
  assert.equal(result.data.partialCount, 1);
  assert.equal(result.data.failedCount, 0);
  assert.equal(result.data.unknownCount, 0);
  assert.equal(result.data.writeStatus, 'partial');
  assert.equal(result.data.writeResults[0].outcome, 'partial');
  assert.equal(result.data.writeResults[0].taskId, 'task-created-1');
  assert.match(result.text, /待办已创建：1\/1 条；其中 1 条已创建但部分信息（如截止时间）未写入，请到任务页核对/);
  assert.doesNotMatch(result.text, /已写入待办：1 条。/);
  assert.doesNotMatch(result.text, /待办这次没写成/);

  // 没有 created:true、但带 task.id 证据的 ok:false 同样只算部分已写，不重写。
  const calls2 = [];
  const result2 = await runSkill(skill('todo_breakdown'), { task: '验证 task.id 证据', createTasks: true }, {
    complete: fakeComplete('- [ ] 带 task.id 证据的任务'),
    actor,
    createTask: async (input) => {
      calls2.push(input.title);
      return { ok: false, task: { id: 'task-by-id-2', title: input.title, status: 'queued' }, message: '任务已创建，但收尾失败' };
    },
  });
  assert.equal(calls2.length, 1, '带 task.id 证据时不得重写');
  assert.equal(store.tasks.list().length, before, '带 task.id 证据时不得回落 createOwnerTask 另建');
  assert.equal(result2.data.createdCount, 1);
  assert.equal(result2.data.partialCount, 1);
  assert.equal(result2.data.writeStatus, 'partial');
  assert.equal(result2.data.writeResults[0].taskId, 'task-by-id-2');
  assert.match(result2.text, /待办已创建：1\/1 条/);
});

test('todo 写入汇报：部分成功/部分失败/未知/部分写入混合时计数与文案真实（不谎称全部完成或全部失败）', async () => {
  const run = async (label, steps, responses) => {
    const reply = steps.map((t) => '- [ ] ' + t).join('\n');
    let index = 0;
    const calls = [];
    const before = store.tasks.list().length;
    const result = await runSkill(skill('todo_breakdown'), { task: label, createTasks: true }, {
      complete: fakeComplete(reply),
      actor: 'skills-mix-' + label,
      createTask: async (input) => {
        calls.push(input.title);
        const next = responses[index];
        index += 1;
        if (typeof next === 'function') return next(input);
        return next;
      },
    });
    assert.deepEqual(calls, steps, label + '：每步只调用一次 createTask（不重试）');
    assert.equal(store.tasks.list().length, before, label + '：不回落旧写入入口');
    return result;
  };
  const OK = (id, title) => ({ ok: true, task: { id, title, status: 'queued' } });
  const REJECT = { ok: false, code: 'queue_capacity_exceeded', message: '积压已达上限' };
  const THROW = async () => { throw new Error('network reset'); };
  const PARTIAL = (id) => ({ ok: false, created: true, task: { id, taskId: id, title: '部分写入', status: 'queued' }, message: '任务已创建，但截止时间没写进任务：写入失败' });

  // 1) 既有兼容：部分完整写入 + 其余失败 → 保留原文案。
  const legacyPartial = await run('旧部分失败', ['旧部分甲', '旧部分乙'], [OK('t-a', '旧部分甲'), REJECT]);
  assert.equal(legacyPartial.data.createdCount, 1);
  assert.equal(legacyPartial.data.failedCount, 1);
  assert.equal(legacyPartial.data.unknownCount, 0);
  assert.equal(legacyPartial.data.writeStatus, 'partial');
  assert.ok(legacyPartial.text.endsWith('已写入待办：1/2 条（其余写入失败，可手动添加）。'));

  // 2) 有成功、有未知、无失败：不能写“其余写入失败”，也不能声称全部完成。
  const withUnknown = await run('成功加未知', ['成功甲', '未知乙'], [OK('t-b', '成功甲'), THROW]);
  assert.equal(withUnknown.data.createdCount, 1);
  assert.equal(withUnknown.data.failedCount, 0);
  assert.equal(withUnknown.data.unknownCount, 1);
  assert.equal(withUnknown.data.writeStatus, 'unknown');
  assert.match(withUnknown.text, /已写入待办：1\/2 条；1 条写入结果未确认（可能已创建，请先到任务页核对，不要重复添加）。$/);
  assert.doesNotMatch(withUnknown.text, /其余写入失败/);
  assert.doesNotMatch(withUnknown.text, /已写入待办：2 条。/);

  // 3) 全部是“已创建但部分信息未写入”：报已创建/partial，不报“已写入待办：N 条”。
  const allPartial = await run('全部部分写入', ['部分甲', '部分乙'], [PARTIAL('t-p1'), PARTIAL('t-p2')]);
  assert.equal(allPartial.data.createdCount, 2);
  assert.equal(allPartial.data.writtenCount, 0);
  assert.equal(allPartial.data.partialCount, 2);
  assert.equal(allPartial.data.failedCount, 0);
  assert.equal(allPartial.data.unknownCount, 0);
  assert.equal(allPartial.data.writeStatus, 'partial');
  assert.match(allPartial.text, /待办已创建：2\/2 条；其中 2 条已创建但部分信息（如截止时间）未写入，请到任务页核对。$/);
  assert.doesNotMatch(allPartial.text, /已写入待办：2 条。/);
  assert.doesNotMatch(allPartial.text, /没写成/);

  // 4) 成功 + 失败 + 未知 + 部分写入 混合：四类计数各自真实，文案不谎称全部完成/全部失败。
  const mixed = await run('混合结果', ['混合甲', '混合乙', '混合丙', '混合丁'], [OK('t-m1', '混合甲'), REJECT, THROW, PARTIAL('t-m4')]);
  assert.equal(mixed.data.createdCount, 2);
  assert.equal(mixed.data.writtenCount, 1);
  assert.equal(mixed.data.partialCount, 1);
  assert.equal(mixed.data.failedCount, 1);
  assert.equal(mixed.data.unknownCount, 1);
  assert.equal(mixed.data.writeStatus, 'unknown');
  assert.deepEqual(mixed.data.writeResults.map((x) => x.outcome), ['written', 'failed', 'unknown', 'partial']);
  assert.match(mixed.text, /待办已创建：2\/4 条；其中 1 条已创建但部分信息（如截止时间）未写入，请到任务页核对；1 条写入失败，可手动添加；1 条写入结果未确认（可能已创建，请先到任务页核对，不要重复添加）。$/);
  assert.doesNotMatch(mixed.text, /已写入待办：4 条。/);
  assert.doesNotMatch(mixed.text, /待办这次没写成/);

  // 5) 全部失败 + 全部未知混合（没有任何已确认创建）：不能说“已写入”，也不能说全是失败。
  const failAndUnknown = await run('失败加未知', ['混甲', '混乙'], [REJECT, THROW]);
  assert.equal(failAndUnknown.data.createdCount, 0);
  assert.equal(failAndUnknown.data.failedCount, 1);
  assert.equal(failAndUnknown.data.unknownCount, 1);
  assert.equal(failAndUnknown.data.writeStatus, 'unknown');
  assert.match(failAndUnknown.text, /待办这次有 1 条写入失败；另有 1 条写入结果未确认（可能已创建，请先到任务页核对，不要重复添加）；以上步骤可直接复制使用。$/);
  assert.doesNotMatch(failAndUnknown.text, /已写入待办/);
  assert.doesNotMatch(failAndUnknown.text, /待办这次没写成/);
});

test('旧回退：ctx 完全没有 createTask 时 createOwnerTask 仍工作；无 createTask 且无 actor 时如实失败不写入', async () => {
  const actor = 'skills-legacy-actor';
  const titles = ['旧回退步骤一', '旧回退步骤二'];
  const reply = titles.map((t) => '- [ ] ' + t).join('\n');
  const before = store.tasks.list().length;
  const result = await runSkill(skill('todo_breakdown'), { task: '验证旧回退', createTasks: true }, {
    complete: fakeComplete(reply),
    actor,
    // 故意不提供 createTask：只有这种旧调用方才允许走 createOwnerTask 回退。
  });
  assert.equal(result.ok, true);
  assert.equal(result.data.createdCount, 2);
  assert.equal(result.data.writtenCount, 2);
  assert.equal(result.data.unknownCount, 0);
  assert.equal(result.data.writeStatus, 'written');
  assert.ok(result.text.endsWith('已写入待办：2 条。'));
  const added = store.tasks.list().slice(before);
  assert.deepEqual(added.map((t) => t && t.name).sort(), [...titles].sort(), '旧回退真实写入隔离 owner store');
  assert.ok(added.every((t) => Array.isArray(t.labels) && t.labels.includes('skill')), '写入来自 createOwnerTask（labels:skill）');
  for (const t of added) { if (t && t.id) store.tasks.remove(t.id); }

  // 既没有 createTask 也没有账号上下文：不允许写入，按失败如实汇报。
  const beforeNoActor = store.tasks.list().length;
  const noActor = await runSkill(skill('todo_breakdown'), { task: '没有账号上下文', createTasks: true }, {
    complete: fakeComplete('- [ ] 不会写入的步骤'),
  });
  assert.equal(store.tasks.list().length, beforeNoActor, '无 actor 时不应写入');
  assert.equal(noActor.data.createdCount, 0);
  assert.equal(noActor.data.failedCount, 1);
  assert.equal(noActor.data.unknownCount, 0);
  assert.match(noActor.text, /待办这次没写成/);
});

test('写入归类边界：written / partial / failed / unknown（含 ok 缺失、null、各类已写证据）', async () => {
  assert.equal(classifyTaskWriteResponse({ ok: true }).outcome, 'written');
  assert.equal(classifyTaskWriteResponse({ ok: true, task: { id: 't1' } }).outcome, 'written');
  assert.equal(classifyTaskWriteResponse({ ok: false, code: 'denied' }).outcome, 'failed');
  assert.equal(classifyTaskWriteResponse({ ok: false, created: false }).outcome, 'failed');
  assert.equal(classifyTaskWriteResponse({ ok: false, created: true }).outcome, 'partial');
  assert.equal(classifyTaskWriteResponse({ ok: false, task: { id: 'task-1' } }).outcome, 'partial');
  assert.equal(classifyTaskWriteResponse({ ok: false, task: { taskId: 'task-2' } }).outcome, 'partial');
  assert.equal(classifyTaskWriteResponse({ ok: false, taskId: 'task-3' }).outcome, 'partial');
  assert.equal(classifyTaskWriteResponse(null).outcome, 'unknown');
  assert.equal(classifyTaskWriteResponse(undefined).outcome, 'unknown');
  assert.equal(classifyTaskWriteResponse({ message: '没有 ok 字段' }).outcome, 'unknown');
  assert.equal(classifyTaskWriteResponse({ ok: 'maybe' }).outcome, 'unknown');
  assert.equal(classifyTaskWriteResponse('ok').outcome, 'unknown');

  // 直接调用 writeTaskStep：throw 归 unknown；有 ctx.createTask 时绝不触碰 createOwnerTask。
  const before = store.tasks.list().length;
  const thrown = await writeTaskStep({ actor: 'skills-direct-actor', createTask: async () => { throw new Error('boom'); } }, { title: '直接调用' });
  assert.equal(thrown.outcome, 'unknown');
  assert.equal(thrown.source, 'createTask');
  assert.equal(store.tasks.list().length, before, 'throw 后不回落 createOwnerTask');
  const rejected = await writeTaskStep({ actor: 'skills-direct-actor', createTask: async () => ({ ok: false, message: '不允许' }) }, { title: '直接调用' });
  assert.equal(rejected.outcome, 'failed');
  assert.equal(store.tasks.list().length, before, '明确失败后不回落 createOwnerTask');
  const partial = await writeTaskStep({ actor: 'skills-direct-actor', createTask: async () => ({ ok: false, created: true }) }, { title: '直接调用' });
  assert.equal(partial.outcome, 'partial');
  assert.equal(store.tasks.list().length, before, 'partial 不回落 createOwnerTask');
  // 声明了 createTask 但不是函数：入口配置异常，同样不回退旧写入口，按 unknown 处理。
  const invalid = await writeTaskStep({ actor: 'skills-direct-actor', createTask: 'not-a-function' }, { title: '直接调用' });
  assert.equal(invalid.outcome, 'unknown');
  assert.equal(invalid.code, 'skill.create_task_invalid');
  assert.equal(store.tasks.list().length, before, 'createTask 声明异常时不回落 createOwnerTask');
});

test('method-style ctx.createTask 保留 this 绑定：this 指向原 ctx、只调用一次、正常按 written 归类', async () => {
  const actor = 'skills-method-actor';
  const before = store.tasks.list().length;
  const seen = [];
  const ctx = {
    actor,
    complete: fakeComplete('- [ ] 依赖 this 的写入步骤'),
    writes: 0,
    async createTask(input) {
      // 依赖 this：若先取出函数再裸调（this 丢失），这里会抛 TypeError 并被误判成 unknown。
      this.writes += 1;
      seen.push({ self: this, title: this.actor + ':' + input.title });
      return { ok: true, task: { id: 'task-method-1', title: input.title, status: 'queued' } };
    },
  };
  const result = await runSkill(skill('todo_breakdown'), { task: '验证 this 绑定', createTasks: true }, ctx);
  assert.equal(ctx.writes, 1, 'method-style createTask 恰好被调用一次');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].self, ctx, 'this 必须绑定到原 ctx（method-style 调用语义不变）');
  assert.equal(seen[0].title, actor + ':依赖 this 的写入步骤');
  assert.equal(store.tasks.list().length, before, '成功路径仍不回退 createOwnerTask');
  assert.equal(result.ok, true);
  assert.equal(result.data.writtenCount, 1);
  assert.equal(result.data.partialCount, 0);
  assert.equal(result.data.failedCount, 0);
  assert.equal(result.data.unknownCount, 0);
  assert.equal(result.data.createdCount, 1);
  assert.equal(result.data.writeStatus, 'written');
  assert.equal(result.data.writeResults[0].outcome, 'written');
  assert.equal(result.data.writeResults[0].taskId, 'task-method-1');
  assert.ok(result.text.endsWith('已写入待办：1 条。'));

  // 直接调用 writeTaskStep 同样保留 this；依赖 this 返回的中性 ok:false 证据也能正确判 partial（而非 this 丢失→unknown）。
  const partialCtx = {
    delegate: async () => ({ ok: false, created: true, task: { id: 'task-method-partial', title: '方法式部分写入', status: 'queued' } }),
    called: 0,
    async createTask() { this.called += 1; return this.delegate(); },
  };
  const partial = await writeTaskStep(partialCtx, { title: '直接调用' });
  assert.equal(partialCtx.called, 1, 'method-style createTask 只调用一次');
  assert.equal(partial.outcome, 'partial');
  assert.equal(partial.taskId, 'task-method-partial');
  assert.equal(store.tasks.list().length, before, 'method-style 路径也不回退 createOwnerTask');
});

test('route.createTask 契约：写入后失败/抛错分支带 created:true 与 task 证据（静态回归护栏）', () => {
  const routePath = new URL('../../../app/api/chat/route.js', import.meta.url);
  const source = fs.readFileSync(routePath, 'utf8');
  const start = source.indexOf('createTask: async (input) => {');
  assert.ok(start >= 0, 'route.js 应包含 createTask 注入实现');
  const end = source.indexOf('completeTask: async', start);
  assert.ok(end > start, 'createTask 块边界可定位');
  const block = source.slice(start, end);
  // 任务本体写入成功后登记证据对象（id/taskId/title/status）。
  assert.match(block, /writtenTask\s*=\s*\{\s*id:\s*taskId,\s*taskId:\s*taskId,\s*title:\s*title,\s*status:\s*'queued'\s*\}/, 'create 成功后应登记 writtenTask 证据');
  // due 写入失败分支：仍 ok:false + 原 message，但补 created:true / task。
  const dueFail = /if\s*\(!updated\s*\|\|\s*updated\.ok\s*===\s*false\)\s*\{([\s\S]*?)\n\s*\}/.exec(block);
  assert.ok(dueFail, '应存在 due 更新失败分支');
  assert.match(dueFail[1], /ok:\s*false/);
  assert.match(dueFail[1], /created:\s*true/);
  assert.match(dueFail[1], /task:\s*writtenTask/);
  assert.match(dueFail[1], /message:\s*'任务已创建，但截止时间没写进任务：'/);
  // catch 分支：写入后抛错时同样带回 created:true / task；未写入时保持原样。
  assert.match(block, /catch\s*\(e\)\s*\{[\s\S]*?if\s*\(writtenTask\)\s*return\s*\{\s*ok:\s*false,\s*created:\s*true,\s*task:\s*writtenTask,/);
  assert.match(block, /catch\s*\(e\)\s*\{[\s\S]*?return\s*\{\s*ok:\s*false,\s*message:\s*String\(\(e\s*&&\s*e\.message\)\s*\|\|\s*e\)\s*\};/);
});
