
import { explicitMemoryText } from './server/tomorrow/application/explicitMemory.js';
import { composerRoute, routeIntent } from './server/tomorrow/intentRouter.js';
const cases = [
  '记住：我的发布会定在 12 月 20 日，地点是杭州西溪',
  '记住我的发布会定在 12 月 20 日',
  '帮我记住，发布会 12 月 20 日在杭州西溪',
  '我的发布会定在 12 月 20 日，地点是杭州西溪，帮我记住',
];
for (const c of cases) {
  const body = explicitMemoryText(c);
  const comp = composerRoute(c);
  const intent = routeIntent(c);
  console.log(JSON.stringify({ text: c, body: body ? body.slice(0,40) : null, composer: comp && comp.route, composerReason: comp && comp.reasonCode, intent: intent && intent.intent, intentReason: intent && intent.reasonCode }));
}
