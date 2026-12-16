const { chromium } = require('playwright');
(async()=>{
 const B='http://127.0.0.1:3836'; const b=await chromium.launch({headless:true}); const c=await b.newContext({viewport:{width:390,height:844},locale:'zh-CN',timezoneId:'Asia/Shanghai'}); const p=await c.newPage();
 await p.goto(B+'/user-login.html',{waitUntil:'domcontentloaded'}); await p.waitForTimeout(800);
 await p.fill('#accountInput','beta05'); await p.fill('#passwordInput',(process.env.BETA05_PASSWORD || '')); await p.click('#loginPwdBtn'); await p.waitForURL(/tomorrow\.html/,{timeout:30000}); await p.waitForTimeout(1300);
 if(await p.locator('#onboarding').evaluate(el=>!el.hidden).catch(()=>false)){ try{await p.locator('#obSkipAll').click({timeout:1500,position:{x:10,y:16}});}catch(e){await p.evaluate(()=>{const x=document.querySelector('#obSkipAll');if(x)x.click();});} await p.waitForTimeout(900); }
 await p.locator('.tabbar [data-tab="today"]').click({timeout:5000}); await p.waitForTimeout(5000);
 console.log('heroDate:', await p.locator('#heroDate').innerText().catch(()=>''));
 console.log('heroLede:', await p.locator('#heroLede').innerText().catch(()=>''));
 console.log('brief:', await p.locator('#briefText').innerText().catch(()=>''));
 console.log('slots:', await p.locator('#todayBatchesList .tb-slot').count().catch(()=>-1), '| labels:', JSON.stringify(await p.locator('#todayBatchesList .tb-label, #todayBatchesList .tb-count').allInnerTexts().catch(()=>[])));
 console.log('slots0:', (await p.locator('#todayBatchesList .tb-slot').first().innerText().catch(()=>'')).replace(/\s+/g,' ').slice(0,150));
 console.log('above:', (await p.locator('#page-today').innerText().catch(()=>'')).replace(/\n+/g,' | ').slice(0,700));
 await p.locator('.tabbar [data-tab="tasks"]').click({timeout:5000}); await p.waitForTimeout(2500);
 console.log('tasks cards:', await p.locator('#taskList .task-card').count().catch(()=>-1), '| page text head:', (await p.locator('#page-tasks').innerText().catch(()=>'')).replace(/\n+/g,' | ').slice(0,700));
 await p.locator('.tabbar [data-tab="chat"]').click({timeout:5000}); await p.waitForTimeout(1200);
 await p.locator('#composerInput').fill('今天还有什么安排？'); await p.locator('#sendBtn').click(); await p.waitForTimeout(1000);
 let last=''; for(let i=0;i<40;i++){ await p.waitForTimeout(700); const s=await p.evaluate(()=>{const m=[...document.querySelectorAll('#chatBody .msg:not(.user)')].pop(); const b=document.querySelector('#sendBtn'); return {t:m?m.innerText:'', stop:!!(b&&(b.classList.contains('stop')||/停止/.test(b.getAttribute('aria-label')||'')))};}); if(s.t===last && !s.stop && last){ break;} last=s.t; }
 console.log('probe today-plan reply:', last.replace(/\n+/g,' / ').slice(0,600));
 await p.screenshot({path:'scripts/today-align/e2e/_scratch/r71probe-chat.png'});
 await b.close();
})().catch(e=>{console.error('ERR',e.message);process.exit(1)});
