// 技能（Skills）最小验收测试：清单/参数校验/分发/执行器/工具接线。
import assert from 'node:assert/strict';
import test from 'node:test';

import { SKILLS, executeSkill, findSkill, findSkillByTool, listSkills, skillToolDefinitions, skillToolNames } from '../../../lib/skills.js';
import { TOOLS, TOOL_RISK, executeTool } from '../../../lib/tools.js';
import { SKILL_EXECUTOR_IDS, extractMarkdownTable, runSkill } from './engine.js';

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
