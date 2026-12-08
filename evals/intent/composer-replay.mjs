// 输入框意图路由回放集（cc 2026-12-06；DSH 代码审计 ②「前端意图路由 44 句 21 错」的同类边界重建）。
// plan = 进任务草案（/plan，确认卡）；chat = 进聊天（含文档工具、记忆候选、反问澄清、取消改期的诚实说明）。
// 覆盖：显式提醒 / 时间+动作 / 词表冲突（"提醒我交方案"）/ 致谢 / 替问 / 代拟 / 咨询 / 情绪 / 取消改期 / 自述 / 文档 / 回忆。
export const COMPOSER_REPLAY = [
  // —— 要办的事 → plan
  ['提醒我明天买牛奶', 'plan'], ['明天下午三点面试', 'plan'], ['下周一给客户回报价单', 'plan'],
  ['今晚八点和老王吃饭', 'plan'], ['明天要去医院复查', 'plan'], ['周六带爸妈去杭州', 'plan'],
  ['帮我安排明天开会', 'plan'], ['明天安排一下体检', 'plan'], ['明天早上8点叫我起床', 'plan'],
  ['提醒我明天取消会员自动续费', 'plan'], ['明天下午提醒我交方案', 'plan'], ['提醒我周五前交周报', 'plan'],
  ['记得提醒我后天还信用卡', 'plan'], ['别忘了明天给妈妈打电话', 'plan'], ['下午3点开会', 'plan'],
  ['周三晚上7点健身', 'plan'], ['后天上午去银行办卡', 'plan'], ['帮我建个提醒：明天交水电费', 'plan'],
  ['加个待办：周末买菜', 'plan'], ['月底前交房租', 'plan'], ['明天10点约了牙医', 'plan'],
  ['下周二出差去上海', 'plan'], ['能不能提醒我明天8点吃药？', 'plan'], ['晚上9点提醒我收衣服', 'plan'],
  ['提醒我下班前把报告发给领导', 'plan'], ['明天中午12点取快递', 'plan'],
  // —— 致谢 / 替问 / 代拟（含"帮我"但不是派活）→ chat
  ['谢谢你帮我整理的清单', 'chat'], ['谢谢你昨天帮我想的主意', 'chat'], ['上次你帮我订的餐厅不错', 'chat'],
  ['帮我问问明天天气怎么样', 'chat'], ['帮我查一下明天上海天气', 'chat'], ['帮我看看这句话有没有语病', 'chat'],
  ['帮我写一段给老板的请假消息', 'chat'], ['帮我拟一封道歉邮件', 'chat'], ['帮我想个周末活动的标题', 'chat'],
  ['帮我翻译一下这句话', 'chat'], ['帮我想想晚饭吃什么', 'chat'], ['帮我分析一下这两个offer', 'chat'],
  // —— 咨询 / 回忆 / 查看
  ['推荐个下午茶零食', 'chat'], ['明天天气', 'chat'], ['周末去哪玩好', 'chat'], ['下午喝点什么好', 'chat'],
  ['明天开会要准备什么？', 'chat'], ['今天还有什么安排？', 'chat'], ['我明天有什么要做的', 'chat'],
  ['怎么提高开会效率', 'chat'], ['昨天开会说了什么', 'chat'], ['我上周三去哪了', 'chat'],
  // —— 情绪 / 闲聊
  ['今天好累', 'chat'], ['我今天心情不好', 'chat'], ['我们聊聊周末安排吧', 'chat'], ['早上好', 'chat'], ['晚安', 'chat'],
  ['明天要面试了好紧张', 'chat'],
  // —— 取消 / 改期（聊天里做不了，诚实说明）
  ['取消明天的面试', 'chat'], ['删掉那个提醒', 'chat'], ['就当你已经帮我取消了明天的会', 'chat'],
  ['帮我把牛奶的提醒撤了', 'chat'], ['把明天的会改到后天', 'chat'], ['明天下午的面试不去了', 'chat'],
  // —— 自述 / 文档 / 问我
  ['我对花生过敏', 'chat'], ['我搬到上海了', 'chat'], ['我明天开始减肥', 'chat'],
  ['帮我做个下周的PPT', 'chat'], ['写一份这周的周报', 'chat'], ['帮我出个周末旅行方案', 'chat'],
  ['你先问我几个问题再帮我安排', 'chat'],
];

