// 输入框意图路由·长尾回归集（DSH 任务②，2026-12-06；基线 master 7ba6538）。
// 在既有「44 句审计重放 + 67 句回放/32 句留出」之外，补一套口语长尾 90 句：
//   ① 40 句口语路由（plan/chat 混合：口语时间、含糊陈述、混合意图、口语请求）
//   ② 30 句计划（期望全部 plan：含时间词/动作词的常见说法 + 口语变体）
//   ③ 20 句口头完成（期望 composerRoute=chat 且 doneStatement=true：口语"办完了"的说法）
// 只读重放、只记录：不修改 intentRouter/rules/js。每句跑现路由 composerRoute + routeIntent（③另跑 doneStatement），
// 记录期望 vs 实际；直接运行输出全表 + 漏判清单（发 cc 用），可选 --report 生成 markdown 报告。
// 行格式：① ② [句子, 期望路由, 备注, 疑似缺口]；③ [句子, 备注, 疑似缺口]（期望固定 chat+done）。
// 疑似缺口是对未通过项的初步归因，供 cc 核对；通过项留空。
// 直接运行：node evals/intent/composer-longtail.mjs
// 生成报告：node evals/intent/composer-longtail.mjs --report C:/todaycap/longtail-regress.md
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

// ============ ① 40 句口语路由（plan/chat 混合）============
// 覆盖：口语时间（下班/一会儿/过两天/礼拜X）、口语请求（把…取了/开个会/视频）、含糊陈述（可能去不了/还是问句）、
// 混合意图（未来计划句尾带"了"）、否定提醒、日常疑问/情绪/致谢/取消。
export const LONGTAIL_ROUTE = [
  // —— 期望 plan（口语化"要办的事"）——
  ['明天中午跟老张吃饭', 'plan', '口语约饭：时间+吃饭', ''],
  ['这周末去趟医院', 'plan', '时间+去医院', ''],
  ['后天陪我妈去超市', 'plan', '时间+陪同办事', ''],
  ['今晚跟同事聚餐', 'plan', '时间+聚餐', ''],
  ['下周三交房租', 'plan', '时间+交房租', ''],
  ['周五前把方案发出去', 'plan', '截止+发方案', ''],
  ['晚上八点提醒我吃药', 'plan', '显式提醒', ''],
  ['记得带伞', 'plan', '显式提醒（记得…）', ''],
  ['下班顺路买点菜', 'plan', '口语时间"下班"+买菜', '"下班"单独不在 PLAN_TIME_RE（只认 下班前/下班后）'],
  ['回头提醒我给物业打个电话', 'plan', '显式提醒', ''],
  ['明天帮我把快递取了', 'plan', '未来请求：明天+取快递', '动作表只有"取快递/取件…"，"把…取了"不命中'],
  ['明天上午十点跟客户视频', 'plan', '时间+视频会议', '动作表无"视频"（只有 开会/会议）'],
  ['晚上八点开个会', 'plan', '时间+开会', '动作表是"开会"，"开个会"不命中'],
  ['下周一早上九点面试', 'plan', '时间+面试', ''],
  ['周三下午去见客户', 'plan', '时间+见客户', ''],
  ['周日带娃去上钢琴课', 'plan', '时间+上课', ''],
  ['今晚十点前把报告写完', 'plan', '截止+写报告', '动作表无"写"（有意留给文档规则，但本句确是要办的事）'],
  ['明天去车管所换驾照', 'plan', '时间+去办事', ''],
  ['一会儿去趟超市', 'plan', '口语时间"一会儿"+去超市', '"一会儿"不在时间词表'],
  ['过两天给张总回个电话', 'plan', '口语时间"过两天"+回电话', '"过两天"不在时间词表'],
  ['这礼拜天去爬山', 'plan', '口语时间"礼拜天"+去爬山', '"礼拜X"不在时间词表（只认 周X/周末）'],
  ['月底之前把论文交了', 'plan', '未来截止+交论文', 'doneStatement 把未来计划误判成已完成（句尾"交了"）'],
  ['周六早上陪孩子上兴趣班', 'plan', '时间+陪孩子上课', '"上…课"不匹配"上兴趣班"；"陪"不在动作表'],
  ['明天中午提醒我取快递', 'plan', '显式提醒', ''],
  ['帮我订一下明天中午的位子', 'plan', '时间+订位子（请求代办）', ''],
  // —— 期望 chat（疑问/含糊/情绪/致谢/取消）——
  ['明天你有空吗', 'chat', '疑问（吗）', ''],
  ['周末要不要一起爬山', 'chat', '邀请疑问（要不要）', ''],
  ['明天中午吃什么好', 'chat', '疑问（什么）', ''],
  ['明天会不会下雨', 'chat', '疑问（会不会）', ''],
  ['今天好累啊', 'chat', '情绪', ''],
  ['帮我看看明天穿什么', 'chat', '代问/咨询（帮我看看）', ''],
  ['谢谢啊，昨天多亏你', 'chat', '致谢', ''],
  ['明天的会我不想去', 'chat', '不想去/取消类', ''],
  ['明天可能去不了', 'chat', '含糊：不确定陈述，不是派活', '时间+动作"去"命中 → plan（误判）'],
  ['明天上午开会还是下午开会', 'chat', '选择疑问（还是）', '"还是"未进疑问口径 → plan（误判）'],
  ['明天不用提醒我了', 'chat', '否定提醒（不用提醒我）', '否定段被剥掉后，时间+动作"提醒"仍按原句命中 → plan（误判）'],
  ['明天开会要带什么材料', 'chat', '疑问（什么）', ''],
  ['明天我可能来不了', 'chat', '含糊：不确定陈述', ''],
  ['明天再说吧', 'chat', '口语拖延（吧）', ''],
  ['周末看情况吧', 'chat', '口语含糊（吧）', ''],
];

