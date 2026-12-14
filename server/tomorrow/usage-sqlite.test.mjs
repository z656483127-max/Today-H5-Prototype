// E0 第 3 批：用量账 SQLite 版与 JSON 版逐字一致；双写零差异；导入 / 清除；聊天预算闸与管理台花费按模式读。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordUsage, usageSummary, readUsageState, importUsageToSqlite, purgeUsageSqlite, usageStoreMode, USAGE_KEEP } from './usageLedger.js';
import { dailyChatTokens } from './chatGate.js';
import { parityStats } from './storage/parity.js';
import { closeTomorrowDb } from './storage/tomorrowDb.js';

function envOf(mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-sql-'));
  return { dir, env: { TOMORROW_USAGE_PATH: path.join(dir, 'usage.json'), TOMORROW_SQLITE_PATH: path.join(dir, 'tomorrow.sqlite'), TOMORROW_STORE_USAGE: mode } };
}
const T0 = Date.UTC(2026, 11, 11, 2, 0, 0);
function script(env) {
  const out = [];
  out.push(dailyChatTokens({ actor: 'u1', now: T0, env }));
  out.push(recordUsage({ actor: 'u1', kind: 'chat', model: 'deepseek-flash', inputTokens: 1200, outputTokens: 300, env, now: T0 }));
  out.push(recordUsage({ actor: 'u1', kind: 'search', inputTokens: 800, outputTokens: 50, env, now: T0 + 1000 }));
  out.push(recordUsage({ actor: 'u1', kind: 'tts', chars: 1500, env, now: T0 + 2000 }));
  out.push(recordUsage({ actor: 'u1', kind: 'fetch', requests: 3, env, now: T0 + 3000 }));
  out.push(recordUsage({ actor: 'u2', kind: 'asr', seconds: 42, env, now: T0 + 4000 }));
  out.push(recordUsage({ actor: 'u1', kind: 'bogus', env, now: T0 }));
  out.push(usageSummary({ actor: 'u1', env, now: T0 }));
  out.push(usageSummary({ actor: 'u2', env, now: T0 }));
  out.push(usageSummary({ actor: 'nobody', env, now: T0 }));
  out.push(dailyChatTokens({ actor: 'u1', now: T0, env }));
  return JSON.parse(JSON.stringify(out));
}

test('SQLite 版与 JSON 版：记账 / 汇总 / 每日预算闸结果逐字一致；sqlite 模式不写 JSON', () => {
  const j = envOf('json'); const s = envOf('sqlite');
  assert.deepEqual(script(s.env), script(j.env));
  assert.equal(fs.existsSync(s.env.TOMORROW_USAGE_PATH), false);
  closeTomorrowDb(s.env.TOMORROW_SQLITE_PATH);
});

test('每人只留最近 2000 条：两种后端裁剪一致', () => {
  const j = envOf('json'); const s = envOf('sqlite');
  for (const e of [j.env, s.env]) for (let i = 0; i < USAGE_KEEP + 5; i++) recordUsage({ actor: 'u1', kind: 'chat', inputTokens: i, env: e, now: T0 + i });
  const a = readUsageState(j.env).state.actors.u1.events; const b = readUsageState(s.env).state.actors.u1.events;
  assert.equal(b.length, USAGE_KEEP);
  assert.deepEqual(b, a);
  assert.equal(b[0].inputTokens, 5, '最早的 5 条被裁掉');
  closeTomorrowDb(s.env.TOMORROW_SQLITE_PATH);
});

