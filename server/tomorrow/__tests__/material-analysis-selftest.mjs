// 材料分析（material analysis）自测 —— task-17 / 2026-12-15
// 覆盖：① Today 级分析指引（结论/关键事实带出处/风险矛盾/下一步/不确定/不复述）在有材料时才注入，本地正文与官方 file part 两条路都生效；
//      ② 无材料时既有请求形状零变化；③ 任务选材（来自你的任务）来源标注；④ pptx/xlsx 走官方 Files API 的标记/文案/回退；
//      ⑤ 前端「从任务里选」真实选材与 pptx/xlsx 放行的静态接线与纯函数。
import '../../../scripts/test-isolated-store.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  MATERIAL_GUIDE_MARK, TASK_MATERIAL_PREFIX, materialAttachmentNames, hasMaterialAttachment,
  materialAnalysisGuide, withMaterialAnalysisGuide,
} from '../chat/materialAnalysis.js';
import { prepareOwnerReply } from '../chat/context.js';
import { addChatFile, chatFilesContext, fileMarker, FILE_MARKER_RE } from '../application/chatFiles.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const envAt = () => ({ STORE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'mat-analysis-')) });
const T0 = Date.parse('2026-12-15T02:00:00Z');

const LOCAL_CTX = {
  currentText: '【附件「会议纪要-12月14日.txt」（文本，1024 字）】\n打样新截止 12-19；星海科技提出涨价 8%。\n【附件「会议纪要-12月14日.txt」到此为止】',
  earlierText: '',
};
const OFFICIAL_CTX = {
  currentText: '', earlierText: '',
  currentDocs: [{ fileId: 'file-api-1', name: '星海科技-品牌礼盒开发服务合同.pdf' }],
  currentDocsText: '【附件「星海科技-品牌礼盒开发服务合同.pdf」（PDF，1442 字）】\n第三条 合同总金额 186,000 元\n【附件「星海科技-品牌礼盒开发服务合同.pdf」到此为止】',
};

test('① 指引只在有材料时出现；无材料返回空串/原引用（既有请求零变化）', () => {
  assert.equal(materialAnalysisGuide(null), '');
  assert.equal(materialAnalysisGuide({ currentText: '', earlierText: '' }), '');
  assert.equal(materialAnalysisGuide({ currentDocs: [] }), '');
  assert.equal(hasMaterialAttachment(undefined), false);
  const empty = { currentText: '', earlierText: '' };
  assert.equal(withMaterialAnalysisGuide(empty), empty, '无材料原样返回同一引用');
  assert.equal(withMaterialAnalysisGuide(null), null);
  const g = materialAnalysisGuide(LOCAL_CTX);
  assert.ok(g.startsWith(MATERIAL_GUIDE_MARK));
  // Today 级分析结构的关键要求都在
  for (const kw of ['一句结论', '关键事实', '出处', '页码', '风险', '矛盾', '下一步', '不确定', '不要先反问', '不要复述全文', '不要编', '已建好', '来自你的任务']) {
    assert.ok(g.includes(kw), '指引应含：' + kw);
  }
  assert.match(g, /会议纪要-12月14日\.txt/);
  assert.match(g, /300–600 字/);
});

test('② 官方 Files API 路径（只有 currentDocs，正文不进 prompt）也注入同一指引；本地正文路径追加在原文块之后', () => {
  const g = materialAnalysisGuide(OFFICIAL_CTX);
  assert.ok(g.includes(MATERIAL_GUIDE_MARK));
  assert.match(g, /星海科技-品牌礼盒开发服务合同\.pdf/);
  assert.match(g, /用户上传的附件/);
  const merged = withMaterialAnalysisGuide({ ...OFFICIAL_CTX, earlierText: '【本对话里他之前发过的文件】\n旧内容' });
  assert.ok(merged.earlierText.indexOf('【本对话里他之前发过的文件】') === 0, '原 earlierText 保留在前');
  assert.ok(merged.earlierText.includes(MATERIAL_GUIDE_MARK));
  assert.equal(merged.currentDocs, OFFICIAL_CTX.currentDocs, '不丢 currentDocs');
  assert.equal(merged.currentText, '', '不改 currentText');
  // 幂等：已含指引不再重复追加
  const twice = withMaterialAnalysisGuide(merged);
  assert.equal(twice.earlierText.split(MATERIAL_GUIDE_MARK).length - 1, 1);
});

