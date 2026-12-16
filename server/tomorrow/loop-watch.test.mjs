// 基座补全 #4（2026-12-11）：回路看门（停摆/连败）+ 夜间重建补跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { beatLoop, loopSnapshot } from './loopHeartbeat.js';
const loopWatch = createRequire(import.meta.url)('./loopWatch.cjs');

process.env.TZ = 'Asia/Shanghai';
const at = (h, m = 0, d = 11) => new Date(2026, 11, d, h, m).getTime();

test('停摆：超过节拍上限没打点 → stale；连败 ≥3 → failing；从没跑过不报', () => {
  const ledger = { loops: {
    brief_jobs: { lastRunAt: new Date(at(10, 0)).toISOString(), consecutiveFailures: 0 },
    tck_pregen: { lastRunAt: new Date(at(10, 25)).toISOString(), consecutiveFailures: 0 },
    routines: { lastRunAt: new Date(at(10, 29)).toISOString(), consecutiveFailures: 3, note: 'boom' },
    nightly_rebuild: { lastRunAt: new Date(at(3, 0)).toISOString(), consecutiveFailures: 0 },
  } };
  const bad = loopWatch.staleLoops({ now: at(10, 30), ledger });
  assert.deepEqual(bad.map((b) => b.name + ':' + b.status).sort(), ['brief_jobs:stale', 'routines:failing']);
  // 夜间按天：今天 3 点跑过，10:30 不算停摆；到明天 10:30 还没新的一次就算
  assert.equal(loopWatch.staleLoops({ now: at(10, 30, 12), ledger }).some((b) => b.name === 'nightly_rebuild'), true);
  assert.equal(loopWatch.loopHealth('x', null).status, 'never');
});

test('夜间补跑：3~9 点今天没成功过就跑；今天已成功 / 本进程已发起 / 窗口外都不跑', () => {
  const none = { loops: {} };
  assert.equal(loopWatch.nightlyDue({ now: at(2, 59), ledger: none }), false);
  assert.equal(loopWatch.nightlyDue({ now: at(3, 0), ledger: none }), true);
  assert.equal(loopWatch.nightlyDue({ now: at(5, 40), ledger: none }), true, '3 点那会儿宕机，5 点重启后补跑');
  assert.equal(loopWatch.nightlyDue({ now: at(9, 0), ledger: none }), false);
  assert.equal(loopWatch.nightlyDue({ now: at(4, 0), lastAttemptDay: loopWatch.dayKeyOf(at(4, 0)), ledger: none }), false);
  const okToday = { loops: { nightly_rebuild: { lastRunAt: new Date(at(3, 1)).toISOString(), lastOkAt: new Date(at(3, 1)).toISOString() } } };
  assert.equal(loopWatch.nightlyDue({ now: at(3, 20), ledger: okToday }), false, '3:10 重启不重复跑');
  const okYesterday = { loops: { nightly_rebuild: { lastOkAt: new Date(at(3, 1, 10)).toISOString() } } };
  assert.equal(loopWatch.nightlyDue({ now: at(3, 5), ledger: okYesterday }), true);
});

