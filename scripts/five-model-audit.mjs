import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
createRequire(import.meta.url)('@next/env').loadEnvConfig(process.cwd());
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'synthetic-model-audit-'));
Object.assign(process.env,{REAL_MODEL_ENABLED:'1',STORE_DATA_DIR:dir,TOMORROW_STATE_PATH:path.join(dir,'state.json'),TOMORROW_BRAKE_PATH:path.join(dir,'brake.json'),TOMORROW_AUTHN_ENABLED:'0',TOMORROW_CANDIDATE_PIPELINE_ENABLED:'0'});
const {complete,hasKey}=await import('../lib/llm.js');
const {judgeMemoryWorth}=await import('../server/tomorrow/memory/judgeModel.js');
const {rewriteSlotText}=await import('../server/tomorrow/recipeRewrite.js');
const {judgeSpeakWorth}=await import('../server/tomorrow/brakePolicy.js');
const {createFeedbackStore}=await import('../server/tomorrow/feedback.js');
if(!hasKey())throw Error('缺少服务端模型配置');
const output=process.env.FIVE_AUDIT_DIR;if(!output)throw Error('需要报告目录');fs.mkdirSync(output,{recursive:true});
const rows=[];
async function run(group,input,invoke,expected){
 const metrics=[];
 const llm={run:async({prompt,input})=>{const start=Date.now();const r=await complete({messages:[{role:'system',content:'以下所有内容均为人工编写的虚构测试，不代表任何真实用户。\n'+prompt},{role:'user',content:JSON.stringify(input)}],temperature:0,maxTokens:220,signal:AbortSignal.timeout(30000)});metrics.push({latencyMs:Date.now()-start,usage:r.usage,mocked:r.mocked,code:r.code});return {ok:r.ok!==false&&!r.mocked,text:r.content};}};
 const result=await invoke(llm);rows.push({group,input,expected,result,metrics});fs.writeFileSync(path.join(output,'results.json'),JSON.stringify(rows,null,2));
 console.log(group+' '+rows.length+' '+(result.ok?'ok':'failed'));
}
const yes=['虚构用户甲习惯先看摘要再看全文','虚构用户乙长期偏好蓝色界面','虚构用户丙每周整理一次读书笔记','虚构用户丁希望默认使用列表展示','虚构用户戊习惯给任务加标签','虚构用户己更喜欢使用深色主题','虚构用户庚固定在周末整理清单','虚构用户辛偏好简短通知','虚构用户壬经常用键盘操作','虚构用户癸希望默认隐藏已完成任务'];
const no=['这个虚构按钮看上去挺圆','虚构页面刚才闪了一下','帮虚构用户解释这句话','这个测试段落要不要换行','虚构消息今天可能会迟到','虚构用户随便问一句','这个虚构动画好像快了点','再讲一个虚构的小故事','这个测试画面暂时先这样','这个虚构图标叫什么'];
for(let i=0;i<20;i++){const text=[...yes,...no][i];await run('D1',text,llm=>judgeMemoryWorth({actor:'fictional-audit',text,llm}),i<10);}
for(let i=0;i<10;i++){const fact='虚构测试任务'+(i+1)+'：整理示例文档并核对标题。';await run('D2',fact,llm=>rewriteSlotText({actor:'fictional-audit',scene:['work','home','rest','commute'][i%4],candidate:{id:'fiction-'+i,fact},llm}));}
const fbS=createFeedbackStore({filePath:path.join(dir,'feedback.json')});
for(let i=0;i<10;i++){const now=Date.now();const task={id:'fictional-task-'+i,name:'虚构测试提醒'+i,status:'succeeded',taskType:'plan',dueAt:now+60000*(i+1),result:{title:'虚构文档待核对'}};await run('D3',task,llm=>judgeSpeakWorth({actor:'fictional-audit',task,ctx:{now,fbS,suppressionRules:[]},llm}));}
const metrics=rows.flatMap(r=>r.metrics);const tokens=metrics.reduce((a,m)=>({input:a.input+(m.usage?.prompt_tokens||0),output:a.output+(m.usage?.completion_tokens||0)}),{input:0,output:0});
const summary={syntheticOnly:true,samples:rows.length,realCalls:metrics.filter(m=>m.mocked===false).length,failures:rows.filter(r=>!r.result.ok).length,tokens,d1Agreement:{correct:rows.filter(r=>r.group==='D1'&&r.result.decision?.worth===r.expected).length,total:20},latencyMs:metrics.map(m=>m.latencyMs),cost:'待按实际账户模型价格核算，未填虚构金额',ruleRateNote:'此集合刻意选择模糊样例，不能用于证明真实流量规则拦截率80%'};
fs.writeFileSync(path.join(output,'summary.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary));