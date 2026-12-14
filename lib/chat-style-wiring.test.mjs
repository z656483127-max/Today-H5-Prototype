// lib/chat-style-wiring.test.mjs —— P0-1 人格 style 接线验收（四档行为可区分）
// 基线：master 87d62a7。
// 背景 bug：① reply.js 用静态 PERSONA——用户选的 4 档 style（persona 域）已落库但从未进 prompt，四档行为零差异；
//          ② fake.js 演示档名（均衡/简洁）与后端枚举（幽默/默认）不一致。
// 验收口径：
//   ① style 从 store 读入 reply 动态段（prepareOwnerReply 链路）：四档段注入 system prompt、互不相同（可区分）；
//   ② 档名对齐：fake.js 演示档位 == persona.js PERSONA_STYLES（温和/直接/幽默/默认），不扩档；
//   ③ 前缀缓存守卫：静态 PERSONA 前缀逐字不变，风格段作为动态段 append（不拼入静态前缀）；
//   ④ 守卫：风格段含「不得覆盖事实/权限/追问约束」守卫，且位于 judgment 引导与记忆事实段之前（约束/事实优先级更高）。
// 运行（仓库根）：node --test lib/chat-style-wiring.test.mjs
// 注：本文件未登记进 p5 清单（package.json p5TestFiles / scripts/p5-manifest.json 不在本任务写域），
//     由调用方显式运行；登记动作见任务报告。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ---- 隔离环境：必须在动态 import 产品模块之前设置（store 相关模块在加载时读 env）----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'style-wiring-'));
process.env.TOMORROW_PERSONA_PATH = path.join(dir, 'persona.json');
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_RELATIONS_PATH = path.join(dir, 'relations.json');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'state.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_AUTHN_ENABLED;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