test('双写：整串零差异；导入幂等 / --resync；清除只删本人', () => {
  const d = envOf('dual');
  const before = parityStats('usage').mismatches;
  script(d.env);
  assert.equal(parityStats('usage').mismatches - before, 0, JSON.stringify(parityStats('usage').last));
  assert.equal(importUsageToSqlite({ env: d.env }).inserted, 0, '双写过的不重复导入');
  // 老数据只有 JSON：导入后 sqlite 读出来一致
  const old = envOf('json');
  script(old.env);
  const imp = importUsageToSqlite({ env: old.env });
  assert.equal(imp.ok, true);
  assert.equal(imp.inserted, 5);
  const sqlEnv = { ...old.env, TOMORROW_STORE_USAGE: 'sqlite' };
  assert.deepEqual(usageSummary({ actor: 'u1', env: sqlEnv, now: T0 }), usageSummary({ actor: 'u1', env: old.env, now: T0 }));
  assert.equal(importUsageToSqlite({ env: old.env, resync: true }).inserted, 5, 'resync 以 JSON 为准重写');
  assert.deepEqual(purgeUsageSqlite('u1', old.env), { ok: true, removed: 4 });
  assert.equal(usageSummary({ actor: 'u1', env: sqlEnv, now: T0 }).events, 0);
  assert.equal(usageSummary({ actor: 'u2', env: sqlEnv, now: T0 }).events, 1, '别人的不动');
  assert.deepEqual(purgeUsageSqlite('u1', { TOMORROW_SQLITE_PATH: path.join(os.tmpdir(), 'nope-' + Date.now(), 'x.sqlite') }), { ok: true, removed: 0 });
  for (const x of [d, old]) closeTomorrowDb(x.env.TOMORROW_SQLITE_PATH);
});

test('模式：默认 json；读路径 missing 口径（没文件 = 没用过）', () => {
  assert.equal(usageStoreMode({}), 'json');
  assert.equal(usageStoreMode({ TOMORROW_STORE_USAGE: 'sqlite' }), 'sqlite');
  const j = envOf('json');
  const r = readUsageState(j.env);
  assert.equal(r.ok, true);
  assert.equal(r.missing, true);
});

test('账号清除（ownerPurge）会删库里的用量', async () => {
  const { purgeAdditionalDomains } = await import('./application/ownerPurge.js');
  const s = envOf('sqlite');
  recordUsage({ actor: 'own-x', kind: 'chat', inputTokens: 1, env: s.env, now: T0 });
  const r = purgeAdditionalDomains('own-x', { ...s.env, STORE_DATA_DIR: s.dir });
  assert.deepEqual(r.find((d) => d.name === 'tomorrow-sqlite-usage'), { name: 'tomorrow-sqlite-usage', removed: 1 });
  closeTomorrowDb(s.env.TOMORROW_SQLITE_PATH);
});

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openTomorrowDb } from './storage/tomorrowDb.js';

function repairFixture(t) {
  const {dir,env} = envOf('dual');
  const data = path.join(dir,'messages.json');
  const actor = 'test-owner';
  const items = ['regular','private','redacted','tombstone'].map((id,i)=>({
    id,role:i===0?'assistant':'user',text:i<2?id:'[已撤回]',ts:new Date(T0+i).toISOString(),
    ...(i===1?{private:true}:i>=2?{redacted:true}:{})
  }));
  fs.writeFileSync(data,JSON.stringify({version:1,conversations:[
    {actor,conversationId:'main',items},
    {actor:'another',conversationId:'main',items:items.slice(0,1)}
  ]}));
  for (const model of ['same','same','last']) {
    assert.ok(recordUsage({actor,kind:'chat',model,now:T0,env:{...env,TOMORROW_STORE_USAGE:'json'}}).ok);
  }
  const mirror = path.join(dir,'mirror.sqlite');
  const db = openTomorrowDb(mirror);
  db.prepare("INSERT INTO tm_messages VALUES(?, 'deleted', 175, 'gone','user','stale','{}')").run(actor);
  db.prepare("INSERT INTO tm_usage(actor,at,body) VALUES('deleted',0,'{}')").run();
  closeTomorrowDb(mirror);
  t.after(()=>{closeTomorrowDb(mirror);fs.rmSync(dir,{recursive:true,force:true});});
  const run = (target=dir) => spawnSync(process.execPath,[
    fileURLToPath(new URL('../../scripts/repair-owner-stores.mjs',import.meta.url)), 'parity',target,'--apply'
  ], {encoding:'utf8',env:{...process.env,...env,STORE_DATA_DIR:dir,TOMORROW_MESSAGES_PATH:data,TOMORROW_SQLITE_PATH:mirror}});
  return {run,dir,mirror,items};
}

