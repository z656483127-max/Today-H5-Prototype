// 用法：生产方式起本地服务（3530），XV_PASS=测试账号密码 [ACC=账号] node 本脚本
// 扫一遍各页用户能看到的字：内部编号 / 系统词 / undefined 之类
const { chromium } = require('playwright'); const B=process.env.XV_BASE||'http://127.0.0.1:3530';
const PAT = [/\b(?:fact|plan|run|task|turn|own|mf|at|rel|sup|ex|ib|routine)-[0-9a-f]{6,}/i, /undefined|null\b|NaN|\[object/, /版本 ?v\d|置信|actor|ownerId|operationId|schema|payload|endpoint|API\b|token/i, /未核实|批次流|候选池|规则版|泳道|兜底|用户|事实记忆|版本号/];
(async()=>{const b=await chromium.launch();const ctx=await b.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'zh-CN',timezoneId:'Asia/Shanghai'});
await ctx.request.post(B+'/api/auth/login/password',{headers:{'content-type':'application/json','x-requested-with':'fetch',origin:B},data:{account:process.env.ACC||'chenmo',password:process.env.XV_PASS,remember:true}});
const p=await ctx.newPage(); await p.goto(B+'/tomorrow.html'); await p.waitForTimeout(3000);
for (let i = 0; i < 6; i++) { const ob = p.locator('#onboarding'); if (!(await ob.isVisible().catch(() => false))) break; await ob.getByText(/先逛逛/).first().click().catch(()=>{}); await p.waitForTimeout(500); }
const hits = {};
async function scan(name){ const lines = await p.evaluate(()=>{ const out=[]; const w=document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); while(w.nextNode()){ const n=w.currentNode; const el=n.parentElement; if(!el || !n.nodeValue.trim()) continue; if(el.closest('script,style,[hidden],[aria-hidden="true"]')) continue; const r=el.getBoundingClientRect(); const cs=getComputedStyle(el); if(!r.width||!r.height||cs.display==='none'||cs.visibility==='hidden') continue; out.push(n.nodeValue.trim().slice(0,160)); } return out; });
  for (const l of lines) for (const re of PAT) if (re.test(l)) { (hits[name] = hits[name] || new Set()).add(l); } }
await scan('对话');
for (const t of ['today','tasks','memory','mine']) { await p.click('[data-tab="'+t+'"]'); await p.waitForTimeout(2500); await p.evaluate(()=>document.querySelectorAll('details.v4-more,details#v4DimFold').forEach(d=>d.open=true)); await p.waitForTimeout(800); await scan(t); }
// 抽屉里的子页
const subs = await p.evaluate(()=>[...document.querySelectorAll('.drawer-item[data-dsub]')].map(x=>x.getAttribute('data-dsub')));
for (const s of subs) { await p.evaluate((s)=>{ const b=document.querySelector('.drawer-item[data-dsub="'+s+'"]'); if(b) b.click(); }, s); await p.waitForTimeout(2000); await scan('子页:'+s); await p.evaluate(()=>{ const c=[...document.querySelectorAll('.subpage:not([hidden]) .back-btn')].pop(); if(c) c.click(); }); await p.waitForTimeout(400); }
for (const [k,v] of Object.entries(hits)) console.log('## '+k+'\n  '+[...v].slice(0,12).join('\n  '));
await b.close();})();