test('③ 任务选材：名字以「任务材料-」开头时，来源明确写「来自你的任务」，不说成上传文件', () => {
  const taskCtx = {
    currentText: '【附件「任务材料-交季度报告.txt」（文本，812 字）】\n【来源：来自你的任务…】\n任务：交季度报告\n【附件「任务材料-交季度报告.txt」到此为止】',
    earlierText: '',
  };
  const names = materialAttachmentNames(taskCtx);
  assert.deepEqual(names, [TASK_MATERIAL_PREFIX + '交季度报告.txt']);
  const g = materialAnalysisGuide(taskCtx);
  assert.match(g, /来自你的任务/);
  assert.match(g, /交季度报告/);
  assert.match(g, /不是上传文件/);
  assert.doesNotMatch(g, /用户上传的附件：/, '纯任务选材不应被说成上传附件');
  // 附件 + 任务同时在一轮
  const both = withMaterialAnalysisGuide({
    currentText: LOCAL_CTX.currentText + '\n\n' + taskCtx.currentText,
    earlierText: '', currentDocs: OFFICIAL_CTX.currentDocs, currentDocsText: OFFICIAL_CTX.currentDocsText,
  });
  assert.match(both.earlierText, /用户上传的附件：/);
  assert.match(both.earlierText, /用户从任务里选的本人任务与材料/);
});

test('④ 接线 prepareOwnerReply：本轮附件 → 系统事实段含分析指引，原历史不被改写；无附件 → 不出现指引', () => {
  const history = [
    { role: 'user', content: '上一句随便聊聊' },
    { role: 'assistant', content: '好' },
    { role: 'user', content: '这份材料讲了什么？\n〔附件：会议纪要-12月14日.txt · 文本 · 1 KB〕' },
  ];
  const keep = JSON.stringify(history);
  const r = prepareOwnerReply({
    actor: 'mat-own-1', text: '这份材料讲了什么？', history, replay: false, noTools: true, thinking: false, taskTurns: [],
    toolContext: { attachments: LOCAL_CTX },
  });
  assert.equal(r.ok, true);
  const sys = String(r.messages[0] && r.messages[0].content || '');
  assert.ok(sys.includes(MATERIAL_GUIDE_MARK), '系统段必须带材料分析指引');
  assert.ok(sys.includes('关键事实') && sys.includes('风险') && sys.includes('下一步'));
  const lastUser = [...r.messages].reverse().find((m) => m.role === 'user');
  const userText = typeof lastUser.content === 'string' ? lastUser.content : JSON.stringify(lastUser.content);
  assert.match(userText, /〔附件：会议纪要-12月14日\.txt · 文本 · 1 KB〕/);
  assert.match(userText, /打样新截止 12-19/, '本轮附件正文仍贴在最新一条用户消息后');
  assert.ok(!userText.includes(MATERIAL_GUIDE_MARK), '指引进系统段，不污染用户消息正文/落库记录');
  assert.equal(JSON.stringify(history), keep, '不改原历史（落库的那份不变）');

  // 官方 Files API 路径：currentText 为空、只有 currentDocs → 指引仍进系统段
  const off = prepareOwnerReply({
    actor: 'mat-own-1', text: '帮我分析这份合同的风险',
    history: [{ role: 'user', content: '帮我分析这份合同的风险\n〔附件：星海科技-品牌礼盒开发服务合同.pdf · PDF · 1.2 MB〕' }],
    replay: false, noTools: true, thinking: false, taskTurns: [], toolContext: { attachments: OFFICIAL_CTX },
  });
  assert.equal(off.ok, true);
  const sys2 = String(off.messages[0] && off.messages[0].content || '');
  assert.ok(sys2.includes(MATERIAL_GUIDE_MARK), '官方 file part 路径也必须带指引');
  assert.match(sys2, /星海科技-品牌礼盒开发服务合同\.pdf/);

  // 没有附件：不出现指引（既有请求形状不变）
  const plain = prepareOwnerReply({ actor: 'mat-own-1', text: '你好', history: [{ role: 'user', content: '你好' }], replay: false, noTools: true, thinking: false, taskTurns: [] });
  assert.equal(plain.ok, true);
  assert.ok(!JSON.stringify(plain).includes(MATERIAL_GUIDE_MARK), '无材料不注入');
});