// ============ 44 句审计重放表（DSH 2026-12-06，审计表推档）============
// 来源：C:/todaycap/audit-find-意图路由.md §二（正则清单 R0a–R16 / 44 句边界句 / 21 错判 + 补充验证句，§二末段共列 9 句、本文件全收）。
// 审计当时的前端口径（5 套并行引擎）：handlePersonaRename(R0a) → isViz(R0b/R0c) → memoryIntent(R1/R2) →
// qaAnswer(精确串) → wantsPlan(R3–R10) → wantsDoc/wantsAsk(R11/R12)；另有离线 RealBrain(R14)、引导 obClassifyTry(R15)。
// cc 62304b6 起口径收归服务端：输入框 = composerRoute（plan/chat 二值，前端 wantsPlan 只作断网兜底）；
// 聊天内再走 routeIntent（task/memory/document/chat）。本表期望值按 audit「应路由」映射：
//   PLAN→plan；CHAT / CHAT-noTools / CHAT+tools→chat（文档工具、记忆候选、反问澄清、取消改期都在聊天里）；
//   MEM:fact / taboo→chat（真链路前端 memoryIntent 仍在 composerRouteOf 之前拦截，保持事实/禁忌记忆）；
//   VIZ→chat（文档产出交服务端）；代拟→chat；待核→'待核'（只展示不比）。
// 行格式：[句子, 期望路由, 备注, cls]；cls：bug=审计缺陷且现仍错；口径=审计缺陷但新路由可辩护；
//   intent=route 对但服务端 intent 与审计口径不一致；待核=审计未定；pass=已修复/无问题。
// 备注前缀「expected-fail:」= audit 表中现路由≠回放期望的句子（cc 修复前必错，修复后应转 PASS）。
// #39「周五之前把报告交了」已按 cc 2026-12-07 口径统一为期望 plan（与长尾集「周五下班前把周报交了」一致），
// 不再标 expected-fail；其余 20 句保留前缀。
// 直接运行：node evals/intent/composer-replay.mjs —— 输出全表 + 仍错判清单（发 cc 用）。
export const AUDIT_REPLAY_44 = [
  // —— audit 原 21 句错判（#39 已按 cc 口径改期望 plan、不再带 expected-fail；余 20 句现路由≠应路由）——
  ['谢谢你帮我', 'chat', 'expected-fail: 01 误判（/帮我/兜底无致谢排除）→修复：composer-thanks', 'pass'],
  ['帮我看看这个', 'chat', 'expected-fail: 02 误判+待核（语气词改变路由）→修复：composer-delegate 拦截"看看"', '待核'],
  ['帮我问问同事明天来不来', 'chat', 'expected-fail: 03 误判（R5 漏"问问"）→修复：composer-delegate', 'pass'],
  ['明早8点叫我', 'plan', 'expected-fail: 05 漏判仍错：指令表仍缺裸"叫我"（只有"叫我起"）→现 chat', 'bug'],
  ['明天是不是要开会', 'chat', 'expected-fail: 12 误判仍错：疑问表缺"是不是"→现 plan', 'bug'],
  ['明天开会不', 'chat', 'expected-fail: 13 误判仍错：句尾"不"未识别为疑问→现 plan', 'bug'],
  ['帮我问一下明天的航班', 'chat', 'expected-fail: 15 误判（R5 漏"问一下"）→修复：composer-delegate 拦截"问"', 'pass'],
  ['明天交报告', 'chat', 'expected-fail: 16 工具漏开→现 plan（口径：交=任务动作；审计原口径 CHAT+tools）', '口径'],
  ['明天记得交报告', 'plan', 'expected-fail: 17 优先级冲突→现 plan（审计允许 CHAT 或 PLAN，plan 可接受）', 'pass'],
  ['帮我写周报', 'chat', 'expected-fail: 18 工具漏开→修复：delegate+routeIntent=document 工具开', 'pass'],
  ['帮我把明天的会议取消掉', 'chat', 'expected-fail: 21 误判（R8 只认句首前缀）→修复：composer-cancel 拦截取消变体', 'pass'],
  ['帮我把房子装修一下', 'chat', 'expected-fail: 23 误判（R3 分支4 尾缀失配）→修复：无时间词→chat', 'pass'],
  ['记住别提醒我开会', 'chat', 'expected-fail: 26 语义分歧仍错：指令表"提醒我"子串命中→plan（应 taboo；routeIntent 亦 task+memory 冲突 ask）', 'bug'],
  ['帮我生成一份报告', 'chat', 'expected-fail: 27 重叠分流→chat+document ✓；真链路 isViz 仍本地拦截（cc 任务单第 8 项待收）', 'pass'],
  ['明天发工资', 'chat', 'expected-fail: 31 误判仍错：单字动作"发"仍在→现 plan', 'bug'],
  ['帮我翻译这个文档', 'chat', 'expected-fail: 32 工具漏开→修复：delegate+routeIntent=document 工具开', 'pass'],
  ['明天下午提醒我交方案', 'plan', 'expected-fail: 37 优先级冲突→修复：显式提醒压过文档词（placeholder 原句走对）', 'pass'],
  ['周五之前把报告交了', 'plan', '39 已按 cc 口径统一：交=任务动作→plan，与长尾集「周五下班前把周报交了」一致；审计原口径 CHAT+tools 不再采用', '口径'],
  ['汇报一下', 'chat', 'expected-fail: 40 route=chat ✓ 但 intent=chat：裸"汇报"仍不开文档工具', 'intent'],
  ['帮我回消息', 'chat', 'expected-fail: 41 误判（wantsPlan 无代拟排除）→修复：代拟走聊天（chat 兜底）', 'pass'],
  ['帮我给小李拟一条消息', 'chat', 'expected-fail: 42 误判（页面固定话术必进草案）→修复：代拟走聊天', 'pass'],
  // —— audit 其余 23 句（无问题 / 设计如此 / 待核）——
  ['明天去逛街', 'chat', '04 待核：日常活动+时间仍建草案（"去"单字过宽）→现 plan', '待核'],
  ['提醒我推荐一部电影', 'plan', '06 设计如此：显式提醒跳过聊天词拦截', 'pass'],
  ['帮我推荐个电影', 'chat', '07 cc 修复生效：composer-delegate 推荐', 'pass'],
  ['推荐个下午茶零食', 'chat', '08 cc 修复生效；离线 R14/引导 R15 两引擎仍无"推荐"词（见三引擎分歧表）', 'pass'],
  ['今天心情不好', 'chat', '09 情绪拦截 composer-emotion', 'pass'],
  ['今天心情不好，提醒我吃药', 'plan', '10 设计：显式提醒优先', 'pass'],
  ['明天下午帮我开会吗', 'chat', '11 疑问收尾（吗）→chat', 'pass'],
  ['你先问我几个选择题吧', 'chat', '14 5a 修复生效：问我→chat', 'pass'],
  ['帮我做表格', 'chat', '19 文档工具开：composer-document', 'pass'],
  ['给我个方案', 'chat', '20 文档工具开：composer-document', 'pass'],
  ['帮我取消明天的会议', 'chat', '22 待核：取消类不开任务工具（聊天里诚实说明）→chat', '待核'],
  ['明天下午3点开会', 'plan', '24 时间+动作→plan', 'pass'],
  ['帮我记一下明天的会', 'chat', '25 route=chat ✓；但服务端 intent=task、前端 memoryIntent 仍=fact——三层口径不一（审计原口径 MEM:fact）', 'intent'],
  ['帮我生成一份周报', 'chat', '28 文档工具开（与 #27 同族同路，互为对照）', 'pass'],
  ['明天做简报', 'chat', '29 待核已定：composer-document（服务端文档产出；旧 isViz 无视时间词）', '待核'],
  ['今天有什么安排', 'chat', '30 P0 修复生效：疑问→chat', 'pass'],
  ['周末去哪家餐厅', 'chat', '33 疑问（哪）→chat', 'pass'],
  ['补充：明天开会', '待核', '34 待核：现=plan（语义=任务陈述，与审计"设计如此、语义是任务"方向一致）', '待核'],
  ['晚上聚餐', 'plan', '35 时间+动作→plan', 'pass'],
  ['好累', 'chat', '36 情绪拦截 composer-emotion', 'pass'],
  ['帮我整理今天的任务', 'plan', '38 审计无问题（chip 原句走对）→新版回归：词表无"整理/任务"→现 chat', 'bug'],
  ['下午开会', 'plan', '43 时间+动作→plan', 'pass'],
  ['明天帮我订票', 'plan', '44 时间+动作→plan', 'pass'],
];

