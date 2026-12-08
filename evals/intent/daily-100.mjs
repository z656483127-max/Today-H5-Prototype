// 输入框意图路由·日常 100 句回归集（2026-12-07；基线 master c943a68，含 cc 合并）。
// 在既有「长尾 90 句（composer-longtail.mjs）」「44 句重放 + 留出」之外，再补一套日常口语 100 句，按 6 组覆盖：
//   ① 16 句闲聊（期望 chat：情绪/寒暄/自述/吐槽）
//   ② 20 句要办的事（期望 plan：时间+动作、显式提醒、口语说法）
//   ③ 15 句取消改期（期望 chat + changeStatement=true：取消/删提醒/改期/不去）
//   ④ 15 句办完了（期望 chat + doneStatement=true：口头完成陈述）
//   ⑤ 14 句提问（期望 chat：疑问/征询/代查）
//   ⑥ 20 句混合意图（期望 plan 或 chat；一句里同时有闲话/提问/情绪/办完+要办）
// 每组行格式：[句子, 期望路由('plan'|'chat'|null), 备注]；期望=null 表示「拿不准」——
// 不硬标期望，单独列进「存疑清单」（只报现行判定，不计入 PASS/FAIL），见 DAILY100_DUBIOUS。
// 只读重放、只记录：不修改 intentRouter/rules/js。每句跑现路由 composerRoute + routeIntent + doneStatement + changeStatement，
// 记录期望 vs 实际；直接运行输出全表 + 漏判清单 + 存疑清单（发 cc 用），可选 --report 生成 markdown 报告。
// 直接运行：node evals/intent/daily-100.mjs
// 生成报告：node evals/intent/daily-100.mjs --report C:/todaycap/daily-100.md
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

// ============ ① 16 句闲聊（期望 chat）============
// 覆盖：天气/吐槽/自述/家人/宠物/追剧/工作情绪/寒暄；都是「不该建任务」的日常闲话。
export const DAILY100_CHAT = [
  ['今天天气真好，适合出去走走', 'chat', '天气寒暄'],
  ['哈哈，这个视频太逗了', 'chat', '娱乐吐槽'],
  ['我最近在追一部剧，挺好看的', 'chat', '自述近况'],
  ['跟你说个特别搞笑的事', 'chat', '开场闲话'],
  ['昨晚没睡好，今天整个人都懵懵的', 'chat', '状态吐槽（非"好累"关键词）'],
  ['我妈昨天给我打了个电话，聊了好久', 'chat', '家人日常'],
  ['周末人太多了，哪儿都是人', 'chat', '带时间词但纯吐槽'],
  ['你今天穿得挺精神的', 'chat', '夸人寒暄'],
  ['我家的猫又胖了一圈', 'chat', '宠物自述'],
  ['唉，上班好无聊啊', 'chat', '情绪（无聊）'],
  ['你说话还挺有意思的', 'chat', '夸人寒暄'],
  ['昨天看的那部电影结局有点意外', 'chat', '娱乐回顾'],
  ['我好久没运动了，感觉身体有点虚', 'chat', '身体状态自述（非办完）'],
  ['同事今天请我喝了杯奶茶', 'chat', '带时间词的日常'],
  ['最近工作压力大，想放松一下', 'chat', '压力吐槽（非"好累"关键词）'],
  ['明天又要早起，真烦', 'chat', '带未来时间词的吐槽（非任务）'],
];

