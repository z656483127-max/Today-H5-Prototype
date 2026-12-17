// 2026-12-15 用户口径：像 Today 一样默认直接呈现成品；该问的时候才问。
// 偏好/下一步/未来选项（要不要以后扩来源、固定 PDF 还是 4:40 汇报、下次要不要…）不得被当成「需要你确认」的缺口。
// 真正阻断交付的缺件（报价/案例/交付周期等）仍要如实保留。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { tidyMaterialMarkdownWithGaps } from './generate/workPipeline.js';
import { screenGaps, trackTaskGaps } from './application/gapDetect.js';
import { purposeForFile } from './memory/dsFiles.js';
import { isDirectReminderRequest, isDirectTaskRequest, isMaterialRevisionText, routeIntent } from './intentRouter.js';
import { parseWorkTime, humanWhen } from './workTime.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('偏好/下一步问题不再进入「需要你确认」；正文保留、gaps=0', () => {
  const md = [
    '# 今日 AI 动态 · 12月15日', '',
    '## 今天最值得看的一条', '- 国行 Apple 智能正式发布', '',
    '## 其余资讯（与 AI 关联不大）', '- vivo S70 系列新机', '',
    '## 需要你确认',
    '- 今天 AI 消息偏少，要不要以后扩大来源多汇总一些？',
    '- 以后这类 AI 动态，固定做成 PDF，还是照常下午 4:40 文字汇报？',
  ].join('\n');
  const r = tidyMaterialMarkdownWithGaps(md, { title: '今日 AI 动态 · 12月15日' });
  assert.equal(r.markdown.includes('需要你确认'), false, '不应出现需要你确认一节');
  assert.equal(r.gapCount, 0);
  assert.equal(r.gaps.length, 0);
  assert.equal(/要不要以后|固定做成 PDF|4:40|扩大来源/.test(r.markdown), false, '偏好问题应被剔除');
  assert.ok(r.markdown.includes('国行 Apple 智能正式发布'), '正文保留');
  assert.ok(r.markdown.includes('vivo S70'), '正文保留');
});

test('真正阻断交付的缺口仍保留（报价/案例）', () => {
  const md = ['# 客户提案', '', '## 报价', '- 报价：待补', '', '## 案例', '- 待补'].join('\n');
  const r = tidyMaterialMarkdownWithGaps(md, { title: '客户提案' });
  assert.equal(r.markdown.includes('需要你确认'), true);
  assert.equal(r.gapCount >= 1 && r.gapCount <= 3, true);
  assert.ok(r.markdown.includes('报价') || r.markdown.includes('案例'));
});

test('提示词固化：默认直接呈现、偏好问题不算缺口、可查就直接查不先问', () => {
  const persona = read('lib/prompts.js');
  assert.match(persona, /默认直接呈现成品，不要拿偏好问题收尾/);
  assert.match(persona, /不要问“要不要以后扩大来源/);
  const reply = read('server/tomorrow/chat/reply.js');
  assert.match(reply, /默认直接呈现，不要拿问题收尾/);
  assert.match(reply, /偏好、下一步、形式、频率、未来计划都不算缺口/);
  assert.match(reply, /不要先问「要不要我查\/我可以派后台去查，要吗」/);
  const wp = read('server/tomorrow/generate/workPipeline.js');
  assert.match(wp, /MATERIAL_PREFERENCE_Q_RE/);
  assert.match(wp, /偏好\/下一步\/以后选项不算缺口/);
  assert.equal(purposeForFile({ name: 'photo.jpg', mime: 'image/jpeg', vision: true }), 'user_data', '对话图片必须走视觉理解 user_data');
  assert.match(reply, /【附件·图片】/, '图片附件提示模型直接看画面，不只读文字');
});

test('普通聊天不乱问六缺件：简单写作/求建议直接答；真正的项目派活仍问', () => {
  for (const t of ['帮我写一句请假的话，明天下午有事', '我该换工作吗？', '要不要去爬山？', '帮我看看这张图片里写了什么？有哪些要注意的？', '帮我分析这份合同的风险和下一步']) {
    assert.equal(screenGaps({ text: t }).triggered, false, '不该六缺件追问: ' + t);
    assert.equal(trackTaskGaps([t]).questions.length, 0, 'trackTaskGaps 不该追问: ' + t);
  }
  for (const t of ['把客厅装一下吧', '帮我整理客厅装修方案', '这个项目推进一下']) {
    assert.equal(screenGaps({ text: t }).triggered, true, '真正的项目派活仍要澄清: ' + t);
  }
});

