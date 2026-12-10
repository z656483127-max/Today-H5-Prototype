// 底座第一期回放（cc 2026-12-10）：50 句覆盖建/改/取消/完成任务、天气、新闻、联网、文档/PPT/PDF/网页、后台调研、问答卡、记忆、闲聊、对外动作。
// 用法：服务起在 3530，分别在 TOMORROW_RUNTIME_V1 关/开时跑 `node scripts/dev/runtime-replay.cjs off|on`，对比两份结果的工具选择。
// 密码走 XV_PASS（不进仓库）。
// 回放：同一批句子，各开新旁聊发一次，记录本轮调用的工具、是否出错
const { chromium } = require('playwright'); const B='http://127.0.0.1:3530', fs=require('fs');
const H={'content-type':'application/json','x-requested-with':'fetch',origin:B};
const P=['明天下午三点提醒我给客户打电话','我今天的任务有哪些','把给客户打电话那个改到后天上午十点','给客户打电话那个取消吧','杭州明天天气怎么样','最近有什么科技新闻','帮我生成一份 Word 文档：本周工作周报','做个可视化页面对比温泉和滑雪','我之前说过女儿学什么乐器来着','帮我调研一下杭州亲子游景点','今天好累啊','药吃了','帮我做个Excel表格，列一下下周要做的事','我对花生过敏，记住','问我几个问题帮我规划周末','周五晚上七点提醒我和老同学吃饭','每周一早上九点提醒我写周报','把明天的会议改到下午四点','我那个报销的任务做完了','帮我把买牛奶那个删了','北京后天会下雨吗','今天A股怎么样','帮我查一下最新的iPhone价格','把这周的进展做成PDF','做一份季度报告的PPT，5页左右','生成一张下周安排的时间线网页','帮我写一份请假申请','女儿钢琴八级是哪天','我老婆喜欢什么花','我上次让你提醒我什么来着','帮我对比一下三家杭州亲子酒店','后台查一下上海迪士尼最近的票价','刚才那个调研进行到哪了','把调研停了吧','我今天心情不太好','你觉得我该不该换工作','给我讲个笑话','我住在杭州西湖区','以后别给我推荐健身的东西','记住：我老婆叫王丽','我儿子今年八岁','你能帮我做什么','早上好','帮我规划一下下周的工作，问我几个问题','明天要交报告','这周末带孩子去哪玩','我刚把药吃了','帮我订明天的机票','发个消息给王丽说我晚点到','帮我整理一下这周的会议纪要'];
(async()=>{const b=await chromium.launch(); const ctx=await b.newContext();
await ctx.request.post(B+'/api/auth/login/password',{headers:H,data:{account:'chenmo',password:process.env.XV_PASS,remember:true}});
const out=[]; const tag=process.argv[2];
for (const [i,t] of P.entries()) { const s=await (await ctx.request.post(B+'/api/chat',{headers:H,data:{text:t,noTools:false,conversationId:'rp'+tag+i+Date.now().toString(36),turnId:'t'+Date.now().toString(36)},timeout:240000})).text();
  const tools=[...s.matchAll(/event: tool\.started\ndata: \{"tool":"([a-z_]+)"/g)].map(m=>m[1]); const inv=[...s.matchAll(/event: capability\.invoked\ndata: (\{[^\n]*\})/g)].map(m=>{const j=JSON.parse(m[1]);return j.name+':'+(j.ok?'ok':j.code)});
  const failed=/event: turn\.failed/.test(s); out.push({t,tools,inv,failed}); console.log(tag,i,t.slice(0,14),'|',tools.join(','),'|',inv.join(','),failed?'FAILED':''); }
fs.writeFileSync((process.env.REPLAY_OUT||'.')+'/replay-'+tag+'.json',JSON.stringify(out));
await b.close();})();
