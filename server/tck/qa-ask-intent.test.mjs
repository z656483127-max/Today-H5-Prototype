// qa-ask-intent.test.mjs —— 5a 修复（真机 FAIL：问答卡提问路由被堵死）：
// 根因 A：wantsPlan 正则命中"帮我"→ 提问消息被路由到 /api/tomorrow/plan（行动草案），问答链路从未进入。
// 根因 B：即便走 chat，wantsDoc 不匹配 → noTools:true → 模型拿不到 ask_user。
// 修复：提问意图（"问我/问你/问几个"）在 wantsPlan 优先豁免走 chat；chatTurn 里提问类消息 noTools:false。
// 冻结口径：wantsPlan 既有豁免/命中、wantsDoc 文档工具开关、普通消息 noTools 均不回退（与
//   server/tomorrow/chat-context-provider.test.mjs 的 wantsPlan 冻结测试同锚点提取，本文件不改冻结文件）。
// 运行（仓库根）：node --test server/tck/qa-ask-intent.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const htmlPath = new URL('../../public/tomorrow.html', import.meta.url);
const html = fs.readFileSync(htmlPath, 'utf8');

function loadWantsPlan() {
  const start = html.indexOf('  function wantsPlan(t)');
  const end = html.indexOf('  function serverRespond(', start);
  assert.ok(start > 0 && end > start, 'tomorrow.html 未找到 wantsPlan/serverRespond 锚点');
  return Function(html.slice(start, end) + 'return wantsPlan;')();
}

function loadNoTools() {
  const start = html.indexOf('var wantsDoc =');
  const end = html.indexOf('return apiStream', start);
  assert.ok(start > 0 && end > start, 'tomorrow.html 未找到 wantsDoc/wantsAsk 锚点');
  return Function('text', html.slice(start, end) + ';return !(wantsDoc || wantsAsk);');
}

test('5a 根因 A：提问意图不被 wantsPlan 拦截（含"帮我"也走 chat）', () => {
  const router = loadWantsPlan();
  assert.equal(router('你先问我几个选择题，再帮我决定这周末去哪玩'), false);
  assert.equal(router('先问我几个问题再定'), false);
  assert.equal(router('我问你这周末该不该去'), false);
});

test('wantsPlan 冻结口径不回退（既有豁免与命中逐条重放）', () => {
  const router = loadWantsPlan();
  assert.equal(router('标准：明天下午能验收'), false);
  assert.equal(router('回到明天的展台项目'), false);
  assert.equal(router('帮我把客厅装一下吧'), false);
  assert.equal(router('帮我现在整理展台物料清单'), false);
  assert.equal(router('提醒我明天买牛奶'), true);
  assert.equal(router('帮我把客厅装一下，标准：保留地板'), true);
  assert.equal(router('今天还有什么安排？'), false);
});

test('5a 根因 B：提问类消息 noTools:false（模型拿得到 ask_user）', () => {
  const noTools = loadNoTools();
  assert.equal(noTools('你先问我几个选择题，再帮我决定这周末去哪玩'), false);
  assert.equal(noTools('先问我几个问题再定'), false);
});

test('wantsDoc / 普通消息工具开关不回退', () => {
  const noTools = loadNoTools();
  assert.equal(noTools('帮我做一份周报'), false, '文档产出仍开工具');
  assert.equal(noTools('给我生成一个PPT'), false, '文档产出仍开工具');
  assert.equal(noTools('今天天气怎么样'), true, '普通聊天仍 noTools');
  assert.equal(noTools('提醒我明天买牛奶'), true, '非文档/非提问消息仍 noTools');
});
