// lib/memory-export.test.mjs —— 第一批 #19 记忆导出验收（facts → Markdown，纯只读派生层）
// 基线：master 39b293e。
// 契约（本文件按此验收 server/tomorrow/memory.js 的导出层）：
//   ① 纯只读派生：exportMarkdown 与 list() 同校验、同可见集；不写 memory.json、不改任何既有
//     读/写路径与返回形状（读回形状不变 = list/get/getMemoryHistory 的返回与导出前后逐字节一致，
//     memory.json 文件内容导出前后逐字节不变）；
//   ② factId → permalink：每条 fact 一个「## <factId>」锚点标题 + 永久链接行
//     [永久链接](#<factId>)（带 baseUrl 时绝对化 <baseUrl>#<factId>）；
//   ③ 人可读格式：每 fact 一段正文 + 类别标记行（类型/范围/置信度）+ 标题（有 title 时）；
//     类别标记：#记忆/#禁忌、#全局/#主题·x/#任务·x、#本人所述/#已确认/#推断/#已否认。
//   ④ 可见集口径与 list() 一致：denied 事实带 #已否认 标记导出（不隐瞒）；过期/不可见事实不导出。
// 运行（仓库根）：node --test lib/memory-export.test.mjs
// 注：本文件未登记进 p5 清单（package.json p5TestFiles / scripts/p5-manifest.json 不在本批写域），
//     由调用方显式运行；登记动作见任务报告。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-export-'));
process.env.MEMORY_FTS = '0'; // 导出与 list 不建索引；显式关掉保证确定性
const filePath = path.join(dir, 'memory.json');
process.env.TOMORROW_MEMORY_PATH = filePath; // 模块级入口（默认路径）与本文件同源
const now0 = 1_000_000;
let clock = now0;
const store = () => createMemoryStore({ filePath, now: () => clock });

test.after(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const { createMemoryStore, renderMemoryMarkdown, memoryFactPermalink, factCategoryMarkers, exportMemoryMarkdown } = await import('../server/tomorrow/memory.js');

const preview = (value, max = 300) => {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > max ? text.slice(0, max) + '…' : text;
  } catch { return String(value); }
};

const ACTOR = 'export-owner';
function seed() {
  const s = store();
  const f1 = s.save(ACTOR, { text: '今天完成了一份周报', scope: 'global' }).fact; // fact/global/stated
  const f2 = s.save(ACTOR, { text: '不要再推荐咖啡', scope: 'global', type: 'taboo' }).fact; // taboo
  const f3 = s.save(ACTOR, { text: '周报模板用 A 版', scope: 'theme', theme: '工作' }).fact; // theme
  const f4 = s.save(ACTOR, { text: '这个任务周五前要交', scope: 'task', taskId: 't1' }).fact; // task
  const f5 = s.save(ACTOR, { text: '我讨厌跑步', scope: 'global', certainty: 'denied' }).fact; // denied
  const f6 = s.save(ACTOR, { text: '已经过期的记忆', scope: 'global', expiresAt: now0 + 10 }).fact;
  assert.equal(s.renameMemory({ actor: ACTOR, factId: f1.factId, version: f1.version, title: '周报习惯' }).ok, true);
  return { f1: { ...f1, version: f1.version + 1 }, f2, f3, f4, f5, f6 };
}