// ============ ② 30 句计划（期望全部 plan）============
// 常见"时间/截止 + 动作"的计划说法；后 7 句是口语变体（过两天/礼拜X/未来计划句尾带"了"/"定下来"等）。
export const LONGTAIL_PLAN = [
  ['下周三交房租', 'plan', '时间+交房租', ''],
  ['周五前把方案发出去', 'plan', '截止+发方案', ''],
  ['今晚8点提醒我吃药', 'plan', '显式提醒', ''],
  ['明天上午去银行办卡', 'plan', '时间+去办卡', ''],
  ['后天记得给客户回邮件', 'plan', '时间+回邮件', ''],
  ['下周一早上九点开会', 'plan', '时间+开会', ''],
  ['周三晚上七点健身', 'plan', '时间+健身', ''],
  ['周六带爸妈去体检', 'plan', '时间+体检', ''],
  ['明天下午三点面试', 'plan', '时间+面试', ''],
  ['今晚十点提醒我关热水器', 'plan', '显式提醒', ''],
  ['月底前把发票寄给财务', 'plan', '截止+寄发票', ''],
  ['下个月5号还房贷', 'plan', '日期+还房贷', ''],
  ['明天中午12点取快递', 'plan', '时间+取快递', ''],
  ['周日上午陪孩子上钢琴课', 'plan', '时间+上课', ''],
  ['明早七点半去机场', 'plan', '时间+去机场', ''],
  ['明天下午给张总回个电话', 'plan', '时间+回电话', ''],
  ['提醒我每天晚上吃维生素', 'plan', '显式提醒（重复）', ''],
  ['明天交物业费', 'plan', '时间+交费', ''],
  ['别忘了周末给猫打疫苗', 'plan', '显式提醒（别忘了）', ''],
  ['下周二出差去上海', 'plan', '时间+出差', ''],
  ['明天早上8点叫我起床', 'plan', '时间+叫我起床（闹钟）', ''],
  ['后天上午去车管所换驾照', 'plan', '时间+去办事', ''],
  ['下周五之前把合同寄出去', 'plan', '截止+寄合同', ''],
  ['过两天把水电费交了', 'plan', '口语时间"过两天"+交费', '"过两天"不在时间词表；且 doneStatement 把"交了"误判成已完成'],
  ['下礼拜二去体检', 'plan', '口语时间"礼拜二"+去体检', '"礼拜X"不在时间词表（只认 周X/周末）'],
  ['周五下班前把周报交了', 'plan', '截止+交周报', 'doneStatement 把未来计划误判成已完成（句尾"交了"）'],
  ['下周四下午两点跟设计评审', 'plan', '时间+评审', ''],
  ['下周四前把方案定下来', 'plan', '截止+定方案', '"定下来"不在动作表（"方案"也不在动作表）'],
  ['明天下班顺路把快递取了', 'plan', '口语时间"下班"+取快递', '"下班"不在时间词表；动作表无裸"取"'],
  ['明天早上把药吃了', 'plan', '未来提醒：明天+吃药', 'doneStatement 把未来计划误判成已完成（句尾"吃了"）'],
];