test('⑤ 续问（24h 内之前发过的文件走 earlierText）：材料原文仍在、诚实要求仍在，但不再套「结论/事实/风险/下一步」分析结构（审计 F2）', () => {
  const r = prepareOwnerReply({
    actor: 'mat-own-2', text: '刚才那份材料的打样截止是哪天？',
    history: [{ role: 'user', content: '刚才那份材料的打样截止是哪天？' }], replay: false, noTools: true, thinking: false, taskTurns: [],
    toolContext: { attachments: { currentText: '', earlierText: '【本对话里他之前发过的文件（接着问时以这里的文字为准；只给了开头的，后面的内容你看不到，要照实说）】\n【附件「会议纪要-12月14日.txt」（文本，1024 字）】\n12-19\n【附件「会议纪要-12月14日.txt」到此为止】' } },
  });
  assert.equal(r.ok, true);
  const sys = String(r.messages[0] && r.messages[0].content || '');
  // 2026-12-17 审计 F2：之前发过的文件不再让后面 24 小时每一轮都被要求按分析结构交付（黄金 5 根因）；只答他问的那一点。
  assert.ok(!sys.includes(MATERIAL_GUIDE_MARK), '续问不再套分析结构指引');
  assert.match(sys, /会议纪要-12月14日\.txt/);
  assert.match(sys, /只给了开头的|只有开头|看不到/, '续问只给开头时保留“材料有限”的诚实要求');
});

test('⑥ 官方 Files API 能读 pptx/xlsx：标记为 PPT/XLS、FILE_MARKER_RE 双向匹配；官方失败+本地不支持 → 明确 unsupported 新文案', async () => {
  const env = { ...envAt(), DEEPSEEK_API_KEY: 'sk-test', TOMORROW_DS_FILES: '1' };
  const official = async () => ({ ok: true, fileId: 'file-api-ppt', purpose: 'text_recognition' });
  const localUnsupported = async () => ({ ok: false, code: 'unsupported', message: 'PPT 暂不支持，目前可以读 PDF、Word .docx 和纯文本' });
  const ppt = await addChatFile('own-m1', { name: 'Q4产品评审.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', base64: 'UEs=' },
    { env, nowMs: T0, upload: official, parse: localUnsupported });
  assert.equal(ppt.ok, true);
  assert.equal(ppt.file.format, 'pptx');
  assert.equal(ppt.file.fileRef, 'file-api-ppt');
  const xls = await addChatFile('own-m1', { name: '2026年12月预算表.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: 'UEs=' },
    { env, nowMs: T0, upload: official, parse: localUnsupported });
  assert.equal(xls.ok, true);
  assert.equal(xls.file.format, 'xlsx');
  assert.equal(fileMarker({ name: 'Q4产品评审.pptx', format: 'pptx', bytes: 31589 }), '〔附件：Q4产品评审.pptx · PPT · 31 KB〕');
  assert.equal(fileMarker({ name: '预算表.xlsx', format: 'xlsx', bytes: 2048 }), '〔附件：预算表.xlsx · XLS · 2 KB〕');
  assert.match(fileMarker({ name: 'Q4产品评审.pptx', format: 'pptx', bytes: 31589 }), FILE_MARKER_RE);
  assert.match(fileMarker({ name: '预算表.xlsx', format: 'xlsx', bytes: 2048 }), FILE_MARKER_RE);
  // chatFilesContext → currentDocs 带 pptx/xlsx + 指引可注入
  const att = attachFilesFor(ppt.file, xls.file, env);
  const ctx = chatFilesContext('own-m1', 'main', att.files, { env, nowMs: T0 + 1000 });
  assert.deepEqual(ctx.currentDocs.map((d) => d.name), ['Q4产品评审.pptx', '2026年12月预算表.xlsx']);
  const merged = withMaterialAnalysisGuide(ctx);
  assert.ok(merged.earlierText.includes(MATERIAL_GUIDE_MARK));
  assert.match(merged.earlierText, /Q4产品评审\.pptx/);
  assert.match(merged.earlierText, /2026年12月预算表\.xlsx/);

  // 官方失败 + 本地不支持：如实 unsupported，文案说清现在能读什么
  const failEnv = { ...envAt(), DEEPSEEK_API_KEY: 'sk-test', TOMORROW_DS_FILES: '1' };
  const bad = await addChatFile('own-m1', { name: '旧版报价单.doc', mime: 'application/msword', base64: '0M8R4KGxGuE=' },
    { env: failEnv, nowMs: T0, upload: async () => ({ ok: false, code: 'unsupported' }), parse: localUnsupported });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'unsupported');
  assert.match(bad.message, /PPT（\.pptx）/);
  assert.match(bad.message, /另存为 PDF/);
  assert.doesNotMatch(bad.message, /目前可以读 PDF、Word \.docx 和纯文本。$/);
});