test('R8.8 提醒直建：显式提醒+明确时间（一分钟后/1分钟后/明天下午三点）直走聊天执行，不再出草案卡；无时间仍不冒充', () => {
  for (const t of ['一分钟后提醒我睡觉', '1分钟后提醒我睡觉', '一分钟以后提醒我睡觉', '过一分钟提醒我睡觉', '明天下午三点提醒我开会', '提醒我明天下午三点开会', '14:30提醒我交报告']) {
    assert.equal(isDirectReminderRequest(t), true, '应直建: ' + t);
  }
  for (const t of ['提醒我睡觉', '明天下午三点开会', '帮我写一句请假的话，明天下午有事', '今天有什么安排？']) {
    assert.equal(isDirectReminderRequest(t), false, '不该直建: ' + t);
  }
  const chat = fs.readFileSync('public/js/tomorrow-chat.js', 'utf8');
  assert.match(chat, /r\.data\.direct === true/, '前端收到 direct 时走 chat 执行，不出计划草案');
  const wd = fs.readFileSync('server/tomorrow/application/workDelivery.js', 'utf8');
  assert.match(wd, /export async function pushDueReminders/);
  assert.match(wd, /event-reminder\|/);
  const ls = fs.readFileSync('server/tomorrow/loopScheduler.cjs', 'utf8');
  assert.match(ls, /mod\.pushDueReminders/);
});

test('R8.8b 相对时长提醒：一分钟后/十分钟后/过一分钟/一小时后 → 解析成事件+准点提醒（走规则直建，不出草案）', () => {
  const nowMs = Date.parse('2026-12-15T06:30:00.000Z');
  for (const [t, mins, title] of [['一分钟后提醒我睡觉', 1, '睡觉'], ['1分钟后提醒我喝水', 1, '喝水'], ['十分钟后提醒我开会', 10, '开会'], ['过一分钟提醒我交报告', 1, '交报告'], ['一小时后提醒我吃药', 60, '吃药']]) {
    const p = parseWorkTime(t, { nowMs });
    assert.equal(p.ok, true, t + ' 应解析成功');
    assert.equal(p.kind, 'event', t);
    assert.equal(p.title, title, t + ' title');
    assert.equal(Date.parse(p.start), nowMs + mins * 60000, t + ' start=now+min');
    assert.deepEqual(p.reminders, [{ minutesBefore: 0 }], t + ' 准点提醒');
    assert.equal(p.hasReminderWord, true);
    const r = routeIntent(t);
    assert.equal(r.intent, 'event', t + ' 应路由为 event（聊天规则直建）');
  }
  assert.equal(parseWorkTime('提醒我睡觉', { nowMs }).ok, false, '没时间不冒充');
});

test('R8.8c 秒级相对提醒：十秒后保留秒、不进成1分钟、不虚构区间，显示到秒', () => {
  const nowMs = Date.parse('2026-12-15T00:59:59.000Z'); // 上海 08:59:59
  const p = parseWorkTime('十秒钟后提醒我睡觉', { nowMs });
  assert.equal(p.ok, true);
  assert.equal(p.kind, 'event');
  assert.equal(Date.parse(p.start), nowMs + 10_000, '十秒后就是 now+10s，不得 ceil 成1分钟');
  assert.equal(p.end, undefined, '纯提醒不虚构 1 分钟区间');
  assert.deepEqual(p.reminders, [{ minutesBefore: 0 }], '准点提醒');
  assert.equal(p.hasReminderWord, true);
  assert.equal(humanWhen(p.start), '12月15日（周二） 9:00:09', '回执显示到秒');
  assert.equal(humanWhen(new Date(nowMs + 60_000).toISOString()), '12月15日（周二） 9:00:59', '普通整分钟不显示秒');
  assert.equal(routeIntent('十秒钟后提醒我睡觉').intent, 'event');
  const q = parseWorkTime('十秒钟后开会', { nowMs });
  assert.equal(Date.parse(q.start) - nowMs, 10_000);
  assert.ok(q.end, '非提醒类相对事项仍保留默认时长');
});