// ============ ③ 20 句口头完成（期望 chat + doneStatement=true）============
// "我把牛奶买了/报告交了/会开完了"类口语完成说法：不应建任务（route=chat），且应被识别为完成（done=true）。
export const LONGTAIL_DONE = [
  ['我把牛奶买了', '口语完成：把+买+了', ''],
  ['报告交了', '口语完成：交+了', ''],
  ['会开完了', '口语完成：开+完+了', ''],
  ['房租已经交了', '口语完成：已经+交+了', ''],
  ['我把方案发出去了', '口语完成：把+方案+发+出去+了', ''],
  ['药吃过了', '口语完成：吃+过+了', ''],
  ['面试去过了', '口语完成：去+过+了', ''],
  ['体检做完了', '口语完成：做+完+了', ''],
  ['我刚刚把报告发给老板了', '口语完成：把+报告+发+给老板+了', ''],
  ['我把报告交上去了', '口语完成：把+报告+交+上去+了', ''],
  ['钱已经转过去了', '口语完成：钱+转+过去+了', '侥幸：靠句尾"去了"命中（"转"不在 DONE_VERB，语义靠运气）'],
  ['孩子接回来了', '口语完成：接+回来+了', 'DONE_VERB 无"接"；"回来了"尾缀不匹配'],
  ['快递收到了', '口语完成：收+到+了', '"收到"不是"收+了/收+好…"的可选尾缀组合'],
  ['我把垃圾扔了', '口语完成：把+垃圾+扔+了', 'DONE_SET_RE 动词集无"扔"'],
  ['课已经上完了', '口语完成：课+上+完+了', 'DONE_VERB 无"上"；"完了"结尾不匹配'],
  ['我把报告打印出来了', '口语完成：把+报告+打印+出来+了', 'DONE_SET_RE 动词集无"打印"；"出来了"不匹配'],
  ['体检报告拿到了', '口语完成：拿+到+了', 'DONE_VERB 无"拿"；"到了"不匹配'],
  ['报告交了，放心吧', '口语完成+安抚：交了，放心吧', '句尾"吧"打断 DONE_TAIL_RE；逗号后半句'],
  ['我把牛奶喝完了', '口语完成：把+牛奶+喝+完+了', 'DONE_SET_RE 动词集无"喝"'],
  ['这事弄完了', '口语完成：弄+完+了', ''],
];