// 用真实 attachToTurn 把两条记录标成本轮使用，供 chatFilesContext 读取
import { attachToTurn } from '../application/chatFiles.js';
function attachFilesFor(a, b, env) {
  // addChatFile 已把记录写进 env.STORE_DATA_DIR；attachToTurn 会校验 owner 并写 usedAt
  return attachToTurn('own-m1', [a.fileId, b.fileId], 'main', { env, nowMs: T0 + 500 });
}

test('⑦ 前端「从任务里选」：真实选材面板接线 + 任务材料文本纯函数（来源/材料摘要/缺失如实/长度封顶/文件名安全）', () => {
  const v4 = read('public/tomorrow-v4.js');
  const chat = read('public/js/tomorrow-chat.js');
  // 菜单点击不再直接 goTab；调用选材面板（保留旧兜底）
  assert.match(chat, /if\(kind === "从任务里选"\)\{ if\(typeof window\.__v4PickTask === "function"\)\{ window\.__v4PickTask\(\); return; \} goTab\("tasks"\); return; \}/);
  // 选材面板：本人任务列表 → /tasks/:id/work → 合成「任务材料-…txt」→ 走已有 __v4Attach（上传/暂存/可撤回/随消息带 fileId）
  assert.match(v4, /window\.__v4PickTask = matpOpen/);
  assert.match(v4, /api\('GET', 'tasks\?limit=50'\)/);
  assert.match(v4, /api\('GET', 'tasks\/' \+ encodeURIComponent\(id\) \+ '\/work'\)/);
  assert.match(v4, /window\.__v4Attach\(new File\(\[text\], fname, \{ type: 'text\/plain' \}\)\)/);
  assert.match(v4, /data-matp-task=/);
  assert.match(v4, /来自你的任务/);
  assert.match(v4, /任务里没写的不要编/);
  assert.match(v4, /role', 'dialog'/);
  assert.match(v4, /aria-modal', 'true'/);
  assert.match(v4, /Escape/);
  // 文件类型放行 pptx/xlsx + 标记/历史小条同步
  assert.match(v4, /if \(\/\\\.pptx\$\/i\.test\(n\) \|\| t === 'application\/vnd\.openxmlformats-officedocument\.presentationml\.presentation'\) return 'pptx'/);
  assert.match(v4, /if \(\/\\\.xlsx\$\/i\.test\(n\) \|\| t === 'application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet'\) return 'xlsx'/);
  assert.match(v4, /pptx: 'PPT', xlsx: 'XLS'/);
  assert.match(v4, /\(PDF\|Word\|文本\|图片\|PPT\|XLS\|文件\)/);

  // 纯函数：从源码抽 matp* 文本构建器在 vm 里跑（不依赖 DOM）
  const s = v4.indexOf('function matpPad(');
  const e = v4.indexOf('window.__v4TaskMaterialText = matpBuildText;');
  assert.ok(s > 0 && e > s);
  const box = {};
  vm.runInNewContext(v4.slice(s, e) + '\n__out = { matpBuildText, matpStatus, matpDate, matpOne };', box);
  const build = box.__out.matpBuildText;
  const task = {
    id: 'task-q1', title: '交季度报告', status: 'succeeded', boardStatus: 'todo', dueAt: new Date(2026, 11, 18, 10, 0, 0).getTime(),
    priority: 'high', tags: ['工作', 'Q4'], projectId: 'proj-1', description: '把 Q4 数据汇总成季度报告，周五前发王经理。',
    result: { title: '交季度报告', items: ['汇总 Q4 三条产品线数据', '核对 10 月退款金额'], uncertainties: ['11 月数据还没拿到'], modeLabel: '聊天里记下', progress: 60, sourceText: '周五前把季度报告交掉' },
    outputFiles: [{ name: 'Q4季度报告-v2.docx' }],
  };
  const work = {
    object: 'taskWork', task, project: { id: 'proj-1', name: 'Q4 收尾' },
    artifacts: [{ title: 'Q4 季度报告', kind: 'docx', filename: 'Q4季度报告.docx', createdAt: '2026-12-13T02:00:00.000Z', sourcesCount: 2, gaps: ['缺 11 月数据'], sourceDetails: [{ title: 'Q4 数据表.xlsx' }, { label: '会议纪要' }] }],
    memoryRefs: [{ excerpt: '王经理要求周五前交季度报告' }],
    process: [{ text: '聊天里记下任务' }],
    agentTasks: [],
    limitations: ['该任务暂无产物登记（work-artifacts.json 中没有 taskId 指向该任务的条目）。'],
  };
  const text = build(task, work);
  for (const kw of ['【来源：来自你的任务', '任务：交季度报告', '状态：待办', '截止：2026-12-18 10:00', '项目：Q4 收尾', '任务描述：', '任务要点 / 结果（2 条）', '待确认 / 不确定', '已产出的材料 / 文件（1 份）', 'Q4 季度报告', '来源 2 条', '标注缺口 1 处', 'Q4 数据表.xlsx', '没有附文件正文', '关联记忆（可能相关，不等于任务事实）', '任务里没写的不要编']) {
    assert.ok(text.includes(kw), '任务材料文本应含：' + kw + '\n---\n' + text);
  }
  // 无产物/无汇总：如实说明，不编材料
  const bare = build({ id: 'task-q2', title: '取快递', status: 'succeeded', result: { items: [] } }, { object: 'taskWork', task: { id: 'task-q2', title: '取快递', status: 'succeeded' }, artifacts: [], memoryRefs: [], process: [], agentTasks: [] });
  assert.match(bare, /已产出的材料 \/ 文件：任务页暂无登记的材料。/);
  assert.match(bare, /来源：来自你的任务/);
  // 超长输入有界：描述 ≤800 字、每条要点 ≤300 字、总数有上限（再长还有 9000 字硬封顶兜底），不会把整份任务原样塞爆 prompt
  const hugeTask = { title: '长任务', description: '字'.repeat(5000), result: { items: Array.from({ length: 12 }, () => '项'.repeat(500)) } };
  const huge = build(hugeTask, { task: hugeTask, artifacts: [] });
  assert.ok(huge.length <= 9000, '摘要应远小于 9000 字，实际 ' + huge.length);
  assert.ok(huge.length < '字'.repeat(5000).length + 5000, '不能把 5000 字描述原样全塞进去');
  assert.match(huge, /任务描述：字{800}/);
  assert.doesNotMatch(huge, /任务描述：字{801}/);
  // 文件名安全：去路径分隔符/〔〕/换行，限 40 字，仍能过服务端标记正则
  const ns = v4.indexOf('function matpFileName(');
  const ne = v4.indexOf('window.__v4TaskMaterialName = matpFileName;');
  vm.runInNewContext(v4.slice(ns, ne) + '\n__out = { matpFileName };', box);
  const fname = box.__out.matpFileName('预算/评审〔终版〕\n第二轮 ' + '很长的标题'.repeat(20));
  assert.match(fname, /^任务材料-[^\\/〔〕\n\r\t]{1,40}\.txt$/);
  assert.ok(fname.length <= '任务材料-'.length + 40 + 4);
  assert.ok(FILE_MARKER_RE.test(fileMarker({ name: fname, format: 'txt', bytes: 5120 })), '合成名产生的标记必须能被服务端正则识别');
});