test('副本修复：自定义路径、跨账号、墓碑与私密序号、删除会话、同刻重复用量、20轮、幂等', t=>{
  const {run,mirror,items,dir}=repairFixture(t);
  const first=run();
  assert.equal(first.status,0,first.stderr);
  const result=JSON.parse(first.stdout.trim().split('\n').at(-1));
  for(const {storeParity,rounds} of [result,result.restart]) {
    for(const key of ['messages','usage']) assert.deepEqual(storeParity[key],{reads:key==='messages'?2*rounds:rounds,writes:rounds,mismatches:0,last:null});
  }
  assert.equal(result.rounds,20);
  assert.equal(result.restart.rounds,4);
  const db=openTomorrowDb(mirror);
  const rows=db.prepare("SELECT seq,body FROM tm_messages WHERE actor='test-owner' ORDER BY seq").all();
  assert.deepEqual(rows.map(r=>[r.seq,JSON.parse(r.body)]),items.map((item,i)=>[i+1,item]));
  assert.equal(db.prepare('SELECT count(*) n FROM tm_messages').get().n,5);
  const events=()=>db.prepare('SELECT id,body FROM tm_usage ORDER BY id').all();
  const before=events();
  assert.deepEqual(before.map(r=>JSON.parse(r.body).model),['same','same','last']);
  const again=run();
  assert.equal(again.status,0,again.stderr);
  assert.match(again.stdout,/"before":\{"messages":0,"usage":0\}/);
  assert.deepEqual(events(),before);
  assert.ok(fs.readdirSync(dir).some(name=>name.startsWith('before-parity-')));
});

test('副本修复：注入探针写入失败，两域一起回滚，拒绝生产路径', t=>{
  const {run,mirror}=repairFixture(t);
  assert.equal(run('C:\\todaycap\\view-data').status,1);
  const db=openTomorrowDb(mirror);
  db.exec("CREATE TRIGGER reject_probe BEFORE INSERT ON tm_messages WHEN NEW.seq=5 BEGIN SELECT RAISE(ABORT,'probe'); END");
  const failed=run();
  assert.equal(failed.status,1);
  assert.match(failed.stderr,/Probe failed: messages/);
  assert.deepEqual(db.prepare('SELECT conversation_id FROM tm_messages').all().map(r=>r.conversation_id),['deleted']);
  assert.deepEqual(db.prepare('SELECT actor FROM tm_usage').all().map(r=>r.actor),['deleted']);
});

test('部署默认库路径不能把隔离实例的双写引到副本外，重启后仍使用副本', t=>{
  const {dir,mirror}=repairFixture(t);
  const local=path.join(dir,'tomorrow.sqlite');
  fs.renameSync(mirror,local);
  const inherited=path.join(dir,'todaycap','view-data','tomorrow.sqlite');
  const result=spawnSync(process.execPath,[
    fileURLToPath(new URL('../../scripts/repair-owner-stores.mjs',import.meta.url)),'parity',dir,'--apply'
  ],{encoding:'utf8',env:{...process.env,STORE_DATA_DIR:dir,TOMORROW_SQLITE_PATH:inherited,
    TOMORROW_MESSAGES_PATH:path.join(dir,'messages.json'),TOMORROW_USAGE_PATH:path.join(dir,'usage.json')}});
  assert.equal(result.status,0,result.stderr);
  assert.equal(fs.existsSync(inherited),false);
  const report=JSON.parse(result.stdout.trim().split('\n').at(-1));
  assert.equal(report.restart.storeParity.messages.mismatches,0);
  assert.equal(report.restart.storeParity.usage.mismatches,0);
});
