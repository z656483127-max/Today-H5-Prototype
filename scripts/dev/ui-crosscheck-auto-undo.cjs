// 用法：生产方式起本地服务（3530），XV_PASS=测试账号密码 [ACC=账号] node 本脚本
const { chromium } = require('playwright'); const B=process.env.XV_BASE||'http://127.0.0.1:3530';const H={'content-type':'application/json','x-requested-with':'fetch',origin:B};
(async()=>{const b=await chromium.launch();const ctx=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'zh-CN'});
await ctx.request.post(B+'/api/auth/login/password',{headers:H,data:{account:process.env.ACC||'beta1',password:process.env.XV_PASS,remember:true}});
const mem=async()=>JSON.stringify((await (await ctx.request.get(B+'/api/tomorrow/memory?scope=global',{headers:H})).json()));
const p=await ctx.newPage(); await p.goto(B+'/tomorrow.html'); await p.waitForTimeout(2500);
for (let i = 0; i < 6; i++) { const ob = p.locator('#onboarding'); if (!(await ob.isVisible().catch(() => false))) break; await ob.getByText(/先逛逛/).first().click().catch(()=>{}); await p.waitForTimeout(500); }
const pet=['豆豆','球球','可乐','奶茶'][Date.now()%4];
await p.fill('#composerInput','我家养了一只柯基，叫'+pet+'，今年三岁'); await p.click('#sendBtn');
const lines=p.locator('#chatBody .msg').last().locator('.mu-line'); await lines.first().waitFor({timeout:60000}).catch(()=>{});
await p.waitForTimeout(2500);
const txt=await lines.allTextContents(); console.log('receipts', JSON.stringify(txt));
console.log('in memory before', (await mem()).includes(pet));
const btns=p.locator('#chatBody .msg').last().locator('.mu-undo'); const n=await btns.count();
for(let i=0;i<n;i++){ await btns.first().click(); await p.waitForTimeout(1500); }
console.log('undo clicked', n, 'in memory after', (await mem()).includes(pet), JSON.stringify(await lines.allTextContents()));
await p.locator('#chatBody .msg').last().screenshot({path:require('os').tmpdir()+'/auto-undo.png'});
await b.close();})();
