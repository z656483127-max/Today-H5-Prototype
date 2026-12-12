
import { routeIntent } from './server/tomorrow/intentRouter.js';
const cases = [
  '帮我把"准备下周产品评审"拆成待办步骤',
  '一分钟后提醒我睡觉',
  '给我做一个关于明天评审的可视化网页',
  '帮我回消息',
  '生成可视化页',
  '帮我记一件事',
  '帮我拆步骤',
  '拆成待办步骤'
];
for (const c of cases) {
  const r = routeIntent(c);
  console.log(JSON.stringify({ text: c, intent: r.intent, decision: r.decision, reasonCode: r.reasonCode, target: r.target, formatHint: r.formatHint }));
}