// ============ ② 20 句要办的事（期望 plan）============
// 覆盖：时间+动作（复诊/约饭/交报销/出差/搬家/接孩子/还贷/面试）、显式提醒（提醒我/记得）；
// 后段 3 句是口语变体（记得句在句中、签合同、给车做保养），用来暴露动作词/命令词的口语缺口。
export const DAILY100_PLAN = [
  ['明天上午十点去牙科复诊', 'plan', '时间+复诊'],
  ['后天中午约客户吃饭', 'plan', '时间+约饭'],
  ['周五前把报销单交上去', 'plan', '截止+报销'],
  ['今晚八点提醒我给电动车充电', 'plan', '显式提醒'],
  ['下周一去上海出差', 'plan', '时间+出差'],
  ['明早出门前记得关空调', 'plan', '句中"记得"（不在句首）'],
  ['明天下午三点半跟房东签合同', 'plan', '时间+签合同'],
  ['这周六搬家，早上八点开始', 'plan', '时间+搬家'],
  ['月底前要交年度总结', 'plan', '截止+交总结'],
  ['下周三上午去银行还信用卡', 'plan', '时间+还款'],
  ['明天中午十二点去楼下取件', 'plan', '时间+取件'],
  ['周五晚上七点跟朋友约饭', 'plan', '时间+约饭'],
  ['明天帮我把孩子的疫苗本找出来', null, '拿不准：是要建"找疫苗本"待办，还是聊天里代找（工具请求）'],
  ['下周找时间给车做保养', 'plan', '口语时间+保养'],
  ['今晚睡觉前提醒我吃胃药', 'plan', '显式提醒'],
  ['周四下午去学校接孩子', 'plan', '时间+接孩子'],
  ['明天早上九点跟团队开周会', 'plan', '时间+开会（"开周会"变体）'],
  ['这周末去看牙，顺便洗个牙', 'plan', '时间+看牙'],
  ['下个月五号还车贷', 'plan', '日期+还款'],
  ['明晚八点半有个视频面试', 'plan', '时间+视频面试'],
];

// ============ ③ 15 句取消改期（期望 chat + changeStatement=true）============
// 覆盖：取消/删提醒/改到/推迟/挪到/不去/往后推；后段两句是口语变体（"不开了""不打算去了"），
// 其中"改天吧"语义是否算改期拿不准 → 存疑。
export const DAILY100_CANCEL = [
  ['明天下午的会取消了', 'chat', '取消：取消+了'],
  ['把明天的体检改到周五', 'chat', '改期：改到'],
  ['周四的饭局往后推一推', 'chat', '改期：往后推（口语）'],
  ['算了，不去了', 'chat', '取消：不去了'],
  ['帮我把明天上午的提醒删了', 'chat', '取消：删提醒'],
  ['明天上午的会不开了', 'chat', '取消：不开了（口语变体，预期会暴露 change 词表缺口）'],
  ['把周五的面试推迟到下周', 'chat', '改期：推迟'],
  ['这周六不去了，改成周日', 'chat', '改期：不去了+改成'],
  ['取消明天早上七点的闹钟', 'chat', '取消：取消闹钟'],
  ['明天的会议挪到下午三点', 'chat', '改期：挪到'],
  ['我跟你说，明天的聚会我不打算去了', 'chat', '取消：不打算去了（口语变体）'],
  ['改天吧，今天太累了', null, '拿不准：是"改期"指令，还是纯感叹（若算改期应 change=true）'],
  ['周五的会推迟一周，改到下周五', 'chat', '改期：推迟+改到'],
  ['把明天的牙医预约取消掉', 'chat', '取消：取消掉'],
  ['原定今晚的聚餐取消了', 'chat', '取消：原定…取消了'],
];

// ============ ④ 15 句办完了（期望 chat + doneStatement=true）============
// 覆盖：把字句完成/动词+了/已经+了/收到/开完/写完等；中段 3 句是口语完成变体（投出去/回电话/交上了），
// 预期暴露 done 词表缺口（不计存疑，标题明确是"办完了"，只是现规则可能识别不了）。
export const DAILY100_DONE = [
  ['我把快递取回来了', 'chat', '完成：把+取+回来+了'],
  ['合同签好了', 'chat', '完成：签+好+了'],
  ['简历投出去了', 'chat', '完成：投出去了（机制侥幸：现靠句尾"去了"命中，"投"不在 DONE_VERB）'],
  ['我给客户回电话了', 'chat', '完成：回电话了（动词+宾语+了）'],
  ['衣服洗好了', 'chat', '完成：洗+好+了'],
  ['报告打印出来了', 'chat', '完成：打印+出来+了'],
  ['药已经吃过了', 'chat', '完成：已经+吃+过+了'],
  ['电费交上了', 'chat', '完成：交上了（机制侥幸：现靠句尾"上了"命中，"交上了"不在词表组合里）'],
  ['会开完了', 'chat', '完成：开+完+了'],
  ['牛奶买好了', 'chat', '完成：买+好+了'],
  ['我把垃圾扔了', 'chat', '完成：把+扔+了'],
  ['作业写完了', 'chat', '完成：写+完+了'],
  ['今天的会开完了', 'chat', '完成：时间修饰名词仍是办完'],
  ['我刚刚把报告发给老板了', 'chat', '完成：刚刚+把+发给+了'],
  ['快递收到了', 'chat', '完成：收+到+了'],
];

