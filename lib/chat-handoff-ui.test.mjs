// lib/chat-handoff-ui.test.mjs —— 显式 handoff（后端 9b86f62）前端消费面静态验收
// 基线：master 00201de（合并后端3项 + 前端2件）。
// 事件契约（server/tomorrow/chat/reply.js）：
//   handoff      {from,to,routeId,round,...handoff{target,hop,maxHops,stampedAt,via,status:'stamped'}}
//   route.failed {routeId,reasonCode,reason,message,...handoff{status:'refused'}}（message 同轮回执文案经 message.delta 说出口）
// 前端契约（public/tomorrow.html chatTurn 的 sseConsume）：
//   ① handoff → 该轮气泡挂「已交接给「X」继续」提示行；正文照常经 message.delta 流式渲染，不拦截不拼接；
//   ② route.failed → 专门展示「路由交接失败：原因（回执编号 …）」回执行，不改写/追加正文；
//   ③ 同一气泡重复事件只更新不堆行；失败/中断轮次不保留这两行；
//   ④ 内部术语（hop/via/routeId/stampedAt）不进用户可见文案（回执编号除外——它是显式回执坐标）。
// 运行（仓库根）：node --test lib/chat-handoff-ui.test.mjs
// 注：已登记进 p5 清单（package.json p5TestFiles + scripts/p5-manifest.json）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/tomorrow.html', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('  var HANDOFF_TARGET_LABEL'), source.indexOf('  function chatTurn('));

function elStub(tag) {
  return {
    tagName: tag, children: [], className: '', textContent: '', parentNode: null, attributes: {},
    setAttribute(k, v) { this.attributes[k] = v; },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    removeChild(child) { this.children = this.children.filter((x) => x !== child); child.parentNode = null; },
    querySelector(sel) {
      const map = { '[data-handoff-note]': 'data-handoff-note', '[data-route-failed-note]': 'data-route-failed-note' };
      const key = map[sel];
      if (key) {
        for (const child of this.children) {
          if (child.attributes && child.attributes[key] === '1') return child;
        }
      }
      return null;
    },
  };
}

function fixture() {
  const wrap = elStub('div');
  const ctx = {
    scrollDrawer() {},
    document: { createElement: (t) => elStub(t) },
  };
  vm.createContext(ctx);
  vm.runInContext(helpers, ctx);
  return { ctx, wrap };
}

test('① chatTurn SSE 消费处识别 handoff / route.failed，message.delta 渲染路径零改动', () => {
  assert.match(source, /else if\(ev === "handoff"\)/);
  assert.match(source, /else if\(ev === "route\.failed"\)/);
  assert.match(source, /addHandoffNote\(b\.wrap, data \|\| \{\}\)/);
  assert.match(source, /addRouteFailedNote\(b\.wrap, data \|\| \{\}\)/);
  assert.match(source, /已交接给「/);
  assert.match(source, /路由交接失败：/);
  /* 既有正文消费零回退：message.delta / turn.completed 等分支不动 */
  assert.match(source, /ev === "message\.delta"/);
  assert.match(source, /ev === "turn\.completed"/);
  /* 失败/中断轮次清理三行（继续按钮 + 交接提示 + 路由失败回执行） */
  assert.match(source, /querySelector\('\[data-handoff-note\]'\)/);
  assert.match(source, /querySelector\('\[data-route-failed-note\]'\)/);
});

test('handoffTargetLabel 把路由目标映射成用户语言，未知目标原样回退', () => {
  const f = fixture();
  assert.equal(f.ctx.handoffTargetLabel('documents.generate'), '文档助手');
  assert.equal(f.ctx.handoffTargetLabel('tasks.create'), '任务助手');
  assert.equal(f.ctx.handoffTargetLabel('memory.append'), '记忆助手');
  assert.equal(f.ctx.handoffTargetLabel('chat.plain'), '普通聊天');
  assert.equal(f.ctx.handoffTargetLabel('别的目标'), '别的目标');
  assert.equal(f.ctx.handoffTargetLabel(''), '');
});

test('handoff 事件 → 「已交接给「X」继续」提示行；重复交接只更新不堆行', () => {
  const f = fixture();
  const row = f.ctx.addHandoffNote(f.wrap, { from: 'chat.plain', to: 'documents.generate', routeId: 'rt-x', round: 1 });
  assert.ok(row, '必须挂上交接提示行');
  assert.equal(f.wrap.children.length, 1);
  assert.equal(row.textContent, '已交接给「文档助手」继续');
  const again = f.ctx.addHandoffNote(f.wrap, { to: 'tasks.create', round: 2 });
  assert.equal(again, row, '同一气泡复用同一行');
  assert.equal(f.wrap.children.length, 1, '不堆行');
  assert.equal(row.textContent, '已交接给「任务助手」继续');
  /* 缺 to 时兜底为「对方」，绝不显示内部字段 */
  f.ctx.addHandoffNote(f.wrap, { hop: 2 });
  assert.equal(row.textContent, '已交接给「对方」继续');
});

test('route.failed 回执行：原因 + 回执编号；重复只更新；缺原因兜底且不越界', () => {
  const f = fixture();
  const row = f.ctx.addRouteFailedNote(f.wrap, {
    reasonCode: 'ak7-handoff-loop', reason: '路由目标 X 已在本链出现过', routeId: 'rt-loop', message: '【路由失败回执】…',
  });
  assert.ok(row, '必须挂上路由失败回执行');
  assert.equal(f.wrap.children.length, 1);
  assert.equal(row.textContent, '路由交接失败：路由目标 X 已在本链出现过（回执编号 rt-loop）');
  assert.equal(f.ctx.addRouteFailedNote(f.wrap, { reason: '超限拒绝', routeId: 'rt-hop' }), row, '同一气泡复用同一行');
  assert.equal(f.wrap.children.length, 1);
  assert.equal(row.textContent, '路由交接失败：超限拒绝（回执编号 rt-hop）');
  /* 缺 reason → 兜底「交接未成功」；无 routeId 不拼回执编号 */
  f.ctx.addRouteFailedNote(f.wrap, { reasonCode: 'ak7-handoff-unknown-target' });
  assert.equal(row.textContent, '路由交接失败：交接未成功');
  /* 超长 reason 截断到 80 字符，不溢出 */
  f.ctx.addRouteFailedNote(f.wrap, { reason: 'x'.repeat(200) });
  assert.equal(row.textContent.length, '路由交接失败：'.length + 80);
});