test.after(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

const { PERSONA_STYLES, setPersona } = await import('../server/tomorrow/persona.js');
const { prepareReply, personaStyleSegment, PERSONA_STYLE_SEGMENTS } = await import('../server/tomorrow/chat/reply.js');
const { systemPrompt } = await import('./prompts.js');
const { AGENT } = await import('./fake.js');

const BASE = { taskTurns: null, replay: null, memory: null, noTools: true, toolContext: null, thinking: undefined };
const replyOf = (text, extra = {}) => prepareReply({ ...BASE, history: [{ role: 'user', content: text }], ...extra });

// ---- ② 档名对齐 + 不扩档 ----
test('P0-1 档位：reply 风格段四档 == persona 冻结枚举；fake 演示档名对齐（不扩档）', () => {
  assert.deepEqual(
    Object.keys(PERSONA_STYLE_SEGMENTS).sort(),
    [...PERSONA_STYLES].sort(),
    '风格段档位必须与后端 PERSONA_STYLES 一一对应，不扩档、不缺档',
  );
  assert.deepEqual(
    AGENT.characters.map((c) => c.label),
    [...PERSONA_STYLES],
    'fake.js 演示档名必须与后端枚举一致（温和/直接/幽默/默认），旧的均衡/简洁不得残留',
  );
  assert.ok(AGENT.characters.every((c) => typeof c.id === 'string' && c.id), '演示档 id 非空');
  assert.equal(new Set(AGENT.characters.map((c) => c.id)).size, AGENT.characters.length, '演示档 id 不重复');
  assert.ok(AGENT.characters.some((c) => c.id === AGENT.character), '默认选中档存在于演示档位中');
});

// ---- 每档结构：Communication Style 3-6 行 + Do/Don't 各 2-3 条 + 迷你示例 1-2 组 + 守卫 ----
test("P0-1 每档结构：Communication Style 3-6 行 + Do/Don't 各 2-3 条 + 迷你示例 1-2 组 + 守卫", () => {
  for (const style of PERSONA_STYLES) {
    const seg = personaStyleSegment(style);
    assert.ok(seg.includes('【说话风格：' + style + '】'), style + '：缺少风格段头');
    assert.ok(seg.includes('守卫：'), style + '：缺少守卫行');
    assert.ok(seg.includes('事实') && seg.includes('权限') && seg.includes('追问'), style + '：守卫必须点名事实/权限/追问约束');
    const lines = seg.split('\n');
    const csLines = lines.slice(1, lines.indexOf('Do：')).filter((l) => l.startsWith('- '));
    assert.ok(csLines.length >= 3 && csLines.length <= 6, style + '：Communication Style 应为 3-6 行，实际 ' + csLines.length);
    const doCount = lines.slice(lines.indexOf('Do：') + 1, lines.indexOf("Don't：")).filter((l) => l.startsWith('- ')).length;
    const dontCount = lines.slice(lines.indexOf("Don't：") + 1, lines.indexOf('示例：')).filter((l) => l.startsWith('- ')).length;
    assert.ok(doCount >= 2 && doCount <= 3, style + '：Do 应为 2-3 条，实际 ' + doCount);
    assert.ok(dontCount >= 2 && dontCount <= 3, style + "：Don't 应为 2-3 条，实际 " + dontCount);
    const exCount = lines.slice(lines.indexOf('示例：') + 1).filter((l) => l.startsWith('- ')).length;
    assert.ok(exCount >= 1 && exCount <= 2, style + '：迷你示例应为 1-2 组，实际 ' + exCount);
  }
});

// ---- ① 四档注入 + 可区分（prepareReply 层面）----
test('P0-1 四档注入 prompt 且互不相同（四档行为可区分）', () => {
  const systems = {};
  for (const style of PERSONA_STYLES) {
    const r = replyOf('今天天气怎么样', { personaStyle: style });
    assert.equal(r.ok, true, style + '：prepareReply 应 ok');
    const system = r.messages[0].content;
    assert.ok(system.includes('【说话风格：' + style + '】'), style + '：对应风格段必须出现在 system prompt');
    assert.ok(system.includes('守卫：'), style + '：注入段必须含守卫');
    systems[style] = system;
  }
  assert.equal(new Set(Object.values(systems)).size, PERSONA_STYLES.length, '四档 system prompt 必须互不相同（四档行为零差异的修复）');
  assert.match(systems['温和'], /先接住他的情绪/);
  assert.match(systems['直接'], /结论先行/);
  assert.match(systems['幽默'], /玩笑/);
  assert.match(systems['默认'], /用本来的方式说/);
});

// ---- ③ 前缀缓存守卫 + 无档/未知档 fail-closed ----
test('P0-1 前缀缓存：静态 PERSONA 逐字保留；无档/未知档不注入', () => {
  const persona = systemPrompt();
  for (const style of PERSONA_STYLES) {
    const r = replyOf('今天天气怎么样', { personaStyle: style });
    assert.ok(
      r.messages[0].content.startsWith(persona),
      style + '：静态 PERSONA 前缀必须逐字保留（动态段只 append，保 provider 前缀缓存）',
    );
  }
  const plain = replyOf('今天天气怎么样');
  assert.ok(plain.messages[0].content.startsWith(persona), '无档位时前缀同样逐字保留');
  assert.ok(!plain.messages[0].content.includes('【说话风格：'), '未设置 style 不注入风格段');
  assert.equal(personaStyleSegment(null), '', 'null 档位不注入');
  assert.equal(personaStyleSegment(undefined), '', 'undefined 档位不注入');
  assert.equal(personaStyleSegment('均衡'), '', '旧演示档名（均衡）fail-closed 不注入');
  assert.equal(personaStyleSegment('简洁'), '', '旧演示档名（简洁）fail-closed 不注入');
  const unknown = replyOf('今天天气怎么样', { personaStyle: '暴躁' });
  assert.ok(!unknown.messages[0].content.includes('【说话风格：'), '枚举外档位不注入（不静默发明第五档）');
});

// ---- ④ 守卫顺序：风格段在引导（追问/路由约束）与记忆事实段之前 ----
test('P0-1 守卫顺序：风格段位于 judgment 引导与记忆事实段之前（约束/事实优先级更高）', () => {
  const memory = {
    text: '【MEMORY-MARK】当前时间：2026-12-05T00:00:00.000Z',
    lean: { text: '【MEMORY-MARK】当前时间：2026-12-05T00:00:00.000Z' },
    included: [],
    stats: { residentCount: 0, indexCount: 0, indexOmitted: 0, bytes: 0, truncated: false },
  };
  // 2026-12-14：提醒类句子走规则模式（event）不再进系统提示；守卫顺序用显式建任务句验证（仍是模型路径）
  const r = replyOf('建个任务：周三前把方案定稿', { personaStyle: '直接', memory });
  assert.equal(r.ok, true);
  const system = r.messages[0].content;
  const styleAt = system.indexOf('【说话风格：直接】');
  const guideAt = system.indexOf('【意图路由·任务】');
  const memAt = system.indexOf('【MEMORY-MARK】');
  assert.ok(styleAt > -1 && guideAt > -1 && memAt > -1, '风格段/路由引导/记忆段都应存在');
  assert.ok(styleAt < guideAt, '风格段必须先于意图路由引导（追问与工具约束优先级更高，风格不得覆盖）');
  assert.ok(styleAt < memAt, '风格段必须先于记忆事实段（事实不得被风格覆盖）');
  assert.ok(system.includes('追问与澄清约束一律不变'), '守卫文本必须随段注入');
});

// ---- ① 链路：style 从 persona store 读入 prompt（prepareOwnerReply）----
test('P0-1 链路：persona store 落库的 style 进入 prompt（prepareOwnerReply）', async () => {
  const { prepareOwnerReply } = await import('../server/tomorrow/chat/context.js');
  const ACTOR = 'style-wiring-actor';
  const opts = { taskTurns: null, replay: null, noTools: true };
  const turn = { ...opts, actor: ACTOR, text: '今天天气怎么样', history: [{ role: 'user', content: '今天天气怎么样' }] };

  const first = setPersona({}, ACTOR, { name: '小今', style: '幽默' });
  assert.equal(first.ok, true, 'persona 落库应成功');
  const reply = prepareOwnerReply(turn);
  assert.equal(reply.ok, true);
  assert.ok(reply.messages[0].content.includes('【说话风格：幽默】'), 'store 里落库的 style=幽默 必须进入 prompt');
  assert.ok(reply.messages[0].content.includes('守卫：'));

  // 换档 → 下一轮 prompt 跟着变（四档行为不再零差异）
  assert.equal(setPersona({}, ACTOR, { style: '直接' }).ok, true);
  const reply2 = prepareOwnerReply(turn);
  assert.ok(reply2.messages[0].content.includes('【说话风格：直接】'), '换档后 prompt 应含新风格段');
  assert.ok(!reply2.messages[0].content.includes('【说话风格：幽默】'), '旧风格段不得残留');

  // 无 persona 记录的 actor → 不注入（行为与修复前一致，不误伤）
  const reply3 = prepareOwnerReply({ ...turn, actor: 'no-persona-actor' });
  assert.ok(!reply3.messages[0].content.includes('【说话风格：'), '无 persona 记录不注入风格段');
});