test('台账快照：太久没打点标 stale；两个服务入口都接了同一节拍器（补跑/看门在 loopScheduler）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loopwatch-'));
  const env = { LOOP_HEARTBEAT_PATH: path.join(dir, 'hb.json') };
  beatLoop('brief_jobs', { ok: true, now: at(10, 0), env });
  const snap = loopSnapshot({ now: at(11, 0), env });
  assert.equal(snap.find((x) => x.name === 'brief_jobs').status, 'stale');
  assert.equal(loopSnapshot({ now: at(10, 5), env }).find((x) => x.name === 'brief_jobs').status, 'ok');
  fs.rmSync(dir, { recursive: true, force: true });
  const scheduler = fs.readFileSync(new URL('./loopScheduler.cjs', import.meta.url), 'utf8');
  assert.match(scheduler, /loopWatch\.nightlyDue\(/, '夜间补跑判定在节拍器');
  assert.match(scheduler, /loopWatch\.staleLoops\(\{ env \}\)/, '看门判定在节拍器');
  assert.match(scheduler, /loopWatch\.alertLine\(/, '告警文本同一份');
  assert.match(scheduler, /loopWatch\.reportLoopAlert\(/, '告警出口同一份');
  assert.doesNotMatch(scheduler, /getHours\(\) === 3/, '不另写 3 点硬判定');
  for (const f of ['server.js', 'server-3803.js']) {
    const src = fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
    assert.equal((src.match(/startLoopScheduler\(/g) || []).length, 1, f + '：只留一处节拍器调用');
    assert.doesNotMatch(src, /loopWatch\./, f + '：入口不再自己接看门/补跑');
  }
});

test('节拍表补新回路：分钟级打捆 20 分钟、天级调阈 26 小时（与既有口径同倍率）', () => {
  assert.equal(loopWatch.LOOP_CADENCE.bundle_loop.staleAfterMin, 20);
  assert.equal(loopWatch.LOOP_CADENCE.threshold_tune.staleAfterMin, 26 * 60);
  const ledger = { loops: {
    bundle_loop: { lastRunAt: new Date(at(10, 0)).toISOString(), consecutiveFailures: 0 },
    threshold_tune: { lastRunAt: new Date(at(3, 0)).toISOString(), consecutiveFailures: 0 },
  } };
  const bad = loopWatch.staleLoops({ now: at(10, 30), ledger });
  assert.deepEqual(bad.map((b) => b.name), ['bundle_loop']);
  assert.equal(loopWatch.staleLoops({ now: at(10, 30, 12), ledger }).some((b) => b.name === 'threshold_tune'), true, '天级超过 26 小时算停摆');
});

test('告警落盘：写 loop-alerts.json、滚动上限、坏路径不抛（console 日志文本与条目同源）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-alert-'));
  const env = { LOOP_ALERT_PATH: path.join(dir, 'loop-alerts.json') };
  const now = at(11, 0);
  const stale = { name: 'brief_jobs', status: 'stale', ageMin: 45, staleAfterMin: 20 };
  const failing = { name: 'routines', status: 'failing', failures: 4, note: 'HTTP 500' };
  assert.equal(loopWatch.alertLine(stale), 'brief_jobs 45 分钟没跑（上限 20）');
  assert.equal(loopWatch.alertLine(failing), 'routines 连续失败 4 次：HTTP 500');

  const first = await loopWatch.reportLoopAlert(stale, { env, now });
  assert.equal(first.persisted, true);
  assert.equal(first.entry.message, loopWatch.alertLine(stale));
  assert.equal(first.entry.webhook, undefined, '未配 webhook 不写投递字段');
  await loopWatch.reportLoopAlert(failing, { env, now: now + 1000 });
  const file = JSON.parse(fs.readFileSync(env.LOOP_ALERT_PATH, 'utf8'));
  assert.equal(file.version, 1);
  assert.equal(file.updatedAt, new Date(now + 1000).toISOString());
  assert.deepEqual(file.alerts.map((a) => a.name), ['brief_jobs', 'routines']);
  assert.equal(file.alerts[1].failures, 4);
  assert.equal(file.alerts[1].note, 'HTTP 500');

  // 滚动：上限 2，再记三条 → 只留最新两条
  const capped = { LOOP_ALERT_PATH: path.join(dir, 'capped.json'), LOOP_ALERT_MAX: '2' };
  for (const name of ['brief_jobs', 'routines', 'tck_pregen']) {
    await loopWatch.reportLoopAlert({ name, status: 'stale', ageMin: 30, staleAfterMin: 20 }, { env: capped, now: now + 2000 });
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(capped.LOOP_ALERT_PATH, 'utf8')).alerts.map((a) => a.name), ['routines', 'tck_pregen']);

  // 坏路径不抛（父级是文件）
  const blocker = path.join(dir, 'not-a-dir');
  fs.writeFileSync(blocker, 'x');
  const bad = await loopWatch.reportLoopAlert(stale, { env: { LOOP_ALERT_PATH: path.join(blocker, 'alerts.json') }, now });
  assert.equal(bad.persisted, false);
  assert.equal(bad.entry.name, 'brief_jobs');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('告警 webhook：POST 文本；失败/超时记进条目但不抛；未配置不发', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-hook-'));
  const env = { LOOP_ALERT_PATH: path.join(dir, 'hook.json'), LOOP_ALERT_WEBHOOK: 'https://hooks.example.test/loop' };
  const stale = { name: 'brief_jobs', status: 'stale', ageMin: 30, staleAfterMin: 20 };
  const now = at(11, 0);
  const calls = [];
  const okFetch = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 202 }; };
  const result = await loopWatch.reportLoopAlert(stale, { env, now, fetchImpl: okFetch });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, env.LOOP_ALERT_WEBHOOK);
  assert.equal(calls[0].init.method, 'POST');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.source, 'today-loop-watch');
  assert.equal(body.text, '[loop-watch] ' + loopWatch.alertLine(stale));
  assert.equal(body.alert.name, 'brief_jobs');
  assert.deepEqual(result.entry.webhook, { configured: true, ok: true, status: 202 });
  assert.deepEqual(JSON.parse(fs.readFileSync(env.LOOP_ALERT_PATH, 'utf8')).alerts[0].webhook, { configured: true, ok: true, status: 202 });

  const failEnv = { ...env, LOOP_ALERT_PATH: path.join(dir, 'hook-fail.json') };
  const failed = await loopWatch.reportLoopAlert(stale, { env: failEnv, now, fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); } });
  assert.equal(failed.entry.webhook.ok, false);
  assert.match(failed.entry.webhook.error, /ECONNREFUSED/);
  assert.equal(JSON.parse(fs.readFileSync(failEnv.LOOP_ALERT_PATH, 'utf8')).alerts[0].webhook.ok, false);

  const timeoutEnv = { ...env, LOOP_ALERT_PATH: path.join(dir, 'hook-timeout.json') };
  const slowFetch = (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  // 超时定时器在实现里是 unref 的（不拖住进程退出）；Linux 上事件循环会因此提前判定「没事可做」→ 测试挂起被取消。
  // 测试期间挂一个普通定时器保活（cc 12-11 跨平台修复，同 OCR 超时测试的处理）。
  const keepAlive = setInterval(() => {}, 1000);
  const timedOut = await loopWatch.reportLoopAlert(stale, { env: timeoutEnv, now, fetchImpl: slowFetch, timeoutMs: 20 }).finally(() => clearInterval(keepAlive));
  assert.equal(timedOut.entry.webhook.error, 'timeout');

  const off = await loopWatch.reportLoopAlert(stale, { env: { LOOP_ALERT_PATH: path.join(dir, 'hook-off.json') }, now });
  assert.equal(off.delivery.configured, false);
  assert.equal(off.entry.webhook, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('停用回路：retireLoop 删台账（stale→never）、幂等、未知拒绝、dry-run 不写；脚本可跑', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-retire-'));
  const hb = path.join(dir, 'hb.json');
  const env = { LOOP_HEARTBEAT_PATH: hb };
  beatLoop('brief_jobs', { ok: true, now: at(10, 0), env });
  beatLoop('routines', { ok: true, now: at(10, 0), env });
  assert.equal(loopSnapshot({ now: at(10, 30), env }).find((x) => x.name === 'brief_jobs').status, 'stale');

  const dry = loopWatch.retireLoop('brief_jobs', { env, dryRun: true });
  assert.equal(dry.retired, true);
  assert.equal(dry.dryRun, true);
  assert.ok(JSON.parse(fs.readFileSync(hb, 'utf8')).loops.brief_jobs, 'dry-run 不写盘');

  const result = loopWatch.retireLoop('brief_jobs', { env });
  assert.equal(result.ok, true);
  assert.equal(result.retired, true);
  assert.deepEqual(result.remaining, ['routines']);
  assert.equal(loopSnapshot({ env }).find((x) => x.name === 'brief_jobs').status, 'never', '删掉后是 never，不再 stale');
  assert.equal(loopWatch.retireLoop('brief_jobs', { env }).retired, false, '幂等');
  assert.deepEqual(loopWatch.retireLoop('nope_loop', { env }), { ok: false, error: 'unknown-loop' });
  assert.equal(loopWatch.retireLoop('../evil', { env }).ok, false);

  // 运维脚本：--json 只输出一行，退出 0，删掉目标
  beatLoop('brief_jobs', { ok: true, now: at(10, 0), env });
  const script = fileURLToPath(new URL('../../scripts/ops/loop-retire.cjs', import.meta.url));
  const run = spawnSync(process.execPath, [script, 'brief_jobs', '--json'], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    env: { ...process.env, LOOP_HEARTBEAT_PATH: hb, LOOP_ALERT_PATH: path.join(dir, 'alerts.json') },
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  const out = JSON.parse(run.stdout.trim());
  assert.equal(out.ok, true);
  assert.equal(out.retired, true);
  assert.equal(JSON.parse(fs.readFileSync(hb, 'utf8')).loops.brief_jobs, undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('StabilityWatch rejects stale backup and damaged DB, persists checks without repeat alerts', async t=>{
  const {sample}=await import('../../scripts/ops/stability-watch.mjs');
  const {DatabaseSync}=await import('node:sqlite');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'stability-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const env={STORE_DATA_DIR:root};
  const now=Date.now();
  const archive=path.join(root,'tomorrow-backup-000.zip');
  fs.writeFileSync(archive,Buffer.alloc(64));
  fs.utimesSync(archive,new Date(0),new Date(0));
  fs.writeFileSync(path.join(root,'tomorrow.sqlite'),'invalid');
  const db=new DatabaseSync(path.join(root,'app.sqlite'));
  db.exec('CREATE TABLE test(x)');
  db.close();
  const opts={env,backup:root,nightly:'1',runAt:now,now,fetchImpl:async()=>{throw Error('offline');}};
  const row=await sample(opts);
  assert.equal(row.checks.app,true);
  for(const name of ['backup','tomorrow','provider','service','nightly']) assert.equal(row.checks[name],false);
  const count=loopWatch.loopAlertSnapshot({env}).count;
  assert.ok(count>=5);
  await sample({...opts,now:now+1000});
  assert.equal(loopWatch.loopAlertSnapshot({env}).count,count);
  assert.equal(fs.readFileSync(path.join(root,'stability-'+new Date(now).toISOString().slice(0,10)+'.jsonl'),'utf8').trim().split('\n').length,2);
});

test('alert delivery retries transient HTTP once and first acknowledgement wins',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'alert-ack-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const env={STORE_DATA_DIR:root,LOOP_ALERT_WEBHOOK:'https://example.invalid'};
  let calls=0;
  const {entry}=await loopWatch.reportLoopAlert({name:'provider',status:'failing',failures:1,note:'balance'},
    {env,fetchImpl:async()=>++calls===1?{ok:false,status:503}:{ok:true,status:200}});
  assert.equal(calls,2);
  assert.equal(entry.webhook.ok,true);
  assert.equal(loopWatch.ackAlert('missing','admin',env).status,404);
  assert.equal(loopWatch.ackAlert(entry.id,'admin',env,1000).ok,true);
  assert.equal(loopWatch.ackAlert(entry.id,'another',env,2000).ok,true);
  assert.equal(loopWatch.readAlertState(env).alerts[0].ack.ownerId,'admin');
  assert.equal(loopWatch.loopAlertSnapshot({env}).items[0].ack.ownerId,undefined);
});

test('soak report refuses missing windows and preserves 5xx, latency and memory',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'runtime-soak-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {record}=createRequire(import.meta.url)('./runtimeMetrics.cjs');
  const {report}=await import('../../scripts/ops/soak-report.mjs');
  const now=Date.UTC(2026,11,16,10);
  const env={STORE_DATA_DIR:dir};
  record(500,3400,now-60000,env);
  record(200,1,now,env);
  const out=report(dir,24,now);
  assert.equal(out.complete,false);
  assert.equal(out.errors,1);
  assert.equal(out.slow,1);
  assert.ok(out.rssPeak>0);
});

test('soak distinguishes restarts, API rate limits and transient provider failures',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'runtime-counts-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {report}=await import('../../scripts/ops/soak-report.mjs');
  const now=Date.UTC(2026,11,16,10);
  const put=(name,rows)=>fs.writeFileSync(path.join(dir,name+'-2026-12-16.jsonl'),rows.map(row=>JSON.stringify(row)).join('\n'));
  const a={at:now-90000,instance:'a',count:3,limited:1,errors:0,slow:0,rss:100};
  put('api',[a,{...a,instance:'b',limited:0,at:now-30000}]);
  put('stability',[{at:now-60000,checks:{service:true,provider:true,backup:true,nightly:true,tomorrow:true,tomorrowWal:true,app:true,appWal:true,disk:true}}]);
  put('provider',[{at:now-30000,reason:'balance'},{at:now-20000,reason:'ok'}]);
  const stats=report(dir,2/60,now);
  assert.equal(stats.complete,true);
  assert.equal(stats.limited,1);
  assert.equal(stats.restarts,1);
  assert.equal(stats.providerFailureRate,0.5);
  put('api',[{...a,instance:null}]);
  assert.equal(report(dir,2/60,now).complete,false);
});