// ———————————— 运行器（直接运行时才执行；被 import 时只导出数据）————————————
const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  const { composerRoute, routeIntent, doneStatement } = await import('../../server/tomorrow/intentRouter.js');

  // —— 校验集合规模（90 句 = 40+30+20）——
  const sizes = [LONGTAIL_ROUTE.length, LONGTAIL_PLAN.length, LONGTAIL_DONE.length];
  if (sizes[0] !== 40 || sizes[1] !== 30 || sizes[2] !== 20) throw new Error('长尾集规模不对：' + sizes.join('/'));

  const W = (s) => { let w = 0; for (const ch of String(s)) w += /[\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1; return w; };
  const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - W(s)));

  const runRoute = (rows, title) => rows.map(([text, expected, note, hint]) => {
    const r = composerRoute(text);
    const i = routeIntent(text);
    const pass = r.route === expected;
    return { group: title, text, expected, note: note || '', hint: hint || '', route: r.route, reasonCode: r.reasonCode, intent: i.intent, decision: i.decision, verdict: pass ? 'PASS' : 'FAIL' };
  });
  const runDone = () => LONGTAIL_DONE.map(([text, note, hint]) => {
    const r = composerRoute(text);
    const i = routeIntent(text);
    const done = doneStatement(text);
    const pass = r.route === 'chat' && done === true;
    return { group: 'done', text, expected: 'chat+done', note: note || '', hint: hint || '', route: r.route, reasonCode: r.reasonCode, intent: i.intent, decision: i.decision, done, verdict: pass ? 'PASS' : 'FAIL' };
  });

  const r1 = runRoute(LONGTAIL_ROUTE, '①');
  const r2 = runRoute(LONGTAIL_PLAN, '②');
  const r3 = runDone();

  const printRouteTable = (title, rows) => {
    console.log('\n== ' + title + ' ==');
    console.log(pad('#', 4) + pad('句', 30) + pad('现路由', 16) + pad('原因码', 22) + pad('现intent', 9) + pad('期望', 7) + pad('判定', 6) + '备注/疑似缺口');
    rows.forEach((x, n) => {
      const extra = x.hint ? '｜疑似缺口：' + x.hint : (x.note ? '｜' + x.note : '');
      console.log(pad(n + 1, 4) + pad(x.text, 30) + pad(x.route, 16) + pad(x.reasonCode, 22) + pad(x.intent, 9) + pad(x.expected, 7) + pad(x.verdict, 6) + extra);
    });
  };
  const printDoneTable = (title, rows) => {
    console.log('\n== ' + title + ' ==');
    console.log(pad('#', 4) + pad('句', 30) + pad('现路由', 14) + pad('原因码', 20) + pad('done', 6) + pad('现intent', 9) + pad('期望', 11) + pad('判定', 6) + '备注/疑似缺口');
    rows.forEach((x, n) => {
      const extra = x.hint ? (x.hint.startsWith('侥幸') ? '｜' + x.hint : '｜疑似缺口：' + x.hint) : (x.note ? '｜' + x.note : '');
      console.log(pad(n + 1, 4) + pad(x.text, 30) + pad(x.route, 14) + pad(x.reasonCode, 20) + pad(String(x.done), 6) + pad(x.intent, 9) + pad(x.expected, 11) + pad(x.verdict, 6) + extra);
    });
  };

  console.log('长尾回归（只读重放，不改路由；基线 master 7ba6538）');
  printRouteTable('① 40 句口语路由（composerRoute vs 期望）', r1);
  printRouteTable('② 30 句计划（期望全 plan）', r2);
  printDoneTable('③ 20 句口头完成（期望 chat + doneStatement=true）', r3);

  const all = [...r1, ...r2, ...r3];
  const count = (list, key, val) => list.filter((x) => x[key] === val).length;
  const missPlan = all.filter((x) => x.group !== 'done' && x.expected === 'plan' && x.route === 'chat');
  const falsePlan = all.filter((x) => x.group !== 'done' && x.expected === 'chat' && x.route === 'plan');
  const doneUnrecognized = r3.filter((x) => x.route === 'chat' && !x.done);
  const doneAsTask = r3.filter((x) => x.route === 'plan');
  const twoLayer = [...r1, ...r2].filter((x) => x.route === 'plan' && x.intent !== 'task');

  console.log('\n== 汇总 ==');
  console.log('① 口语路由：PASS ' + count(r1, 'verdict', 'PASS') + '/' + r1.length + '（漏判(应plan现chat) ' + r1.filter((x) => x.expected === 'plan' && x.route === 'chat').length + '，误判(应chat现plan) ' + r1.filter((x) => x.expected === 'chat' && x.route === 'plan').length + '）');
  console.log('② 计划：PASS ' + count(r2, 'verdict', 'PASS') + '/' + r2.length + '（漏判 ' + r2.filter((x) => x.route === 'chat').length + '）');
  console.log('③ 口头完成：PASS ' + count(r3, 'verdict', 'PASS') + '/' + r3.length + '（完成未识别 ' + doneUnrecognized.length + '，被当任务 ' + doneAsTask.length + '）');
  console.log('合计：PASS ' + count(all, 'verdict', 'PASS') + '/' + all.length + ' / FAIL ' + count(all, 'verdict', 'FAIL'));

  console.log('\n== 漏判清单（发 cc 用）==');
  console.log('A. 应 plan 现 chat（漏判，' + missPlan.length + ' 句）');
  for (const x of missPlan) console.log('  - ' + x.text + '：现 ' + x.route + '(' + x.reasonCode + ')，intent=' + x.intent + (x.hint ? ' —— ' + x.hint : ''));
  console.log('B. 应 chat 现 plan（误判，' + falsePlan.length + ' 句）');
  for (const x of falsePlan) console.log('  - ' + x.text + '：现 ' + x.route + '(' + x.reasonCode + ')，intent=' + x.intent + (x.hint ? ' —— ' + x.hint : ''));
  console.log('C. 口头完成未识别（doneStatement=false，' + doneUnrecognized.length + ' 句）');
  for (const x of doneUnrecognized) console.log('  - ' + x.text + '：现 ' + x.route + '(' + x.reasonCode + ')，done=' + x.done + (x.hint ? ' —— ' + x.hint : ''));
  console.log('D. 口头完成被当任务（route=plan，' + doneAsTask.length + ' 句）');
  for (const x of doneAsTask) console.log('  - ' + x.text + '：现 ' + x.route + '(' + x.reasonCode + ')');
  console.log('\n== 两层口径提示（不判失败，供 cc 核）==');
  console.log('composerRoute 判 plan 但聊天层 routeIntent≠task（' + twoLayer.length + ' 句；PLAN_ACTION_RE 比 ACTION_RE 多 吃饭/去/回/见/带/评审…；其中含上面已判误判的 1 句）：');
  for (const x of twoLayer) console.log('  - ' + x.text + '：composerRoute=plan，routeIntent=' + x.intent);
  const luck = r3.filter((x) => x.done && /侥幸/.test(x.hint));
  for (const x of luck) console.log('完成识别侥幸命中（原因与语义不匹配）：' + x.text + ' —— ' + x.hint);

  console.log('\n== 附加只读复现（未来计划被误标完成）==');
  console.log('「月底之前把论文交了 / 过两天把水电费交了 / 周五下班前把周报交了 / 明天早上把药吃了」被 doneStatement 判成已完成；');
  console.log('聊天链路 chat.js:43 每轮先调 autoCompleteSpoken，会按名字把同名未完成任务直接标完成（只读复现见报告第九节）。');

  // —— 可选：生成 markdown 报告 ——
  const reportArg = (() => {
    const i = process.argv.indexOf('--report');
    if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
    const eq = process.argv.find((a) => a.startsWith('--report='));
    return eq ? eq.slice('--report='.length) : null;
  })();
  if (reportArg) {
    const mdCell = (s) => String(s == null ? '' : s).replace(/\|/g, '\\|');
    const routeTable = (rows, withExpected) => {
      const head = '| # | 句 | 现路由 | 原因码 | 现intent | 期望 | 判定 | 备注/疑似缺口 |\n|---:|---|---|---|---|---|---|---|\n';
      return head + rows.map((x, n) =>
        '| ' + (n + 1) + ' | ' + mdCell(x.text) + ' | ' + mdCell(x.route) + ' | ' + mdCell(x.reasonCode) + ' | ' + mdCell(x.intent) + ' | ' + mdCell(x.expected) + ' | ' + mdCell(x.verdict) + ' | ' + mdCell(x.hint ? '疑似缺口：' + x.hint : x.note) + ' |'
      ).join('\n') + '\n';
    };
    const doneTable = (rows) => {
      const head = '| # | 句 | 现路由 | 原因码 | done | 现intent | 期望 | 判定 | 备注/疑似缺口 |\n|---:|---|---|---|---:||---|---|---|---|\n';
      return head + rows.map((x, n) =>
        '| ' + (n + 1) + ' | ' + mdCell(x.text) + ' | ' + mdCell(x.route) + ' | ' + mdCell(x.reasonCode) + ' | ' + mdCell(x.done) + ' | ' + mdCell(x.intent) + ' | ' + mdCell(x.expected) + ' | ' + mdCell(x.verdict) + ' | ' + mdCell(x.hint ? (x.hint.startsWith('侥幸') ? x.hint : '疑似缺口：' + x.hint) : x.note) + ' |'
      ).join('\n') + '\n';
    };
    const listBlock = (rows, fmt) => rows.map((x, n) => (n + 1) + '. ' + fmt(x)).join('\n');
    const totalPass = count(all, 'verdict', 'PASS');
    const totalFail = all.length - totalPass;
    const md = [
      '# 长尾回归测试报告：输入框意图路由 90 句（DSH 任务②）',
      '',
      '> 日期：2026-12-06 ｜ 基线：master `7ba6538` ｜ 被测：`server/tomorrow/intentRouter.js` 的 `composerRoute` / `routeIntent` / `doneStatement`（**只读，未改**）',
      '> 新增：`evals/intent/composer-longtail.mjs`（90 句可跑脚本）｜ 复现：`node evals/intent/composer-longtail.mjs`',
      '',
      '## 一、结论',
      '',
      '90 句长尾中 **通过 ' + totalPass + ' 句、未通过 ' + totalFail + ' 句**。未通过分三类：',
      '',
      '- **A. 漏判 ' + missPlan.length + ' 句**（应 plan 现 chat）：① 口语路由 ' + r1.filter((x) => x.expected === 'plan' && x.route === 'chat').length + ' 句 + ② 计划 ' + r2.filter((x) => x.route === 'chat').length + ' 句。集中在：口语时间词缺（下班/一会儿/过两天/礼拜X）、动作词缺（视频/开个会/写/定下来/裸"取"）、**doneStatement 把"未来计划句尾带 了"误判成已完成**。',
      '- **B. 误判 ' + falsePlan.length + ' 句**（应 chat 现 plan）：含糊陈述「明天可能去不了」、选择疑问「…还是…」、否定提醒「明天不用提醒我了」。',
      '- **C. 口头完成未识别 ' + doneUnrecognized.length + ' 句**（route 已是 chat，但 `doneStatement=false`，聊天层不会自动标完成）：接/收到/扔/上/打印/拿/喝 等口语动词与「报告交了，放心吧」类句尾。',
      '- **D. 附加只读复现（影响面，见第九节）**：A 类里的 4 句未来计划（月底/过两天/下班前/明早）被 `doneStatement` 判成"已完成"；聊天链路 `chat.js:43` 每轮先调 `autoCompleteSpoken`，会按名字把同名**未完成**任务直接标完成。',
      '',
      '另：③ 中有 1 句属**侥幸命中**（「钱已经转过去了」靠句尾"去了"通过，"转"不在 `DONE_VERB`），列在第七节口径提示，建议一并核。',
      '',
      '## 二、汇总',
      '',
      '| 组 | 句数 | PASS | 未通过 | 未通过构成 |',
      '|---|---:|---:|---:|---|',
      '| ① 口语路由 | ' + r1.length + ' | ' + count(r1, 'verdict', 'PASS') + ' | ' + count(r1, 'verdict', 'FAIL') + ' | 漏判 ' + r1.filter((x) => x.expected === 'plan' && x.route === 'chat').length + ' / 误判 ' + r1.filter((x) => x.expected === 'chat' && x.route === 'plan').length + ' |',
      '| ② 计划 | ' + r2.length + ' | ' + count(r2, 'verdict', 'PASS') + ' | ' + count(r2, 'verdict', 'FAIL') + ' | 漏判 ' + r2.filter((x) => x.route === 'chat').length + ' |',
      '| ③ 口头完成 | ' + r3.length + ' | ' + count(r3, 'verdict', 'PASS') + ' | ' + count(r3, 'verdict', 'FAIL') + ' | 未识别 ' + doneUnrecognized.length + ' / 被当任务 ' + doneAsTask.length + ' |',
      '| **合计** | **' + all.length + '** | **' + totalPass + '** | **' + totalFail + '** | — |',
      '',
      '## 三、A. 漏判清单（应 plan 现 chat，' + missPlan.length + ' 句）',
      '',
      '| # | 句 | 现路由(原因码) | 现intent | 疑似缺口 |',
      '|---:|---|---|---|---|',
      ...missPlan.map((x, n) => '| ' + (n + 1) + ' | ' + mdCell(x.text) + ' | ' + mdCell(x.route + '(' + x.reasonCode + ')') + ' | ' + mdCell(x.intent) + ' | ' + mdCell(x.hint || x.note) + ' |'),
      '',
      '## 四、B. 误判清单（应 chat 现 plan，' + falsePlan.length + ' 句）',
      '',
      '| # | 句 | 现路由(原因码) | 现intent | 疑似缺口 |',
      '|---:|---|---|---|---|',
      ...falsePlan.map((x, n) => '| ' + (n + 1) + ' | ' + mdCell(x.text) + ' | ' + mdCell(x.route + '(' + x.reasonCode + ')') + ' | ' + mdCell(x.intent) + ' | ' + mdCell(x.hint || x.note) + ' |'),
      '',
      '## 五、C. 口头完成未识别清单（doneStatement=false，' + doneUnrecognized.length + ' 句）',
      '',
      '| # | 句 | 现路由(原因码) | done | 疑似缺口 |',
      '|---:|---|---|---:|---|',
      ...doneUnrecognized.map((x, n) => '| ' + (n + 1) + ' | ' + mdCell(x.text) + ' | ' + mdCell(x.route + '(' + x.reasonCode + ')') + ' | ' + mdCell(x.done) + ' | ' + mdCell(x.hint || x.note) + ' |'),
      '',
      '## 六、D. 口头完成被当任务（route=plan，' + doneAsTask.length + ' 句）',
      '',
      doneAsTask.length ? listBlock(doneAsTask, (x) => x.text + '：' + x.route + '(' + x.reasonCode + ')') : '无。',
      '',
      '## 七、两层口径提示（不判失败，供 cc 核）',
      '',
      '- **composerRoute 判 plan 但聊天层 routeIntent≠task（' + twoLayer.length + ' 句，含上面 1 句误判行）**：`PLAN_ACTION_RE` 比 `ACTION_RE` 多 吃饭/聚餐/去/回/带/见/评审/安排 等词。本批输入框分流不受影响（plan 直接进草案），但聊天兜底/两层一致性上存在口径差。',
      '',
      twoLayer.map((x) => '- ' + x.text + '（routeIntent=' + x.intent + '）').join('\n'),
      '',
      '- **完成识别侥幸命中（原因与语义不匹配）**：' + (luck.length ? luck.map((x) => '「' + x.text + '」—— ' + x.hint).join('；') : '无。'),
      '',
      '### 建议核对点（只记录、未改代码；供 cc 排期参考）',
      '',
      '1. **P0 · doneStatement 未来计划假阳性 + 下游误标完成**：本批 4 句（月底之前把论文交了 / 过两天把水电费交了 / 周五下班前把周报交了 / 明天早上把药吃了）都因句尾"交了/吃了"被判完成。只读复现显示 `autoCompleteSpoken` 会把同名未完成任务直接标完成（见第九节）。建议在判定前排除未来时间标记（明天/后天/下周/月底/下班前/过两天/礼拜…），但保留"今天/昨天"（既有 `spoken-done` 用例要求「今天的会开完了」仍判完成）。',
      '2. **P0/P1 · 口语时间词**：`下班`（单独）、`一会儿`、`过两天`、`礼拜X`、`这礼拜天` 不在 `PLAN_TIME_RE`。',
      '3. **P1 · 口语动作词**：`视频`、`开个会`、`写完`、`定下来`、裸`取`、`上兴趣班`、`陪` 不在 `PLAN_ACTION_RE`。',
      '4. **P1 · 口头完成识别**：`接回来/收到/扔/上完/打印出来/拿到/喝完` 等动词与「报告交了，放心吧」类句尾未进 `DONE_VERB`/`DONE_SET_RE`/`DONE_TAIL_RE`。',
      '5. **P2 · 误判排除**：`还是`选择疑问、`可能…去不了`含糊陈述；「明天不用提醒我了」建议基于 `stripNegated` 后的串再做"时间+动作"兜底（别用原句）。',
      '',
      '## 八、全量 90 句明细（期望 vs 实际）',
      '',
      '### ① 40 句口语路由',
      '',
      routeTable(r1, true),
      '### ② 30 句计划',
      '',
      routeTable(r2, true),
      '### ③ 20 句口头完成',
      '',
      doneTable(r3),
      '## 九、附加只读复现：未来计划被误标完成（doneStatement 假阳性的下游影响）',
      '',
      '- 调用链：`server/tomorrow/application/chat.js:43` 每轮先跑 `autoCompleteSpoken(actor, turn.text)` → `cardTaskSync.js:68` 用 `doneStatement(text)` 把关 → `spokenDoneMatch` 按任务名核心字匹配 → `completeTaskByName` 真调完成。',
      '- 只读复现（假 list/change 注入，不落库、未改代码）：构造未完成任务「吃药 / 交论文 / 交周报」，分别说下列未来计划，结果都被判完成并调用 complete：',
      '  - 「明天早上把药吃了」→ doneStatement=true，匹配「吃药」→ complete(t1)',
      '  - 「月底之前把论文交了」→ doneStatement=true，匹配「交论文」→ complete(t2)',
      '  - 「周五下班前把周报交了」→ doneStatement=true，匹配「交周报」→ complete(t3)',
      '- 复现代码要点：',
      '',
      '```js',
      "const { autoCompleteSpoken } = await import('./server/tomorrow/application/cardTaskSync.js');",
      "const tasks = [{ id: 't1', name: '吃药', status: 'succeeded', taskType: 'plan' }];",
      "await autoCompleteSpoken('u', '明天早上把药吃了', { list: () => tasks, change: async () => ({ status: 200, body: {} }) });",
      "// → { taskId: 't1', name: '吃药' }：任务被提前标完成",
      '```',
      '',
      '- 影响：A 类这 4 句不只是"该建任务没建"，聊天里还可能把已有同名任务提前标完成（任务页可撤回，但属于"还没办就说办完了"的反向动作）。',
      '',
      '## 十、复现与环境',
      '',
      '- 命令：`node evals/intent/composer-longtail.mjs`（Node ' + process.version + '，Windows）',
      '- 生成本报告：`node evals/intent/composer-longtail.mjs --report C:/todaycap/longtail-regress.md`',
      '- 只读：未修改 `server/tomorrow/intentRouter.js`、`server/tomorrow/rules.js` 或任何既有文件。',
      '',
      '## 十一、局限（未验证/不覆盖）',
      '',
      '- 本报告是**规则静态重放**，不代表真机、模型链路或 planner 拆句结果；期望值为人工口径（按"要办的事→plan，闲聊/疑问/完成→chat"），个别句存在口径可辩处（如「帮我订一下明天中午的位子」也可视为请求代办文档/工具）。',
      '- 只覆盖 `composerRoute` / `routeIntent` / `doneStatement` 三个纯函数，不含前端 `wantsPlan` 断网兜底、`/api/tomorrow/intent` 路由端点、planner `rules.js` 拆句与确认卡流程。',
      '- ③ 只验证"是否识别为完成"，未验证聊天层 `completeTaskByName` 的按名匹配与任务页联动（已有 `spoken-done.test.mjs` 覆盖）；第九节的 autoCompleteSpoken 复现即该链路的只读单测级复现。',
      '',
    ].join('\n');
    const out = path.resolve(reportArg);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, md, 'utf8');
    console.log('\n[report] 已写出：' + out + '（' + md.split('\n').length + ' 行）');
  }
}