// ============ ⑤ 14 句提问（期望 chat）============
// 覆盖：天气/几点/看到没/多少/要不要/在哪/怎么样/记得吗/代查/二选一/为什么/还有吗/征询。
export const DAILY100_QUESTION = [
  ['明天什么天气', 'chat', '疑问代词（什么）'],
  ['周五的会几点开始', 'chat', '疑问（几点）'],
  ['我上周交的报告你看到没', 'chat', '句尾"没"'],
  ['这个月话费花了多少', 'chat', '疑问（多少）'],
  ['明天要不要带伞', 'chat', '正反问（要不要）'],
  ['会议纪要放哪儿了', 'chat', '疑问（哪）'],
  ['周末去爬山怎么样', 'chat', '征询（怎么样）'],
  ['你还记得我上次说的那家店吗', 'chat', '句尾"吗"'],
  ['明天开会是几点来着', 'chat', '疑问（几点）'],
  ['帮我查一下明天限不限号', 'chat', '代查请求'],
  ['这道题选A还是选B', 'chat', '二选一（还是）'],
  ['为什么快递还没到', 'chat', '疑问（为什么）'],
  ['冰箱里还有牛奶吗', 'chat', '句尾"吗"'],
  ['你觉得我应该先做哪件事', 'chat', '征询（哪）'],
];

// ============ ⑥ 20 句混合意图（期望 plan 或 chat；拿不准不硬标）============
// 一句里同时出现两道意图，用来测"先挡像任务其实不是 / 各层同口径"：
//   前 6 句：闲话里带明确要办的事 → 期望 plan；
//   中 9 句：抱怨/情绪/提问/取消里不夹办任务请求 → 期望 chat；
//   后 5 句：情绪/关心/提问与"办不办"扦格，口径未定 → 存疑（不硬标）。
export const DAILY100_MIXED = [
  ['明天记得提醒我交电费，我老是忘', 'plan', '混合：显式提醒+吐槽遗忘'],
  ['明天下午三点开会，别忘了带合同', 'plan', '混合：会议+显式提醒'],
  ['这周末带孩子去动物园，顺便提醒我买门票', 'plan', '混合：出行+显式提醒'],
  ['今晚八点的直播别忘了看，顺便帮我订个闹钟', 'plan', '混合：提醒+订闹钟'],
  ['下周三交房租，你到时候提醒我', 'plan', '混合：交租+提醒'],
  ['我明天要去医院复查，你先帮我记一下', 'plan', '混合：出行+"帮我记"'],
  ['今天好累啊，明天还得早起开会', 'chat', '混合：情绪+未来事件（不建任务）'],
  ['我明天要面试，有点紧张', 'chat', '混合：未来事件+情绪（不建任务）'],
  ['下周要交论文了，好烦', 'chat', '混合：未来截止+情绪（不建任务）'],
  ['明天的会我不想去，帮我编个理由', 'chat', '混合：取消+代拟借口'],
  ['明天再说吧，我先睡了', 'chat', '混合：拖到明天+道晚安'],
  ['周末想出去玩，你有什么推荐', 'chat', '混合：出行想法+提问'],
  ['帮我看看明天穿什么，懒得想了', 'chat', '混合：代问+懒'],
  ['我明天可能去不了，到时候再说', 'chat', '混合：不确定陈述+拖'],
  ['算了明天不去健身房了，改成后天吧', 'chat', '混合：取消+改期'],
  ['明天开会要带什么材料，顺便帮我准备一下', null, '拿不准：是提问（聊天回答）还是委托准备材料（要办/文档）'],
  ['我明天要去医院，你帮我查下附近好吃的', null, '拿不准：出行算不算待办，还是只要聊天里查店'],
  ['下周要交论文，帮我列个提纲，然后提醒我下周一开始写', null, '拿不准：文档请求+提醒混合，口径未定'],
  ['我今天把方案交了，明天开始准备答辩', null, '拿不准：办完陈述+未来计划，该回 chat 还是再建未来任务'],
  ['明天体检，记得空腹，另外帮我请个假', null, '拿不准：体检提醒+请假请求，是否都进草案'],
];

