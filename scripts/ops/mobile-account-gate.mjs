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

const {provisionAccount}=await import('../../server/tomorrow/authn/index.js');
const {totp}=await import('../../server/tomorrow/authn/mfa.js');
const {registerWorkArtifact}=await import('../../server/tomorrow/workArtifactStore.js');
const user={username:'mfasmoke',password:randomBytes(18).toString('hex')};
const owner=await provisionAccount(user,{env});
assert.equal(owner.ok,true);
for (const account of [owner.ownerId,'own-other']) {
  assert.equal(registerWorkArtifact({owner:account,hash:randomBytes(32).toString('hex'),requestKey:'gate',title:'test',createdAt:new Date().toISOString()},{env}).ok,true);
}
const child = spawn(process.execPath, ['server-3803.js'], {
  stdio: 'ignore', env: { ...env, NODE_ENV: 'production', BIND_HOST: host,
    PORT: String(port), STORE_DATA_DIR: data, SCHEDULER_ENABLED: '0',
    TOMORROW_AUTHN_ENABLED: '1', TOMORROW_DEMO_SESSION: '0', REAL_MODEL_ENABLED: '0',
    PUSH_VAPID_PUBLIC: vapid.getPublicKey().toString('base64url'),
    PUSH_VAPID_PRIVATE: privateBytes.toString('base64url'),
    P5_SESSION_SECRET: randomBytes(32).toString('hex') },
});
// Waits that depend on server work only detect hangs; they are not latency checks. On shared Windows
// runners a synchronous SQLite COMMIT in the login path took up to 2.5 s (bcrypt stayed under 0.5 s),
// blocking the server's event loop, and the same login POST measured 0.3 s to 8.2 s. The former 14 s
// budget turned those stalls into "failed at admin-login".
const SERVER_WAIT_MS = 60000;
let browser;
try {
  let ready = false;
  for (let n = 0; n < 60 && !ready; n++) {
    assert.equal(child.exitCode, null, 'isolated instance stopped');
    ready = await fetch(base + '/api/health', {signal: AbortSignal.timeout(1500)}).then(r => r.ok, () => false);
    if (!ready) await wait(500);
  }
  assert.ok(ready, 'isolated instance never became healthy');
  const {chromium,devices}=await import('@playwright/test');
  browser=await chromium.launch(process.argv.includes('--system-chromium') ? {executablePath:'/usr/bin/chromium'} : {});
  let phase='admin-login';
  const pageErrors=[];
  // Method, path and status only: no query strings, bodies or headers.
  const trail=[];
  const secrets=[];
  const track=page=>page.on('response',r=>{
    const {pathname}=new URL(r.url());
    if (r.request().resourceType()==='document' || pathname.startsWith('/api/')) trail.push(r.request().method()+' '+pathname+' '+r.status());
  });
  try {
  const ctx=await browser.newContext({...devices['iPhone 13']});
  const page=await ctx.newPage();
  page.setDefaultTimeout(SERVER_WAIT_MS);
  page.on('pageerror',e=>pageErrors.push(e.name));
  track(page);
  await page.goto(base+'/login?next=/admin/config');
  await page.fill('input[name=username]',user.username);
  await page.fill('input[name=password]',user.password);
  const [login]=await Promise.all([
    page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/api/tomorrow/authn/login'),
    page.click('#auth-login button'),
  ]);
  // No body read: the page navigates away on success and Chromium drops the body.
  // authn.js only leaves /login when the body says ok:true, which waitForURL then proves.
  assert.equal(login.status(),200);
  await page.waitForURL(url=>url.pathname==='/admin/config');
  await page.locator('#mfa-bind').waitFor({state:'attached'});
  phase='activity';
  const summary=await ctx.request.get(base+'/api/tomorrow/memory/about-me');
  console.log('activity status',summary.status());
  assert.equal(summary.status(),200);
  const activity=await summary.json();
  console.log('activity count',activity.items?.length);
  assert.equal(activity.items.length,1);
  assert.equal(activity.items[0].kind,'file_created');
  phase='retired-entry';
  const legacy=await ctx.request.get(base+'/authenticated-muse?tab=tasks&next=invalid',{maxRedirects:0});
  assert.equal(legacy.status(),307);
  assert.equal(legacy.headers().location,'/tomorrow.html?tab=tasks');
  phase='enrollment';
  await page.locator('details:has(#mfa-bind) summary').click();
  await page.fill('#mfa-password',user.password);
  await page.click('#mfa-bind');
  await page.waitForFunction(()=>document.querySelector('#mfa-private').textContent.length===32);
  const seed=await page.locator('#mfa-private').innerText();
  secrets.push(seed);
  const bits=[...seed].map(c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
  const key=Buffer.from(bits.match(/.{8}/g).map(b=>parseInt(b,2)));
  const code=totp(key,Math.floor(Date.now()/30000));
  secrets.push(code);
  await page.fill('#mfa-code',code);
  await page.click('#mfa-bind');
  await page.waitForFunction(()=>document.querySelector('#mfa-status').textContent.includes('已绑定'));
  const recovery=(await page.locator('#mfa-private').innerText()).split(/\s+/);
  secrets.push(...recovery);
  assert.equal(recovery.length,8);
  await page.click('#mfa-clear');
  assert.equal((await page.locator('#mfa-private').innerText()).length,0);
  phase='step-up';
  const attempt = async mfaCode => (await ctx.request.post(base+'/api/admin/config',{
    headers:{'X-Requested-With':'fetch'},data:{mfaCode}
  })).status();
  assert.equal(await attempt(''),403);
  assert.equal(await attempt(recovery[1]),400);
  assert.equal(await attempt(recovery[1]),403);
  phase='mobile-login';
  const second=await browser.newPage({...devices['iPhone 13']});
  second.setDefaultTimeout(SERVER_WAIT_MS);
  second.on('pageerror',e=>pageErrors.push(e.name));
  track(second);
  await second.goto(base+'/user-login.html');
  await second.fill('#accountInput',user.username);
  await second.fill('#passwordInput',user.password);
  await second.click('#loginPwdBtn');
  await second.fill('#factorCode',recovery[0]);
  await second.click('#loginPwdBtn');
  await second.waitForURL('**/tomorrow.html*');
  phase='management';
  let demoRequests=0;
  second.on('request',r=>{if(new URL(r.url()).pathname==='/api/tomorrow/session') demoRequests++;});
  await Promise.all([second.waitForResponse(r=>new URL(r.url()).pathname==='/api/tomorrow/preferences'),second.goto(base+'/manage.html')]);
  assert.equal(demoRequests,0);
  assert.deepEqual(pageErrors,[]);
  console.log('PASS mobile MFA, activity, management and old bookmark');
  } catch (error) {
    // Playwright call traces may include sensitive form data: keep only the first line, redacted.
    let reason=String(error?.message ?? error).split('\n')[0];
    if (error?.code==='ERR_ASSERTION' && ['number','boolean'].includes(typeof error.actual)) reason+=' actual='+error.actual+' expected='+error.expected;
    for (const secret of [user.password,...secrets]) if (secret) reason=reason.split(secret).join('[redacted]');
    console.error('Isolated account check failed at '+phase+': '+(error?.name ?? 'Error')+': '+reason);
    console.error('Recent responses: '+(trail.slice(-8).join(', ') || 'none'));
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