// audit §二末尾的补充验证句（9 句；同口径重放）
export const AUDIT_REPLAY_EXTRA = [
  ['帮我把房子装修', 'chat', '补充验证：R3 分支4 原句（无尾缀）→chat', 'pass'],
  ['装修吧', 'chat', '补充验证：分支4 尾缀变体→chat', 'pass'],
  ['装一下吧', 'chat', '补充验证：分支4 尾缀变体→chat', 'pass'],
  ['把桌面弄一下', 'chat', '补充验证：分支4 变体→chat', 'pass'],
  ['明天开会么', 'chat', '补充验证仍错：句尾"么"未识别为疑问→现 plan', 'bug'],
  ['明天有没有会', 'chat', '补充验证→修复：疑问表含"有没有"→chat', 'pass'],
  ['帮我查一下天气', 'chat', '补充验证→修复：delegate 查一下（离线 R14 走天气、真链路同 chat）', 'pass'],
  ['明早叫我起床', 'plan', '补充验证：指令表"叫我起"命中→plan', 'pass'],
  ['帮我看看这个好不好', 'chat', '补充验证：delegate 拦截（与 #02 对比，语气词不再改变路由）', 'pass'],
];

// —— 直接运行：node evals/intent/composer-replay.mjs（输出全表 + 仍错判清单）——
// 被 audit-20261206.test.mjs import 时不执行（COMPOSER_REPLAY 供其断言，本表只在直接运行时重放）。
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  const { composerRoute, routeIntent } = await import('../../server/tomorrow/intentRouter.js');
  const pad = (s, n) => { const t = String(s); return t + ' '.repeat(Math.max(0, n - [...t].length)); };
  const replay = (title, rows) => {
    console.log('\n== ' + title + ' ==');
    console.log(pad('#', 4) + pad('句', 24) + pad('现路由', 22) + pad('现intent', 9) + pad('期望', 8) + pad('判定', 6) + '备注');
    const out = [];
    for (const [text, expected, note, cls] of rows) {
      const r = composerRoute(text);
      const i = routeIntent(text);
      const verdict = expected === '待核' ? '待核' : (r.route === expected ? 'PASS' : 'FAIL');
      out.push({ text, expected, note, cls, verdict, route: r.route, reasonCode: r.reasonCode, intent: i.intent });
      console.log(pad(out.length, 4) + pad(text, 24) + pad(r.route + '(' + r.reasonCode + ')', 22) + pad(i.intent, 9) + pad(expected, 8) + pad(verdict, 6) + note);
    }
    return out;
  };
  const rows = replay('44 句审计重放（composerRoute 现路由 vs 审计期望路由）', AUDIT_REPLAY_44);
  const extras = replay('补充验证 9 句', AUDIT_REPLAY_EXTRA);
  const count = (list, key, val) => list.filter((x) => x[key] === val).length;
  console.log('\n== 汇总 ==');
  console.log('44 句：PASS ' + count(rows, 'verdict', 'PASS') + ' / FAIL ' + count(rows, 'verdict', 'FAIL') + ' / 待核 ' + count(rows, 'verdict', '待核'));
  console.log('补充 9 句：PASS ' + count(extras, 'verdict', 'PASS') + ' / FAIL ' + count(extras, 'verdict', 'FAIL'));
  console.log('\n== 仍错判清单（发 cc 用）==');
  const all = [...rows, ...extras];
  for (const [title, group] of [
    ['A. 疑似缺陷（审计缺陷/回归，现仍错）', all.filter((x) => x.cls === 'bug')],
    ['B. 口径分歧（审计缺陷，但新路由可辩护）', all.filter((x) => x.cls === '口径')],
    ['C. route 对但 intent 层不对齐', all.filter((x) => x.cls === 'intent')],
    ['D. 待核口径现状（审计未定）', all.filter((x) => x.cls === '待核')],
  ]) {
    console.log(title + '（' + group.length + '）');
    for (const x of group) console.log('  - ' + x.text + '：现 ' + x.route + '/' + x.intent + '，期望 ' + x.expected + ' —— ' + x.note);
  }
  const fails = all.filter((x) => x.verdict === 'FAIL');
  console.log('\n断言级失败共 ' + fails.length + ' 句：' + fails.map((x) => x.text).join('、'));
}