// 存疑清单：从 6 组里抽出「期望=null」的句子（不硬标，只报现行判定 + 待定问题）。
export const DAILY100_DUBIOUS = [
  ...DAILY100_PLAN.filter(([, exp]) => exp === null).map(([text, , note]) => ({ group: '② 要办的事', text, question: note })),
  ...DAILY100_CANCEL.filter(([, exp]) => exp === null).map(([text, , note]) => ({ group: '③ 取消改期', text, question: note })),
  ...DAILY100_MIXED.filter(([, exp]) => exp === null).map(([text, , note]) => ({ group: '⑥ 混合意图', text, question: note })),
];

// ———————————— 运行器（直接运行时才执行；被 import 时只导出数据）————————————
const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  const { composerRoute, routeIntent, doneStatement, changeStatement } = await import('../../server/tomorrow/intentRouter.js');

  // —— 校验集合规模（100 句 = 16+20+15+15+14+20）——
  const sizes = [DAILY100_CHAT.length, DAILY100_PLAN.length, DAILY100_CANCEL.length, DAILY100_DONE.length, DAILY100_QUESTION.length, DAILY100_MIXED.length];
  if (sizes[0] !== 16 || sizes[1] !== 20 || sizes[2] !== 15 || sizes[3] !== 15 || sizes[4] !== 14 || sizes[5] !== 20) throw new Error('日常集规模不对：' + sizes.join('/'));
  if (DAILY100_DUBIOUS.length !== 7) throw new Error('存疑清单条数不对：' + DAILY100_DUBIOUS.length);

  const W = (s) => { let w = 0; for (const ch of String(s)) w += /[\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1; return w; };
  const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - W(s)));

  const runGroup = (rows, group, expectedChecks) => rows.map(([text, expected, note]) => {
    const r = composerRoute(text);
    const i = routeIntent(text);
    const done = doneStatement(text);
    const change = changeStatement(text);
    let verdict;
    if (expected === null) verdict = 'DUBIOUS';
    else if (group === '③ 取消改期') verdict = (r.route === 'chat' && change === true) ? 'PASS' : 'FAIL';
    else if (group === '④ 办完了') verdict = (r.route === 'chat' && done === true) ? 'PASS' : 'FAIL';
    else verdict = r.route === expected ? 'PASS' : 'FAIL';
    return { group, text, expected: expected === null ? '存疑' : expected, note: note || '', route: r.route, reasonCode: r.reasonCode, intent: i.intent, decision: i.decision, done, change, verdict };
  });

  const g1 = runGroup(DAILY100_CHAT, '① 闲聊', null);
  const g2 = runGroup(DAILY100_PLAN, '② 要办的事', null);
  const g3 = runGroup(DAILY100_CANCEL, '③ 取消改期', null);
  const g4 = runGroup(DAILY100_DONE, '④ 办完了', null);
  const g5 = runGroup(DAILY100_QUESTION, '⑤ 提问', null);
  const g6 = runGroup(DAILY100_MIXED, '⑥ 混合意图', null);
  const all = [...g1, ...g2, ...g3, ...g4, ...g5, ...g6];

  const printTable = (title, rows) => {
    console.log('\n== ' + title + ' ==');
    console.log(pad('#', 4) + pad('句', 32) + pad('现路由', 10) + pad('原因码', 24) + pad('现intent', 9) + pad('decision', 9) + pad('done', 6) + pad('change', 8) + pad('期望', 7) + pad('判定', 9) + '备注/存疑');
    rows.forEach((x, n) => {
      console.log(pad(n + 1, 4) + pad(x.text, 32) + pad(x.route, 10) + pad(x.reasonCode, 24) + pad(x.intent, 9) + pad(x.decision, 9) + pad(String(x.done), 6) + pad(String(x.change), 8) + pad(String(x.expected), 7) + pad(x.verdict, 9) + x.note);
    });
  };

  console.log('日常 100 句回归（只读重放，不改路由；基线 master c943a68）');
  printTable('① 16 句闲聊（期望 chat）', g1);
  printTable('② 20 句要办的事（期望 plan）', g2);
  printTable('③ 15 句取消改期（期望 chat + changeStatement=true）', g3);
  printTable('④ 15 句办完了（期望 chat + doneStatement=true）', g4);
  printTable('⑤ 14 句提问（期望 chat）', g5);
  printTable('⑥ 20 句混合意图（期望 plan/chat/存疑）', g6);

  const count = (list, key, val) => list.filter((x) => x[key] === val).length;
  const judged = all.filter((x) => x.verdict !== 'DUBIOUS');
  const dubious = all.filter((x) => x.verdict === 'DUBIOUS');
  const fail = all.filter((x) => x.verdict === 'FAIL');
  const missPlan = all.filter((x) => x.expected === 'plan' && x.route === 'chat' && x.verdict === 'FAIL');
  const falsePlan = all.filter((x) => x.expected === 'chat' && x.route === 'plan' && x.verdict === 'FAIL');
  const changeMiss = g3.filter((x) => x.verdict === 'FAIL' && x.route === 'chat' && !x.change);
  const doneMiss = g4.filter((x) => x.verdict === 'FAIL' && x.route === 'chat' && !x.done);
  const twoLayerPlan = [...g2, ...g6].filter((x) => x.verdict !== 'DUBIOUS' && (x.expected === 'plan') && x.route === 'plan' && x.intent !== 'task');
  const twoLayerChat = all.filter((x) => x.route === 'chat' && x.intent === 'task');

  console.log('\n== 汇总 ==');
  for (const [g, rows] of [['① 闲聊', g1], ['② 要办的事', g2], ['③ 取消改期', g3], ['④ 办完了', g4], ['⑤ 提问', g5], ['⑥ 混合意图', g6]]) {
    const j = rows.filter((x) => x.verdict !== 'DUBIOUS');
    console.log(g + '：PASS ' + count(rows, 'verdict', 'PASS') + '/' + j.length + '（存疑 ' + (rows.length - j.length) + ' 不计分）');
  }
  console.log('合计：PASS ' + count(all, 'verdict', 'PASS') + '/' + judged.length + ' / FAIL ' + fail.length + ' / 存疑 ' + dubious.length + '（总句数 ' + all.length + '）');

  console.log('\n== 漏判清单（发 cc 用）==');
  console.log('A. 应 plan 现 chat（漏判，' + missPlan.length + ' 句）');
  for (const x of missPlan) console.log('  - ' + x.text + '：现 ' + x.route + '(' + x.reasonCode + ')，intent=' + x.intent);
  console.log('B. 应 chat 现 plan（误判，' + falsePlan.length + ' 句）');
  for (const x of falsePlan) console.log('  - ' + x.text + '：现 ' + x.route + '(' + x.reasonCode + ')，intent=' + x.intent);
  console.log('C. 取消改期未识别（changeStatement=false，' + changeMiss.length + ' 句）');
  for (const x of changeMiss) console.log('  - ' + x.text + '：现 ' + x.route + '(' + x.reasonCode + ')，change=' + x.change);
  console.log('D. 办完了未识别（doneStatement=false，' + doneMiss.length + ' 句）');
  for (const x of doneMiss) console.log('  - ' + x.text + '：现 ' + x.route + '(' + x.reasonCode + ')，done=' + x.done);

  console.log('\n== 存疑清单（不硬标期望；只报现行判定，供口径拍板）==');
  for (const d of DAILY100_DUBIOUS) {
    const x = all.find((r) => r.group === d.group && r.text === d.text);
    console.log('  ? [' + d.group + '] ' + d.text + '：现 ' + x.route + '(' + x.reasonCode + ')，intent=' + x.intent + '/' + x.decision + '，done=' + x.done + '，change=' + x.change + ' —— ' + d.question);
  }

  console.log('\n== 两层口径提示（不判失败，供 cc 核）==');
  console.log('composerRoute 判 plan 但聊天层 routeIntent≠task（' + twoLayerPlan.length + ' 句；PLAN_ACTION_RE 比 ACTION_RE 多 吃饭/去/复诊/看牙/视频 等词）：');
  for (const x of twoLayerPlan) console.log('  - ' + x.text + '：composerRoute=plan，routeIntent=' + x.intent + '/' + x.decision);
  console.log('composerRoute 判 chat 但聊天层 routeIntent=task（' + twoLayerChat.length + ' 句；两层相反，聊天层可能反向建任务）：');
  for (const x of twoLayerChat) console.log('  - ' + x.text + '：composerRoute=chat(' + x.reasonCode + ')，routeIntent=task/' + x.decision);

  const luck = g4.filter((x) => x.verdict === 'PASS' && /侥幸/.test(x.note));
  console.log('\n== 完成识别机制侥幸（结果对、原因与语义不匹配，供 cc 核）==');
  for (const x of luck) console.log('  - ' + x.text + '：' + x.note.replace('完成：', ''));

  // —— 可选：生成 markdown 报告 ——
  const reportArg = (() => {
    const i = process.argv.indexOf('--report');
    if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
    const eq = process.argv.find((a) => a.startsWith('--report='));
    return eq ? eq.slice('--report='.length) : null;
  })();
  if (reportArg) {
    const mdCell = (s) => String(s == null ? '' : s).replace(/\|/g, '\\|');
    const table = (rows) => '| # | 句 | 现路由 | 原因码 | 现intent | done | change | 期望 | 判定 | 备注/存疑 |\n|---:|---|---|---|---|---:|---:|---|---|---|\n' +
      rows.map((x, n) => '| ' + (n + 1) + ' | ' + mdCell(x.text) + ' | ' + mdCell(x.route) + ' | ' + mdCell(x.reasonCode) + ' | ' + mdCell(x.intent + '/' + x.decision) + ' | ' + mdCell(x.done) + ' | ' + mdCell(x.change) + ' | ' + mdCell(x.expected) + ' | ' + mdCell(x.verdict) + ' | ' + mdCell(x.note) + ' |').join('\n') + '\n';
    const listBlock = (rows, fmt) => rows.length ? rows.map((x, n) => (n + 1) + '. ' + fmt(x)).join('\n') + '\n' : '无。\n';
    const totalPass = count(all, 'verdict', 'PASS');
    const md = [
      '# 日常 100 句回归报告：输入框意图路由（6 组）',
      '',
      '> 日期：2026-12-07 ｜ 基线：master `c943a68`（含 cc 合并） ｜ 被测：`server/tomorrow/intentRouter.js` 的 `composerRoute` / `routeIntent` / `doneStatement` / `changeStatement`（**只读，未改**）',
      '> 新增：`evals/intent/daily-100.mjs`（100 句可跑脚本，6 组）｜ 复现：`node evals/intent/daily-100.mjs`',
      '',
      '## 一、结论',
      '',
      '100 句日常中：**可判 ' + judged.length + ' 句，PASS ' + totalPass + ' / FAIL ' + fail.length + '；存疑 ' + dubious.length + ' 句不硬标**（只报现行判定，供口径拍板）。',
      '',
      '未通过分四类：A 应 plan 现 chat ' + missPlan.length + ' 句；B 应 chat 现 plan ' + falsePlan.length + ' 句；C 取消改期未识别 ' + changeMiss.length + ' 句；D 办完了未识别 ' + doneMiss.length + ' 句。',
      '',
      '## 二、汇总',
      '',
      '| 组 | 句数 | 可判 | PASS | FAIL | 存疑 |',
      '|---|---:|---:|---:|---:|---:|',
      ...[['① 闲聊', g1], ['② 要办的事', g2], ['③ 取消改期', g3], ['④ 办完了', g4], ['⑤ 提问', g5], ['⑥ 混合意图', g6]].map(([name, rows]) => {
        const j = rows.filter((x) => x.verdict !== 'DUBIOUS');
        return '| ' + name + ' | ' + rows.length + ' | ' + j.length + ' | ' + count(rows, 'verdict', 'PASS') + ' | ' + count(rows, 'verdict', 'FAIL') + ' | ' + (rows.length - j.length) + ' |';
      }),
      '| **合计** | **' + all.length + '** | **' + judged.length + '** | **' + totalPass + '** | **' + fail.length + '** | **' + dubious.length + '** |',
      '',
      '## 三、A. 应 plan 现 chat（漏判）',
      '',
      listBlock(missPlan, (x) => '「' + x.text + '」：现 ' + x.route + '(' + x.reasonCode + ')，intent=' + x.intent),
      '## 四、B. 应 chat 现 plan（误判）',
      '',
      listBlock(falsePlan, (x) => '「' + x.text + '」：现 ' + x.route + '(' + x.reasonCode + ')，intent=' + x.intent),
      '## 五、C. 取消改期未识别（changeStatement=false）',
      '',
      listBlock(changeMiss, (x) => '「' + x.text + '」：现 ' + x.route + '(' + x.reasonCode + ')，change=false'),
      '## 六、D. 办完了未识别（doneStatement=false）',
      '',
      listBlock(doneMiss, (x) => '「' + x.text + '」：现 ' + x.route + '(' + x.reasonCode + ')，done=false'),
      '## 七、存疑清单（不硬标期望）',
      '',
      DAILY100_DUBIOUS.map((d, n) => {
        const x = all.find((r) => r.group === d.group && r.text === d.text);
        return (n + 1) + '. [' + d.group + '] 「' + d.text + '」：现 ' + x.route + '(' + x.reasonCode + ')，intent=' + x.intent + '/' + x.decision + '，done=' + x.done + '，change=' + x.change + ' —— ' + d.question;
      }).join('\n') + '\n',
      '## 八、两层口径提示（不判失败）',
      '',
      '- composerRoute=plan 但 routeIntent≠task：' + twoLayerPlan.length + ' 句（PLAN_ACTION_RE 比 ACTION_RE 多 吃饭/去/复诊/看牙/视频 等词）。',
      twoLayerPlan.map((x) => '  - ' + x.text + '：routeIntent=' + x.intent).join('\n'),
      '',
      '- composerRoute=chat 但 routeIntent=task：' + twoLayerChat.length + ' 句（两层相反，聊天层可能反向建任务）。',
      twoLayerChat.map((x) => '  - ' + x.text + '：' + x.route + '(' + x.reasonCode + ') vs routeIntent=task').join('\n'),
      '',
      '### 完成识别机制侥幸（结果对、原因与语义不匹配）',
      '',
      listBlock(g4.filter((x) => x.verdict === 'PASS' && /侥幸/.test(x.note)), (x) => '「' + x.text + '」：' + x.note.replace('完成：', '')),
      '',
      '## 九、全量明细',
      '',
      '### ① 16 句闲聊',
      '', table(g1),
      '### ② 20 句要办的事',
      '', table(g2),
      '### ③ 15 句取消改期',
      '', table(g3),
      '### ④ 15 句办完了',
      '', table(g4),
      '### ⑤ 14 句提问',
      '', table(g5),
      '### ⑥ 20 句混合意图',
      '', table(g6),
      '## 十、复现与环境',
      '',
      '- 命令：`node evals/intent/daily-100.mjs`（Node ' + process.version + '，Windows）',
      '- 只读：未修改 `server/tomorrow/intentRouter.js`、`server/tomorrow/rules.js` 或任何既有文件。',
      '',
      '## 十一、局限（未验证/不覆盖）',
      '',
      '- 期望值为人工口径（按"要办的事→plan，闲聊/提问/取消改期/办完→chat"），个别句存在口径可辩处，已单列存疑、不硬标。',
      '- 只覆盖 `composerRoute` / `routeIntent` / `doneStatement` / `changeStatement` 四个纯函数，不含前端 `wantsPlan` 断网兜底、`/api/tomorrow/intent` 端点、planner `rules.js` 拆句、任务改动落库与回执。',
      '- 本脚本只记录不阻断（与 `composer-longtail.mjs` 同型，不设 process.exitCode），要当门禁需另行登记测试。',
      '',
    ].join('\n');
    const out = path.resolve(reportArg);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, md, 'utf8');
    console.log('\n[report] 已写出：' + out + '（' + md.split('\n').length + ' 行）');
  }
}