test('R8.9 任务直建：明确建任务/单条带时间的待办直走聊天执行（不出草案卡）；多条目/无时间仍留给清单确认', () => {
  for (const t of ['帮我建个任务：周五前把方案定稿', '帮我加个待办：明天交报告', '周五前把方案定稿', '明天要交报告', '后天上午交报销单', '明天下午两点给客户打电话']) {
    assert.equal(isDirectTaskRequest(t), true, '应直建: ' + t);
  }
  for (const t of ['明天上午买菜，下午取快递', '提醒我睡觉', '提醒我明天下午三点开会', '这个项目推进一下', '下周要交东西，还有开会', '今天有什么安排？']) {
    assert.equal(isDirectTaskRequest(t), false, '不该走任务直建: ' + t);
  }
  const wd = fs.readFileSync('server/tomorrow/application/workDelivery.js', 'utf8');
  assert.match(wd, /it\.kind !== 'routine'/);
  assert.match(wd, /routine-run\|/);
  const route = fs.readFileSync('app/api/tomorrow/intent/route.js', 'utf8');
  assert.match(route, /isDirectReminderRequest\(text\) \|\| isDirectTaskRequest\(text\)/);
});

test('R8.10 任务到期也进铃铛+30s推送：collectDueDeliveries 写 task_due；pushDueReminders 接 task_due 且与 push_guardian 同 dedupKey；铃铛点 task_due 跳任务页', () => {
  const wd = fs.readFileSync('server/tomorrow/application/workDelivery.js', 'utf8');
  assert.match(wd, /kind: 'task_due'/);
  assert.match(wd, /it\.kind !== 'task_due'/);
  assert.match(wd, /svc\.dedupKeyOf\(\{ actor, taskId/);
  const bell = fs.readFileSync('public/tomorrow-notifications.js', 'utf8');
  assert.match(bell, /item\.kind === 'task_due'/);
  assert.match(bell, /data-tab="tasks"/);
});

test('R9.0 按用户描述修订：能识别「把标题改成/第二段改成/删掉参考来源第2条/加一节风险/其他别动」；普通聊天与新生成不误伤', () => {
  for (const t of ['把年度总结的标题改成《2026 年度总结：把事做成》，其他内容别动', '把这份可视化材料的标题改成《今日 AI 观察 · 12月15日》，其他内容保持不变', '删掉参考来源里第 2 条，其他不变', '把第二段改成更简洁的说法', '给这份材料加一节风险', '把最后一段删掉', '语气再正式一点，其他别动', '再详细一点并且把你的分析和判断加入到里面', '再详细一点', '详细一点，加上你的分析和判断', '把你的判断加进去', '展开讲讲', '再来一版更详细的', '加一些你的判断', '重做一版', '重新生成一版，详细一点']) {
    assert.equal(isMaterialRevisionText(t), true, '应识别为修订: ' + t);
  }
  for (const t of ['做一个可视化ai材料', '帮我做一个今日ai动态的可视化材料', '明天要交报告', '今天有什么安排？', '把客厅装一下吧', '帮我写一句请假的话']) {
    assert.equal(isMaterialRevisionText(t), false, '不该识别为修订: ' + t);
  }
  const reply = fs.readFileSync('server/tomorrow/chat/reply.js', 'utf8');
  assert.match(reply, /MATERIAL_REVISION_GUIDE/);
  assert.match(reply, /若用户要求「再详细一点\/更详细\/展开讲讲\/加上你的分析判断」/);
  assert.match(reply, /上一版内容（修订底稿）/);
  const wp = fs.readFileSync('server/tomorrow/generate/workPipeline.js', 'utf8');
  assert.match(wp, /revisionArtifact/);
  assert.match(wp, /revisionMarkdown/);
  const reg = fs.readFileSync('server/tomorrow/application/chatArtifactRegistry.js', 'utf8');
  assert.match(reg, /revisionMarkdown/);
  const route = fs.readFileSync('app/api/chat/route.js', 'utf8');
  assert.match(route, /revision: revision === true/);
});