// ==================================================================================
// 1) 纯渲染器：一段一 fact + 类别标记 + 锚点/永久链接 + 确定性
// ==================================================================================
test('MEM-EXPORT-1 renderMemoryMarkdown 纯函数：每 fact 一段+类别标记+锚点，输出确定性', () => {
  const facts = [
    { factId: 'fact-aaa', text: '今天完成了一份周报', type: 'fact', scope: 'global', certainty: 'stated', title: '周报习惯' },
    { factId: 'fact-bbb', text: '不要再推荐咖啡', type: 'taboo', scope: 'theme', theme: '饮食', certainty: 'confirmed' },
    { factId: 'fact-ccc', text: '这个任务周五前要交', type: 'fact', scope: 'task', taskId: 't1', certainty: 'denied' },
  ];
  const md = renderMemoryMarkdown(facts, { actor: 'u1', exportedAt: '2026-12-05T00:00:00.000Z' });
  assert.equal(md, renderMemoryMarkdown(facts, { actor: 'u1', exportedAt: '2026-12-05T00:00:00.000Z' }), '纯渲染器确定性（同输入同输出）');

  assert.ok(md.includes('# 记忆导出（u1）'), '标题带 actor');
  assert.ok(md.includes('导出时间：2026-12-05T00:00:00.000Z'), '导出时间戳透出');
  assert.ok(md.includes('共 3 条'), '条数透出');
  assert.ok(md.includes('memory.json 为唯一权威'), '必须声明 memory.json 权威');

  // 每条 fact：一个锚点标题 + 正文一段 + 类别标记 + 永久链接。
  assert.equal((md.match(/## fact-aaa/g) || []).length, 1, '每条 fact 恰一个锚点标题');
  assert.equal((md.match(/## fact-bbb/g) || []).length, 1);
  assert.ok(md.includes('**周报习惯**'), '有 title 时标题以粗体行透出');
  assert.ok(md.includes('今天完成了一份周报'), '正文原样一段');
  assert.ok(md.includes('类别：#记忆 #全局 #本人所述'), 'fact/global/stated 三件套标记');
  assert.ok(md.includes('类别：#禁忌 #主题·饮食 #已确认'), 'taboo/theme/confirmed 三件套标记');
  assert.ok(md.includes('类别：#记忆 #任务·t1 #已否认'), 'task/denied 三件套标记');
  assert.ok(md.includes('[#fact-aaa](#fact-aaa)'), '无 baseUrl 时永久链接为锚点链接');
  assert.ok(md.includes('[#fact-ccc](#fact-ccc)'));

  // baseUrl 绝对化 + 尾部斜杠归一。
  const md2 = renderMemoryMarkdown([facts[0]], { baseUrl: 'https://app.example/api/' });
  assert.ok(md2.includes('](https://app.example/api#fact-aaa)'), 'baseUrl 拼进永久链接且尾部斜杠归一');

  // permalink 一一映射与类别标记兜底。
  assert.equal(memoryFactPermalink('fact-1'), '#fact-1');
  assert.equal(memoryFactPermalink('fact-1', 'https://x'), 'https://x#fact-1');
  assert.deepEqual(factCategoryMarkers({ type: 'taboo', scope: 'global', certainty: 'inferred' }), ['#禁忌', '#全局', '#推断']);
  assert.deepEqual(factCategoryMarkers({}), ['#记忆', '#全局', '#本人所述'], '缺省字段按 stated/fact/global 兜底');
});

// ==================================================================================
// 2) 只读派生 + 权威不动：导出前后 memory.json 字节不变、list 读回形状不变
// ==================================================================================
test('MEM-EXPORT-2 纯只读派生：导出前后 memory.json 逐字节不变、读回形状不变', () => {
  seed();
  const before = fs.readFileSync(filePath, 'utf8');
  const s = store();

  const listedBefore = s.list({ actor: ACTOR, scope: 'global' });
  assert.equal(listedBefore.ok, true);

  const exp = s.exportMarkdown(ACTOR, { scope: 'global' });
  assert.equal(exp.ok, true);

  const after = fs.readFileSync(filePath, 'utf8');
  assert.equal(after, before, '导出不得写 memory.json（逐字节一致，权威不动）');

  const listedAfter = s.list({ actor: ACTOR, scope: 'global' });
  assert.deepEqual(listedAfter, listedBefore, '导出后 list 读回形状/内容不变');
  assert.deepEqual(Object.keys(listedBefore.items[0]).sort(), Object.keys(listedAfter.items[0]).sort(), 'fact 键集不变');
});

// ==================================================================================
// 3) 可见集口径与 list() 一致：global 范围 3 条（含 denied），过期事实不导出
// ==================================================================================
test('MEM-EXPORT-3 可见集与 list() 一致：denied 带标记导出、过期不导出、范围隔离', () => {
  const { f5, f6 } = seed();
  clock = now0 + 100; // 越过 f6 的 expiresAt（now0+10），过期口径生效
  const s = store();

  const listGlobal = s.list({ actor: ACTOR, scope: 'global' });
  const exp = s.exportMarkdown(ACTOR, { scope: 'global' });
  assert.equal(exp.ok, true);
  assert.equal(exp.count, listGlobal.items.length, '导出条数 === list() 条数');
  assert.equal(exp.count, 3, 'global 可见集：fact + taboo + denied（过期 f6 不可见）');
  for (const item of listGlobal.items) {
    assert.ok(exp.markdown.includes('## ' + item.factId), '每条可见 fact 都有锚点标题：' + item.factId);
  }
  assert.ok(!exp.markdown.includes('## ' + f6.factId), '过期事实不导出');
  assert.ok(exp.markdown.includes('类别：#禁忌 #全局 #本人所述'), 'taboo 标记');
  assert.ok(exp.markdown.includes('类别：#记忆 #全局 #已否认'), 'denied 事实带 #已否认 导出（不隐瞒）');
  assert.ok(exp.markdown.includes(f5.text), 'denied 事实正文仍人可读');
  assert.ok(exp.markdown.includes('# 记忆导出（' + ACTOR + '）'));

  // 范围隔离：theme 只出主题事实；task 只出任务事实；与 list 同口径。
  const expTheme = s.exportMarkdown(ACTOR, { scope: 'theme', theme: '工作' });
  assert.equal(expTheme.ok, true);
  assert.equal(expTheme.count, 1);
  assert.ok(expTheme.markdown.includes('类别：#记忆 #主题·工作 #本人所述'));

  const expTask = s.exportMarkdown(ACTOR, { scope: 'task', taskId: 't1' });
  assert.equal(expTask.ok, true);
  assert.equal(expTask.count, 1);
  assert.ok(expTask.markdown.includes('类别：#记忆 #任务·t1 #本人所述'));

  // 与 list 完全同集：任意 actor/scope 下导出条数 == list 条数。
  assert.equal(s.exportMarkdown(ACTOR, { scope: 'global', type: 'taboo' }).count,
    s.list({ actor: ACTOR, scope: 'global', type: 'taboo' }).items.length);
});

// ==================================================================================
// 4) 校验与 list() 同口径：非法 actor/scope/缺主题/缺任务 → invalid_input
// ==================================================================================
test('MEM-EXPORT-4 校验与 list() 同口径：非法输入 fail-closed', () => {
  seed();
  const s = store();
  assert.equal(s.exportMarkdown('', { scope: 'global' }).code, 'invalid_input', 'actor 必填');
  assert.equal(s.exportMarkdown(ACTOR, {}).code, 'invalid_input', 'scope 必填');
  assert.equal(s.exportMarkdown(ACTOR, { scope: 'bad' }).code, 'invalid_input', 'scope 枚举外拒绝');
  assert.equal(s.exportMarkdown(ACTOR, { scope: 'theme' }).code, 'invalid_input', 'theme 范围缺主题拒绝');
  assert.equal(s.exportMarkdown(ACTOR, { scope: 'task' }).code, 'invalid_input', 'task 范围缺任务拒绝');
  assert.equal(s.exportMarkdown(ACTOR, { scope: 'global' }).ok, true);
  assert.equal(s.exportMarkdown(ACTOR, { scope: 'global', baseUrl: 'https://x', exportedAt: '2026-12-05T00:00:00.000Z' }).ok, true);
});

// ==================================================================================
// 5) get/getMemoryHistory 读回不变 + permalink 稳定（factId → 链接一一映射）
// ==================================================================================
test('MEM-EXPORT-5 既有读回不变：get/getMemoryHistory 导出前后一致；permalink 一一映射稳定', () => {
  const { f1 } = seed();
  clock = Date.now(); // 与模块级入口（默认 now=Date.now）同一可见性口径
  const s = store();
  const gotBefore = s.get(ACTOR, f1.factId);
  const histBefore = s.getMemoryHistory({ actor: ACTOR, factId: f1.factId });
  assert.equal(gotBefore.ok, true);
  assert.equal(histBefore.ok, true);

  const exp = s.exportMarkdown(ACTOR, { scope: 'global', baseUrl: 'https://app.example' });
  assert.equal(exp.ok, true);

  assert.deepEqual(s.get(ACTOR, f1.factId), gotBefore, 'get 读回不变');
  assert.deepEqual(s.getMemoryHistory({ actor: ACTOR, factId: f1.factId }), histBefore, 'getMemoryHistory 读回不变');
  assert.ok(exp.markdown.includes('](https://app.example#' + f1.factId + ')'), 'permalink 与 factId 一一对应');

  // 模块级入口（默认路径 TOMORROW_MEMORY_PATH === 本文件 filePath）与 store 方法同可见集。
  const viaModule = exportMemoryMarkdown(ACTOR, { scope: 'global' });
  assert.equal(viaModule.ok, true, '模块级入口必须成功：' + preview(viaModule));
  assert.equal(viaModule.count, exp.count, '模块级入口与 store 方法同可见集');
  assert.ok(viaModule.markdown.includes('## ' + f1.factId), '模块级入口同样含锚点标题');
});
