// muse-wiring.test.mjs —— C1 真链路接线锁定（Claude · 2026-11-30）
// 静态断言 docs/archive/tomorrow-muse/tomorrow-muse.html（原 public/tomorrow-muse.html，2026-12-11 归档）：连上服务时对话 / 写操作 / 语音必须走后端；
// 本地规则脑只在显式本地模式（TOMORROW_API_BASE === null）出现且必须带「离线 · 本地规则」标注（红线 3：不静默 mock）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MUSE_PAGE = path.join(ROOT, 'docs', 'archive', 'tomorrow-muse', 'tomorrow-muse.html');
const src = fs.readFileSync(MUSE_PAGE, 'utf8');

test('归档守卫：public 不再发布，middleware/next.config/server 无引用，旧通知回落主入口', () => {
  assert.ok(fs.existsSync(MUSE_PAGE), '归档文件必须存在');
  assert.equal(fs.existsSync(path.join(ROOT, 'public', 'tomorrow-muse.html')), false, 'public 不再发布 muse 页');
  const mw = fs.readFileSync(path.join(ROOT, 'middleware.js'), 'utf8');
  const mwSet = mw.slice(mw.indexOf('const MUSE_PATHS'), mw.indexOf('\n', mw.indexOf('const MUSE_PATHS')));
  assert.doesNotMatch(mwSet, /tomorrow-muse/, 'middleware MUSE_PATHS 不得再登记归档页');
  const cfg = fs.readFileSync(path.join(ROOT, 'next.config.mjs'), 'utf8');
  const cspLine = cfg.slice(cfg.indexOf('const CSP_PAGES'), cfg.indexOf('\n', cfg.indexOf('const CSP_PAGES')));
  assert.doesNotMatch(cspLine, /tomorrow-muse/, 'next.config CSP_PAGES 不得再登记归档页');
  for (const entry of ['server.js', 'server-3803.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, entry), 'utf8'), /tomorrow-muse/, entry + ' 不得再为归档页留 gzip 分支');
  }
  const sw = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
  assert.match(sw, /target\.pathname === '\/tomorrow-muse\.html'/, '旧通知必须回落主入口');
});

test('连接判定：同源 "" 视为已连接，只有显式 null 才是本地模式', () => {
  assert.match(src, /function apiOn\(\)\{ return TomorrowAPI\.base\(\) !== null; \}/);
  // 主链读取不再用 !TomorrowAPI.base()（"" 会被误判为未连接，导致主链从不拉数据）
  assert.doesNotMatch(src, /function fetchMainChain\(pageIds\)\{\s*if\(!TomorrowAPI\.base\(\)\)/);
});

test('对话：连上服务时走 serverRespond（chat / plan / 记忆指令），本地脑只在离线分支', () => {
  assert.match(src, /else if\(apiOn\(\)\)\{ serverRespond\(text\); \} else \{ brainRespond\(text\); \}/);
  assert.match(src, /TomorrowAPI\.endpoints\.chat/);
  assert.match(src, /"\/api\/tomorrow\/plan"/);
  assert.match(src, /"\/api\/tomorrow\/plan\/confirm"/);
  assert.match(src, /\/stream\?draftVersion=/);
  assert.match(src, /action:"clarify"/);
  assert.match(src, /离线 · 本地规则/);
  assert.match(src, /演示回复 · 真实模型未启用/, 'mock 模式回复必须显式标注');
});

test('失败不冒充：聊天失败给错误 + 重试，不回落本地脑', () => {
  const chat = src.slice(src.indexOf('function chatTurn('), src.indexOf('function planTurn('));
  assert.ok(chat.length > 100);
  assert.doesNotMatch(chat, /RealBrain|brainRespond|Brain\.respond/);
  assert.match(chat, /addRetry\(/);
});

test('写路径：卡片 / 任务 / 记忆 / 禁忌 / 偏好 / 关系全部接后端', () => {
  for (const re of [
    /if\(c\.remote\)\{ remoteCardAct\(c, act\); return; \}/,
    /if\(task\.remote\)\{ remoteTaskAct\(task, a\); return; \}/,
    /"\/api\/tomorrow\/tasks\/" \+ id \+ "\/state", \{ state:"muted" \}/,
    /"\/api\/tomorrow\/feedback", \{ taskId:/,
    /apiSend\("PATCH", "\/api\/tomorrow\/memory\/"/,
    /"\/api\/tomorrow\/taboos\?id="/,
    /"\/api\/tomorrow\/preferences"/,
    /apiSend\("DELETE", "\/api\/tomorrow\/relations"/,
  ]) assert.match(src, re);
  // 关系编辑 / 删除 / 记一笔：远端数据先走后端分支（本机分支只在离线模式下才会走到）
  assert.match(src, /if\(p\.remote\)\{ remoteRelEdit\(/);
  assert.match(src, /if\(p\.remote\)\{ remoteRelDelete\(/);
  assert.match(src, /if\(p\.remote\)\{ remoteRelNote\(/);
});

test('可撤回：不给卡片若由反馈造成，行内有撤回入口', () => {
  assert.match(src, /撤回我的反馈/);
});

test('任务列表与 feed 同口径：只列 taskType=plan，不把 fixtures 种子当真任务', () => {
  assert.match(src, /filter\(function\(t\)\{ return t\.taskType === "plan"; \}\)\.map\(mapTaskItem\)/);
});

test('语音：不再有脚本化的假对白，听写 / 实时语音走后端 ASR，朗读走后端 TTS', () => {
  assert.doesNotMatch(src, /VS_USER_TEXT|VS_BOT_TEXT/);
  assert.match(src, /"\/api\/tomorrow\/voice\/asr"/);
  assert.match(src, /"\/api\/tomorrow\/voice\/tts"/);
  assert.match(src, /"Content-Type":"audio\/pcm"/);
  assert.match(src, /改用浏览器自带识别/, '后端 ASR 未开启时必须明示降级');
});

test('远端任务不被前端计时器伪造完成 / 回退', () => {
  assert.match(src, /if\(t\.exec\.key === "running" && !t\.remote\)\{/);
  assert.match(src, /task\.exec\.key !== "succeeded" && !task\.remote\)\{/);
});

test('红线：新增接线代码无评分 / 百分比 / 置信度展示字段', () => {
  const c1 = src.slice(src.indexOf('/* ================= C1 真链路接线'), src.indexOf('/* ================= /C1'));
  assert.ok(c1.length > 1000);
  assert.doesNotMatch(c1, /score|percent|confidence|完成率|连续\d*天/i);
});

// ---------- judge4（2026-11-30）：新 UI 判断层落地 ----------
test('judge4 UI：主 feed 只放给出的；延后/不给进「今天压下的」按理由分组', () => {
  assert.match(src, /function givenCards\(\)\{ return S\.cards\.filter\(function\(c\)\{ return !c\.remote \|\| c\.decision === "now" \|\| c\.decision === "reform"; \}\); \}/);
  assert.match(src, /var cards = givenCards\(\);/);
  assert.match(src, /function renderHeldGroups\(list\)/);
  for (const g of ['TIMING_NO', 'CAP_OVER', 'CTX_MISMATCH', 'USER_DEFERRED', 'REL_TOO_FAR', 'USER_MARKED', 'SUPPRESSED', 'EXEC_FAILED']) assert.match(src, new RegExp(g + ':"'));
});
test('judge4 UI：唤醒走 /feed/wake，撤回反馈 / 撤回屏蔽都有入口', () => {
  assert.match(src, /"\/api\/tomorrow\/feed\/wake"/);
  assert.match(src, /撤回屏蔽/);
});
test('judge4 UI：此刻情境 4 档（含居家），写 /scene，标明「你选的，不是推断」', () => {
  for (const sc of ['work', 'commute', 'home', 'rest']) assert.match(src, new RegExp('data-scene="' + sc + '"'));
  assert.match(src, /你选的，不是推断/);
  assert.match(src, /"\/api\/tomorrow\/scene"/);
});
test('judge4 UI：判断过程与输入芯片由服务端 judgment 驱动；四态只计数', () => {
  assert.match(src, /c\.judgment\.steps\.map/);
  assert.match(src, /function judgmentInputs\(j\)/);
  assert.match(src, /"现在给 " \+ c\.keep \+ " · 改形态 " \+ c\.reform/);
  assert.doesNotMatch(src, /c\.keep \/|\(c\.keep \* 100|counts\.\w+ \/ /);
});

test('价值排序 UI：卡片详情有「为什么排在这」，此刻面板显示今天日程/安静时段', () => {
  assert.match(src, /为什么排在这/);
  assert.match(src, /c\.judgment\.order\.why/);
  assert.match(src, /安静时段中（不急的先给一句）/);
});

test('Muse 实际入口：同卡两条反馈只 DELETE 被点的 ID，失败仍刷新服务器状态', async () => {
  const live = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow.html'), 'utf8');
  const start = live.indexOf('  var cardReasonLabels =');
  const end = live.indexOf('  function renderHeldGroups(', start);
  assert.ok(start > 0 && end > start);
  const requests = [], controls = [], notices = [];
  let refreshes = 0;
  const context = vm.createContext({
    document: { createElement: () => ({
      setAttribute(name, value) { this[name] = value; },
      addEventListener(name, fn) { this[name] = fn; },
    }) },
    apiSend: async (method, url) => { requests.push([method, url]); return { ok: false }; },
    refreshMain: () => { refreshes++; }, showToast: (message) => notices.push(message), apiErr: () => '503',
  });
  vm.runInContext(live.slice(start, end), context);
  context.appendCardFeedbackControls({ appendChild(b) { controls.push(b); } }, {
    id: 'task', feedbackItems: [{ kind: 'not_interested', id: 'f/1' }, { kind: 'dismiss', id: 'f2' }],
  });
  controls.find((b) => b['data-withdraw-feedback'] === 'f/1').click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests, [['DELETE', '/api/tomorrow/feedback/f%2F1']]);
  assert.equal(refreshes, 1);
  assert.ok(notices[0].includes('503'));
});

test('Muse 撤回保留旧长 ID 和 URL 特殊字符，短路径同样要求服务端撤回回执', async () => {
  const live = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow.html'), 'utf8');
  const helper = live.slice(live.indexOf('  function withdrawFeedback('), live.indexOf('  function appendCardFeedbackControls('));
  const headers = live.slice(live.indexOf('  function apiSessionHeader('), live.indexOf('  var TomorrowAPI ='));
  const calls = [];
  const context = vm.createContext({ apiSend: async (...args) => { calls.push(args); return { ok:true }; } });
  // Only load the withdrawal function. The adjacent card UI depends on the DOM.
  vm.runInContext(helper.slice(0, helper.indexOf('\n  }') + 4) + headers, context);
  for (const id of ['f'.repeat(2000), '反馈'.repeat(64), '..', 'key.rsc', '_NEXTSEP_example']) {
    await context.withdrawFeedback(id);
    const [method, path, body] = calls.pop();
    assert.equal(method, 'DELETE');
    assert.equal(path, '/api/tomorrow/feedback');
    assert.equal(body.id, id);
    assert.equal(context.apiSessionHeader(null, method, path)['x-tomorrow-withdrawal-receipt'], '1');
  }
});

function voicePlaybackFixture() {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow.html'), 'utf8');
  const start = html.indexOf('  function voiceWsOnMessage(');
  const end = html.indexOf('  function voiceWsStartListening(', start);
  assert.ok(start >= 0 && end > start);
  const nodes = [], commands = [], labels = [];
  const socket = { send: (data) => commands.push(JSON.parse(data)) };
  const context = vm.createContext({
    vsOpen:true, vsPlay:null, voiceTurn:null, vsWs:socket, vsBusy:false, vsContinuous:true, vsWsStream:{}, vsBumpIdle(){}, vsTalkReset(){}, vsTalkBusy(){},
    vsSetState: (...args) => labels.push(args), vsBotLine:{}, vsUserLine:{}, $:()=>({}),
    sharedAC:{
      currentTime:2, createBuffer:(_c,n)=>({getChannelData:()=>new Float32Array(n)}),
      createBufferSource:()=>{ const node = { connect(){}, disconnect(){}, start(t){this.time=t;}, stop(){this.stopped=true;} }; nodes.push(node); return node; },
    },
  });
  vm.runInContext(html.slice(start,end), context);
  const event = (type, fields={}) => context.voiceWsOnMessage(socket, {data:JSON.stringify({type,...fields})});
  event('tts.start',{generation:7,playback_id:'speech'});
  const packet = () => context.voiceWsPlayPcm(7,0,new Int16Array(2400));
  return {context,nodes,commands,labels,event,packet};
}
test('实时语音：供应商结束后完整播完队列，后续帧保持连续', () => {
  const {context,nodes,event,packet} = voicePlaybackFixture();
  packet(); packet();
  assert.ok(nodes[0].time > context.sharedAC.currentTime);
  assert.ok(Math.abs(nodes[1].time-nodes[0].time-0.1)<1e-8);
  event('tts.completed',{playback_id:'speech'});
  assert.equal(context.vsBusy,true);
  assert.equal(nodes.some(n=>n.stopped),false);
  nodes[0].onended(); assert.equal(context.vsBusy,true);
  nodes[1].onended(); assert.equal(context.vsBusy,false);
});
test('实时语音：连续模式VAD立即打断，同代后续转写不重复取消', () => {
  const {context,nodes,commands,event,packet} = voicePlaybackFixture();
  packet();
  event('asr.speech_started');
  assert.equal(commands.length,1); assert.ok(nodes[0].stopped);
  event('asr.partial',{text:'停一下'});
  assert.equal(nodes[0].stopped,true);
  assert.equal(commands[0].generation,7); assert.equal(commands.length,1);
  packet(); assert.equal(nodes.length,1);
});

test('Muse 实时语音仅处理当前会话的最终转写，同一转写最多分流与播报一次', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow.html'), 'utf8');
  const start = html.indexOf('  function routeVoiceFinal(');
  const end = html.indexOf('  function voiceWsUrl()', start);
  assert.ok(start >= 0 && end > start);
  const turns = [], speak = [], users = [];
  const sock = { voiceIds:new Set(), voiceQueue:Promise.resolve(), send: raw => speak.push(JSON.parse(raw)) };
  const env = vm.createContext({
    voiceConversation:'side-a', voiceTurn:null, vsWsReady:true, vsWs:sock, vsWsStream:{}, vsContinuous:true, vsBumpIdle(){}, vsStopWords:()=>false,
    S:{activeConv:'side-a',prefs:{}}, vsOpen:true, streaming:false, vsBotLine:{}, vsUserLine:{},
    $:()=>({}), vsSetState(){}, convById:()=>({}), persistConv(){}, save(){},
    addUserMsg:(t,q,id)=>{ users.push(id); return {}; },
    serverRespond:async(t,id,w,turn)=>{ turns.push([id,turn.conversationId]); return '实际路由回复'; },
  });
  vm.runInContext(html.slice(start,end),env);
  const msg = {text:'测试',conversation_id:'side-a',utterance_id:'v-01'};
  env.routeVoiceFinal(sock,{...msg,conversation_id:'main'});
  env.routeVoiceFinal(sock,msg); env.routeVoiceFinal(sock,msg);
  await sock.voiceQueue;
  assert.deepEqual(users,['user-v-01']);
  assert.deepEqual(turns,[['v-01','side-a']]);
  assert.deepEqual(speak,[{type:'tts.speak',utterance_id:'v-01',text:'实际路由回复'}]);
});
