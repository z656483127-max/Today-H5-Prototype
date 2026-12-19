// Production build, synthetic actor, ephemeral port and storage. Never accepts a deployment URL.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createECDH, randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

for (const file of ['.env','.env.local','.env.production','.env.production.local']) {
  assert.ok(!existsSync(file),'Run only from a clean checkout without environment files');
}
const host = '127.0.0.1';
const probe = createServer().listen(0, host);
await once(probe, 'listening');
const port = probe.address().port;
probe.close();
await once(probe, 'close');
const base = 'http://' + host + ':' + port;
const data = await mkdtemp(join(tmpdir(), 'tm-mobile-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(PATH|HOME|SYSTEMROOT|TEMP|TMP|USERPROFILE|WINDIR|COMSPEC)$/i.test(k)));
const vapid = createECDH('prime256v1');
vapid.generateKeys();
// P-256 标量可能省略前导零，VAPID 需要固定 32 字节。
const scalar = vapid.getPrivateKey();
const privateBytes = Buffer.concat([Buffer.alloc(32 - scalar.length), scalar]);
Object.assign(env,{BOOTSTRAP_ADMIN_USERNAME:'mfasmoke',STORE_BACKEND:'sqlite',TOMORROW_MFA_KEY:randomBytes(32).toString('hex'),TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK:'1',TOMORROW_AUTHN_ORIGIN:base,TOMORROW_AUTHN_SESSION_CHECK_BASE:base,TOMORROW_AUTHN_DB:join(data,'auth.sqlite'),STORE_DATA_DIR:data,TOMORROW_AUTHN_ENABLED:'1'});

const {provisionAccount}=await import('../../../server/tomorrow/authn/index.js');
const {totp}=await import('../../../server/tomorrow/authn/mfa.js');
const {registerWorkArtifact}=await import('../../../server/tomorrow/workArtifactStore.js');
const user={username:'mfasmoke',password:randomBytes(18).toString('hex')};
const owner=await provisionAccount(user,{env});
assert.equal(owner.ok,true);
for (const account of [owner.ownerId,'own-other']) {
  assert.equal(registerWorkArtifact({owner:account,hash:randomBytes(32).toString('hex'),requestKey:'gate',title:'test',createdAt:new Date().toISOString()},{env}).ok,true);
}
const child = spawn(process.execPath, ['server-3803.js'], {
  stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, NODE_ENV: 'production', BIND_HOST: host,
    PORT: String(port), STORE_DATA_DIR: data, SCHEDULER_ENABLED: '0',
    TOMORROW_AUTHN_ENABLED: '1', TOMORROW_DEMO_SESSION: '0', REAL_MODEL_ENABLED: '0',
    PUSH_VAPID_PUBLIC: vapid.getPublicKey().toString('base64url'),
    PUSH_VAPID_PRIVATE: privateBytes.toString('base64url'),
    P5_SESSION_SECRET: randomBytes(32).toString('hex') },
});
let browser; const slog=[]; const T0=Date.now(); const ts=()=>((Date.now()-T0)/1000).toFixed(2); child.stdout.on('data',d=>slog.push(ts()+' OUT '+String(d).trim().slice(0,300))); child.stderr.on('data',d=>slog.push(ts()+' ERR '+String(d).trim().slice(0,300)));
try {
  for (let n = 0; n < 60; n++) {
    assert.equal(child.exitCode, null, 'isolated instance stopped');
    if (await fetch(base + '/api/health', {signal: AbortSignal.timeout(1500)}).then(r => r.ok, () => false)) { console.log('health-ok-iter', n); break; }
    await wait(500);
  }
  console.log('health-ready-at',ts());
  const {chromium,devices}=await import('@playwright/test');
  console.log('launch-at',ts());
  browser=await chromium.launch(process.argv.includes('--system-chromium') ? {executablePath:'/usr/bin/chromium'} : {});
  console.log('launched-at',ts());
  let phase='admin-login';
  const pageErrors=[];
  try {
  const ctx=await browser.newContext({...devices['iPhone 13']});
  const page=await ctx.newPage();
  page.setDefaultTimeout(14000);
  page.on('pageerror',e=>pageErrors.push(e.name)); const net=[]; page.on('request',r=>net.push(ts()+' > '+r.method()+' '+r.url())); page.on('response',r=>{net.push(ts()+' < '+r.status()+' '+r.url()+' '+(r.headers().location||'')); if(r.url().includes('/authn/login')) r.json().then(j=>net.push(ts()+' login-body ok='+j.ok+' code='+(j.code||j.error?.code||'')),()=>{});}); page.on('requestfailed',r=>net.push(ts()+' X '+r.url()+' '+r.failure()?.errorText)); page.on('framenavigated',f=>{if(f===page.mainFrame()) net.push(ts()+' NAV '+f.url());}); globalThis.__net=net; globalThis.__page=page;
  await page.goto(base+'/login?next=/admin/config');
  await page.fill('input[name=username]',user.username);
  await page.fill('input[name=password]',user.password);
  await page.click('#auth-login button');
  await page.waitForURL(url=>url.pathname==='/admin/config');
  await page.locator('#mfa-bind').waitFor({state:'attached'});
  phase='activity'; net.push(ts()+' PHASE activity');
  const summary=await ctx.request.get(base+'/api/tomorrow/memory/about-me');
  console.log('activity status',summary.status());
  assert.equal(summary.status(),200);
  const activity=await summary.json();
  console.log('activity count',activity.items?.length);
  assert.equal(activity.items.length,1);
  assert.equal(activity.items[0].kind,'file_created');
  phase='retired-entry'; net.push(ts()+' PHASE retired-entry');
  const legacy=await ctx.request.get(base+'/authenticated-muse?tab=tasks&next=invalid',{maxRedirects:0});
  assert.equal(legacy.status(),307);
  assert.equal(legacy.headers().location,'/tomorrow.html?tab=tasks');
  phase='enrollment'; net.push(ts()+' PHASE enrollment');
  await page.locator('details:has(#mfa-bind) summary').click();
  await page.fill('#mfa-password',user.password);
  await page.click('#mfa-bind');
  await page.waitForFunction(()=>document.querySelector('#mfa-private').textContent.length===32);
  const seed=await page.locator('#mfa-private').innerText();
  const bits=[...seed].map(c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
  const key=Buffer.from(bits.match(/.{8}/g).map(b=>parseInt(b,2)));
  await page.fill('#mfa-code',totp(key,Math.floor(Date.now()/30000)));
  await page.click('#mfa-bind');
  await page.waitForFunction(()=>document.querySelector('#mfa-status').textContent.includes('已绑定'));
  const recovery=(await page.locator('#mfa-private').innerText()).split(/\s+/);
  assert.equal(recovery.length,8);
  await page.click('#mfa-clear');
  assert.equal((await page.locator('#mfa-private').innerText()).length,0);
  phase='step-up'; net.push(ts()+' PHASE step-up');
  const attempt = async mfaCode => (await ctx.request.post(base+'/api/admin/config',{
    headers:{'X-Requested-With':'fetch'},data:{mfaCode}
  })).status();
  assert.equal(await attempt(''),403);
  assert.equal(await attempt(recovery[1]),400);
  assert.equal(await attempt(recovery[1]),403);
  phase='mobile-login'; net.push(ts()+' PHASE mobile-login');
  const second=await browser.newPage({...devices['iPhone 13']});
  second.setDefaultTimeout(15000);
  second.on('pageerror',e=>pageErrors.push(e.name));
  await second.goto(base+'/user-login.html');
  await second.fill('#accountInput',user.username);
  await second.fill('#passwordInput',user.password);
  await second.click('#loginPwdBtn');
  await second.fill('#factorCode',recovery[0]);
  await second.click('#loginPwdBtn');
  await second.waitForURL('**/tomorrow.html*');
  phase='management'; net.push(ts()+' PHASE management');
  let demoRequests=0;
  second.on('request',r=>{if(new URL(r.url()).pathname==='/api/tomorrow/session') demoRequests++;});
  await Promise.all([second.waitForResponse(r=>new URL(r.url()).pathname==='/api/tomorrow/preferences'),second.goto(base+'/manage.html')]);
  assert.equal(demoRequests,0);
  assert.deepEqual(pageErrors,[]);
  console.log('TIMELINE'); console.log(net.join('\n')); console.log(slog.join('\n'));
  console.log('PASS mobile MFA, activity, management and old bookmark');
  } catch (e) {
    console.log('FAILED phase',phase,'at',ts(),String(e.message).split('\n')[0]);
    console.log((globalThis.__net||[]).join('\n'));
    try{console.log('status text:',await globalThis.__page.locator('#auth-status').textContent({timeout:1000}),'url',globalThis.__page.url());}catch{}
    console.log(slog.join('\n'));
    // Playwright call traces may include sensitive form data.
    throw new Error('Isolated account check failed at '+phase);
  }
} finally {
  await browser?.close();
  if (child.exitCode === null && !child.signalCode) {
    const exited = once(child,'exit');
    child.kill('SIGKILL');
    await exited;
  }
  await rm(data, {recursive:true,force:true,maxRetries:3});
}
