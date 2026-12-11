// B2 语音笔记验收：幂等、稳定 ID、零写入语义、隔离、有界
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveVoiceNote, listVoiceNotes, voiceNoteIdOf, validVoiceNote, VOICE_NOTE_SOURCE } from './voiceNotes.js';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

function tmpEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vnote-'));
  return { dir, env: { TOMORROW_VOICE_NOTES_PATH: path.join(dir, 'voice-notes.json') } };
}

test('入参校验：text 非空 ≤2000、operationId 必填 ≤128', () => {
  assert.equal(validVoiceNote({ text: '转写内容', operationId: 'op-1' }), true);
  assert.equal(validVoiceNote({ text: '', operationId: 'op-1' }), false);
  assert.equal(validVoiceNote({ text: 'x', operationId: '' }), false);
  assert.equal(validVoiceNote({ text: 'x'.repeat(2001), operationId: 'op' }), false);
  assert.equal(validVoiceNote({ text: 'x', operationId: 'o'.repeat(129) }), false);
});

test('保存一条：source=语音·转写、含稳定 id、列表可读', () => {
  const { dir, env } = tmpEnv();
  const r = saveVoiceNote({ actor: 'u1', text: '明天下午三点准备演示材料', operationId: 'op-1', env });
  assert.equal(r.ok, true);
  assert.equal(r.created, true);
  assert.equal(r.note.source, VOICE_NOTE_SOURCE);
  assert.equal(r.note.id, voiceNoteIdOf({ actor: 'u1', operationId: 'op-1' }));
  const list = listVoiceNotes({ actor: 'u1', env });
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].text, '明天下午三点准备演示材料');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('重复确认（同 operationId）只保存一条：created=false', () => {
  const { dir, env } = tmpEnv();
  const a = saveVoiceNote({ actor: 'u1', text: '同一句转写', operationId: 'op-dup', env });
  const b = saveVoiceNote({ actor: 'u1', text: '同一句转写', operationId: 'op-dup', env });
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(b.note.id, a.note.id);
  assert.equal(listVoiceNotes({ actor: 'u1', env }).items.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('取消/失败零写入：不调用保存 = 列表为空；非法入参被拒且不写', () => {
  const { dir, env } = tmpEnv();
  assert.equal(listVoiceNotes({ actor: 'u1', env }).items.length, 0, '未调用保存时零写入');
  const bad = saveVoiceNote({ actor: 'u1', text: '', operationId: 'op-x', env });
  assert.equal(bad.ok, false);
  assert.equal(listVoiceNotes({ actor: 'u1', env }).items.length, 0, '非法入参不写入');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('账号隔离：u1 的笔记不出现在 u2 列表', () => {
  const { dir, env } = tmpEnv();
  saveVoiceNote({ actor: 'u1', text: 'u1 的私密笔记', operationId: 'op-a', env });
  saveVoiceNote({ actor: 'u2', text: 'u2 的笔记', operationId: 'op-b', env });
  const u1 = listVoiceNotes({ actor: 'u1', env }).items.map((n) => n.text);
  const u2 = listVoiceNotes({ actor: 'u2', env }).items.map((n) => n.text);
  assert.deepEqual(u1, ['u1 的私密笔记']);
  assert.deepEqual(u2, ['u2 的笔记']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('容量上限不移除旧笔记，同次保存仍可重放', () => {
  const { dir, env } = tmpEnv();
  for (let i = 0; i < 200; i++) assert.equal(saveVoiceNote({ actor: 'u1', text: '笔记' + i, operationId: 'op-' + i, env }).ok, true);
  const over = saveVoiceNote({ actor:'u1', text:'新条目', operationId:'op-200', env });
  assert.equal(over.code,'note_limit');
  const items = listVoiceNotes({ actor:'u1', env, limit:500 }).items;
  assert.equal(items.length,200);
  assert.equal(items.at(-1).text,'笔记0');
  assert.equal(saveVoiceNote({actor:'u1',text:'笔记0',operationId:'op-0',env}).created,false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('真实路由：认证与缓存边界、同正文重放、换正文 409、损坏读取 503', async (t) => {
  const { dir, env } = tmpEnv();
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (!specifier.startsWith('@/')) return next(specifier, context);
    const stem = path.join(root,specifier.slice(2));
    for (const entry of [stem,stem+'.js',path.join(stem,'index.js')]) {
      if(fs.existsSync(entry) && fs.statSync(entry).isFile()) return { url:pathToFileURL(entry).href, shortCircuit:true };
    }
    return next(specifier,context);
  }});
  t.after(() => { hook.deregister(); fs.rmSync(dir,{recursive:true,force:true}); });
  // 隔离：不设 STORE_DATA_DIR 时其它模块可能落到仓库 data/app.sqlite（p5 隔离门禁会红）
process.env.STORE_DATA_DIR = process.env.STORE_DATA_DIR || path.join(dir, 'store');
process.env.TOMORROW_VOICE_NOTES_PATH = env.TOMORROW_VOICE_NOTES_PATH;
  process.env.P5_SESSION_SECRET = 'voice-notes-test';
  process.env.TOMORROW_DEMO_ACTOR = 'vnote-owner';
  const { issueSession } = await import('../p5/auth.js');
  const { GET, POST } = await import('../../app/api/tomorrow/voice/notes/route.js');
  const token = issueSession('vnote-owner'), other = issueSession('vnote-other');
  const url = 'http://local/api/tomorrow/voice/notes';
  const get = (value) => GET(new Request(url,{headers:value?{'x-p5-session':value}:{}}));
  const post = (text,value=token) => POST(new Request(url,{method:'POST',headers:{'x-p5-session':value},
    body:JSON.stringify({text,operationId:'note-op'})}));
  assert.equal(get().status,401);
  assert.equal(get(other).status,403);
  assert.equal((await post('不得访问',other)).status,403);
  const saved = await post('合成笔记');
  assert.equal(saved.status,200);
  assert.equal(saved.headers.get('Cache-Control'),'private, no-store');
  assert.equal(saved.headers.get('Vary'),'x-p5-session');
  const first = (await saved.json()).note.id;
  const replay = await (await post('合成笔记')).json();
  assert.equal(replay.created,false);
  assert.equal(replay.note.id,first);
  const conflict = await post('被替换的内容');
  assert.equal(conflict.status,409);
  assert.equal((await conflict.json()).code,'demo.conflict');
  assert.equal((await get(token).json()).items.length,1);
  fs.writeFileSync(env.TOMORROW_VOICE_NOTES_PATH,'invalid-json');
  const broken = get(token);
  assert.equal(broken.status,503);
  assert.equal(broken.headers.get('Cache-Control'),'private, no-store');
  assert.equal((await broken.json()).code,'demo.storage_error');
  assert.equal((await post('读写均失败')).status,503);
  assert.equal(fs.readFileSync(env.TOMORROW_VOICE_NOTES_PATH,'utf8'),'invalid-json');
});

function uiSlice(from, to) {
  const html = tomorrowPageSource();
  const start = html.indexOf(from), end = html.indexOf(to,start+1);
  assert.ok(start >= 0 && end > start);
  return html.slice(start,end);
}

test('Muse 录音权限迟到时已取消，释放音轨并且不创建 AudioContext',async () => {
  let allow, closed = 0, contexts = 0;
  const scope = vm.createContext({
    navigator:{mediaDevices:{getUserMedia:()=>new Promise(resolve=>{allow=resolve;})}},
    window:{AudioContext:class { constructor(){contexts++;} }},
  });
  vm.runInContext(uiSlice('  function pcmRecorder(', '  function asrSend('),scope);
  const recorder = scope.pcmRecorder();
  const start = recorder.start();
  await recorder.stop();
  allow({getTracks:()=>[{stop:()=>{closed++;}}]});
  await start;
  assert.equal(closed,1);
  assert.equal(contexts,0);
});

test('Muse 离开语音页丢弃迟到的 ASR 响应，ASR 失败也没有保存预览',async () => {
  let complete, startedSignal, previewed = 0;
  const notices = [];
  const scope = vm.createContext({
    vnRec:null,vnAsrAbort:null,vnCycle:0,
    $:()=>null, AbortController,
    apiOn:()=>true, showToast:t=>notices.push(t),
    pcmRecorder:()=>({start:async()=>{},stop:async()=>new ArrayBuffer(6400)}),
    asrSend:(_buf,signal)=>{ startedSignal=signal; return new Promise(resolve=>{ complete=resolve; }); },
    voiceNotePreview:()=>{previewed++;},
  });
  vm.runInContext(uiSlice('  function paintVoiceNoteRecorder(', '  function voiceNotePreview('),scope);
  const tick = () => new Promise(resolve=>setImmediate(resolve));
  scope.voiceNoteToggle();
  scope.voiceNoteToggle();
  await tick();
  scope.voiceNoteCancelRecording();
  assert.equal(startedSignal.aborted,true);
  complete({ok:true,text:'迟到的转写'});
  await tick();
  assert.equal(previewed,0);
  scope.voiceNoteToggle();
  scope.voiceNoteToggle();
  await tick();
  complete({ok:false,message:'替身故障'});
  await tick();
  assert.equal(previewed,0);
  assert.match(notices.at(-1),/没有保存/);
});

test('Muse 保存回执丢失后保留预览，严格重试同一操作；取消预览零请求',async () => {
  const calls = [], nodes = [];
  let next = {ok:false,status:0,data:{message:'断线'}};
  function node(tag) {
    const el = {tag,style:{},listeners:{},appendChild(){},addEventListener(name,fn){this.listeners[name]=fn;},
      remove(){this.removed=true;}};
    nodes.push(el);
    return el;
  }
  const scope = vm.createContext({
    document:{createElement:node,body:{appendChild(){}}},
    uuid:()=>String(nodes.length),renderFacts(){},showToast(){},apiErr:r=>r.data.message,
    apiSend:async (method,url,data)=>{calls.push({method,url,data});return next;},
  });
  vm.runInContext(uiSlice('  function voiceNotePreview(', '  function renderFacts('),scope);
  scope.voiceNotePreview('取消样本');
  nodes.find(n=>n.textContent==='取消').listeners.click();
  assert.equal(calls.length,0);
  assert.equal(nodes[0].removed,true);
  nodes.length=0;
  scope.voiceNotePreview('确认样本');
  const save = nodes.find(n=>n.textContent==='确认保存');
  save.listeners.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(nodes[0].removed,undefined);
  assert.equal(nodes.find(n=>n.tag==='textarea').readOnly,true);
  next={ok:true,status:200,data:{ok:true,created:false}};
  save.listeners.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1],calls[0]);
  assert.equal(nodes[0].removed,true);
});
