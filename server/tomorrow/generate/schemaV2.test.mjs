import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {validateCardV2,resolveCardSlots} from './schemaV2.js';import {adaptCardV2,DIALECT_SOURCES} from './dialects.js';import {generateArtifact,readArtifact,contentHash,canonicalJson} from './service.js';
import {generateCards} from '../../../lib/cardgen.js';import {buildBatch} from '../../pipeline/generate.js';import {presentCardContract} from '../presentation/feed.js';
const card=()=>({object:'card',schemaVersion:2,manifestVersion:3,id:'fixture',version:1,kind:'task',name:'Fixture',summary:'Verified text',type:'feed',engines:{abi:'json-card/v2'},sizes:['fill-auto'],defaultSize:'fill-auto',defaultState:{},locale:{default:'zh-Hans',supported:['zh-Hans']},surface:{variant:'default'},sections:[{role:'body',children:[{id:'text',type:'text',text:'hello'}]}],actions:[],slots:{actions:{defaultValue:[]},updatedAt:{defaultValue:null}},evidence:{basis:[],uncertainty:{recorded:false,items:[]},sources:[]},unknown:[]});
const fill={id:'reply',label:'Reply',action:'chat.composer.fill',payload:{text:'full body, not button label'},variant:'primary',color:'sky'};
const withNode=n=>{const c=card();c.sections[0].children=[n];return c;};
const nested=levels=>{let n={id:'leaf',type:'text',text:'x'};for(let i=levels-1;i>=0;i--)n={id:'c'+i,type:'container',layout:'col',gap:0,children:[n]};return n;};
test('contract1 five explicit dialects unify real source shapes without invented quantities',()=>{
 assert.equal(Object.keys(DIALECT_SOURCES).length,6);
 // cards/v1：真实 CardSchema 五 kind 形状；chat.fill 字符串 payload→{text}；旧 dismiss 不进三动作；time 只进 displayTime。
 const legacy={kind:'weather',title:'天气',subtitle:'来源：RSS',body:[{type:'kv',items:[{k:'当前',v:'9°C'}]},{type:'timeline',items:[{time:'下午三点',text:'会议'}]}],actions:[{id:'a1',label:'安排',action:'chat.fill',payload:'帮我看看',variant:'ghost'},{id:'a2',label:'忽略',action:'card.dismiss'}]};
 const a=adaptCardV2(legacy,{dialect:'cards/v1',kind:'weather',cardId:'card-weather'});assert.equal(a.ok,true,JSON.stringify(a));
 assert.equal(a.card.actions[0].action,'chat.composer.fill');assert.equal(a.card.actions[0].payload.text,'帮我看看');assert.equal(a.card.actions[0].variant,'secondary');
 assert.deepEqual(a.card.migration.feedbackActions,[{id:'a2',action:'not-interested'}]);
 assert.equal(a.card.sections[1].children[1].items[0].at,null);assert.equal(a.card.sections[1].children[1].items[0].displayTime,'下午三点');
 assert.ok(a.card.unknown.some(x=>x.endsWith('.items.0.at')),JSON.stringify(a.card.unknown));
 // 规范化存储卡（含 id/meta/feedback 信封）也按显式方言迁移，信封不冒充卡片证据。
 const stored={...legacy,id:'card_x',meta:{source:'static',generatedAt:'2026-12-04T00:00:00Z',batchId:'b1',debug:false},feedback:null};
 const s=adaptCardV2(stored,{dialect:'cards/v1',kind:'weather'});assert.equal(s.ok,true,JSON.stringify(s));assert.ok(s.card.migration.notes.includes('source_envelope_not_migrated'));
 // custom 不猜成 insight：无分类kind待确认；有分类kind才采用并记录。
 assert.equal(adaptCardV2({kind:'custom',title:'T',body:[{type:'text',text:'x'}]},{dialect:'cards/v1'}).message,'custom_pending_confirmation');
 const custom=adaptCardV2({kind:'custom',title:'T',body:[{type:'text',text:'x'}]},{dialect:'cards/v1',kind:'insight',cardId:'custom-1'});assert.equal(custom.ok,true,JSON.stringify(custom));assert.ok(custom.card.migration.notes.includes('custom_mapped_by_classification'));
 // 缺身份证据不发明 id。
 assert.equal(adaptCardV2(legacy,{dialect:'cards/v1',kind:'weather'}).message,'card_identity_required');
 // cardgen/v1：九个真实生成器逐一出卡；图表明确迁移为 series，callout tone 显式映射。
 const generated=generateCards({count:9,seed:7});
 const adapted=generated.map(c=>adaptCardV2(c,{dialect:'cardgen/v1',kind:c.kind}));for(const r of adapted)assert.equal(r.ok,true,JSON.stringify(r));
 const chartCard=adapted.find(r=>r.card.sections[1].children.some(n=>n.type==='chart')).card;
 const chart=chartCard.sections[1].children.find(n=>n.type==='chart');assert.equal(chart.kind,'bar');assert.equal(chart.series[0].label,'近 8 日');assert.equal(chart.series[0].points.length,8);assert.equal(chart.ariaLabel,'近 8 日');assert.equal(chart.data,undefined);
 assert.ok(chartCard.migration.notes.includes('legacy_chart_to_series'));
 for(const r of adapted)for(const n of r.card.sections[1].children)if(n.type==='callout')assert.ok(['amber','sky'].includes(n.tone),n.tone);
 // generate/v1：数据 grid→table；旧 v1 产物无 id 时必须由调用方给身份，不能补造。
 const v1={object:'card',schemaVersion:1,kind:'news',title:'T',summary:'S',blocks:[{type:'grid',columns:['a'],rows:[['b']]}],actions:[],unknown:[]};
 assert.equal(adaptCardV2(v1,{dialect:'generate/v1',kind:'news'}).message,'card_identity_required');
 const g=adaptCardV2({...v1,id:'gen-v1'},{dialect:'generate/v1',kind:'news'});assert.equal(g.ok,true,JSON.stringify(g));assert.equal(g.card.sections[1].children[0].type,'table');
 // pipeline/v1：真实 buildBatch widget；local_ 假 hash 不进卡片内容，由服务端真实 SHA-384 产物寻址。
 const widget=buildBatch({now:new Date('2026-12-04T08:00:00Z')}).widgets[0];const p=adaptCardV2(widget,{dialect:'pipeline/v1',kind:'brief'});
 assert.equal(p.ok,true,JSON.stringify(p));assert.equal(p.card.id,widget.manifest.id);assert.equal(p.card.slots.actions.defaultValue[0].action,'chat.composer.fill');assert.ok(p.card.migration.notes.includes('local_bundle_hash_not_adopted'));assert.equal(JSON.stringify(p.card).includes(widget.bundle.hash),false);
 // feed/v1：presentCardContract 七要素保持语义，uncertainty.recorded 不丢，动作 enabled 不冒充授权。
 const presented=presentCardContract({id:'task-1',title:'T',brief:{conclusion:'C',evidence:['依据'],uncertaintyRecorded:true,uncertainties:['未知'],source:'来源',freshUntil:'2026-12-05T00:00:00Z'},decision:'give_now',timing:{label:'今天',freshUntil:null},eligible:true,hasLink:true});
 const f=adaptCardV2(presented,{dialect:'feed/v1',kind:'task',actionPayloads:{reply:{text:'好的'},open:{url:'https://example.test/source'}}});assert.equal(f.ok,true,JSON.stringify(f));
 assert.equal(f.card.evidence.uncertainty.recorded,true);assert.deepEqual(f.card.evidence.sources,['来源']);assert.equal(f.card.actions.length,2);assert.equal(f.card.actions[1].action,'web.open');assert.equal(f.card.migration.timing.label,'今天');
 const blocked=presentCardContract({id:'task-2',title:'T',brief:{conclusion:'C',evidence:[],uncertaintyRecorded:false,uncertainties:[],source:'来源'},decision:'hold',timing:null,eligible:false,hasLink:false});
 const b=adaptCardV2(blocked,{dialect:'feed/v1',kind:'task',actionPayloads:{reply:{text:'好的'}}});assert.equal(b.ok,true,JSON.stringify(b));assert.equal(b.card.actions.length,0);assert.ok(b.card.migration.notes.includes('feed_actions_filtered_by_enabled'));
 // 方言混用默认拒绝：timeline 同时 time/at、grid 同时 items/columns/rows、跨方言字段。
 assert.equal(adaptCardV2({kind:'brief',title:'T',body:[{type:'timeline',items:[{time:'下午三点',at:'2026-12-04T10:00:00Z',text:'x'}]}]},{dialect:'cards/v1',kind:'brief',cardId:'m1'}).message,'mixed_timeline_dialect');
 assert.equal(adaptCardV2({kind:'brief',title:'T',body:[{type:'grid',items:[{n:'1',k:'k'}],columns:['a'],rows:[['b']]}]},{dialect:'cardgen/v1',kind:'brief',cardId:'m2'}).message,'mixed_grid_dialect');
 assert.equal(adaptCardV2({kind:'brief',title:'T',blocks:[{type:'grid',items:[]}]},{dialect:'generate/v1',kind:'brief',cardId:'m3'}).message,'grid_dialect_mismatch');
 // progressCompare 不反推原量：ratio 保留，current/total 不得被捏造。
 const pc=adaptCardV2({kind:'brief',title:'T',body:[{type:'progressCompare',items:[{label:'done',ratio:.5,value:'50%'}]}]},{dialect:'cardgen/v1',kind:'brief',cardId:'pc1'});
 assert.equal(pc.ok,true,JSON.stringify(pc));const item=pc.card.sections[1].children[0].items[0];assert.equal(item.ratio,.5);assert.equal(item.value,'50%');assert.equal(item.total,undefined);assert.equal(item.current,undefined);
 assert.equal(adaptCardV2({kind:'brief',title:'T',body:[{type:'progressCompare',items:[{label:'done',ratio:.5,value:'60%'}]}]},{dialect:'cardgen/v1',kind:'brief',cardId:'pc2'}).ok,false);
});
test('contract2 rejects deep/wide/cyclic/unknown nodes, duplicate IDs and out-of-range spans at the frozen limits',()=>{
 assert.equal(validateCardV2(withNode(nested(7))).ok,true);assert.equal(validateCardV2(withNode(nested(8))).ok,false);
 const wide=card();wide.sections[0].children=Array.from({length:256},(_,i)=>({id:'n'+i,type:'text',text:'x'}));assert.equal(validateCardV2(wide).ok,true);
 wide.sections[0].children.push({id:'n256',type:'text',text:'x'});assert.equal(validateCardV2(wide).ok,false);
 const cycle=card();cycle.defaultState.self=cycle;assert.equal(validateCardV2(cycle).ok,false);
 assert.deepEqual(validateCardV2(withNode({id:'x',type:'svg',path:'bad'})).unknownBlocks,['svg']);
 const duplicate=card();duplicate.sections[0].children.push({...duplicate.sections[0].children[0]});assert.equal(validateCardV2(duplicate).ok,false);
 const grid=tracks=>({id:'g',type:'container',layout:'grid',gap:0,tracks,children:[{id:'s',type:'text',text:'x',span:2}]});
 assert.equal(validateCardV2(withNode(grid([{unit:'fr',value:1},{unit:'fr',value:1},{unit:'fr',value:1}]))).ok,true);
 assert.equal(validateCardV2(withNode(grid([{unit:'fr',value:1}]))).ok,false);
 assert.equal(validateCardV2(withNode({id:'r',type:'container',layout:'row',gap:0,children:[{id:'c',type:'text',text:'x',span:1}]})).ok,false);
 assert.equal(validateCardV2(withNode({id:'bad-track',type:'container',layout:'grid',gap:0,tracks:[{unit:'auto',value:1}],children:[{id:'t',type:'text',text:'x'}]})).ok,false);
 for(const over of [{id:'l',type:'list',items:Array.from({length:13},()=> 'x')},{id:'k',type:'kv',items:Array.from({length:17},()=>({k:'a',v:'b'}))},{id:'t',type:'timeline',items:Array.from({length:25},()=>({at:null,text:'x'}))},{id:'x',type:'text',text:'x'.repeat(2001)}])assert.equal(validateCardV2(withNode(over)).ok,false);
});
test('contract3 style allows bounded tokens and rejects code/SVG/raw CSS, unknown properties and reduced-motion overrides',()=>{
 const c=card();c.style={accent:'sky',tone:'teal',theme:'auto',density:'coarse',radius:'lg',spacing:'md',fontSizePx:10,radiusPx:0,gapPx:48,opacity:1,lineHeight:2,letterSpacingEm:-.05,hexColor:'#aabbccdd',hover:{tone:'red',arrowOffsetPx:-2,dividerOpacity:1},transition:{durationMs:300},typography:{fontSizePx:72,lineHeight:1,letterSpacingEm:.2,weight:700,align:'end',clamp:6,italic:true,strike:true,tabular:true}};assert.equal(validateCardV2(c).ok,true,JSON.stringify(validateCardV2(c)));
 const paired=card();paired.style={theme:{light:{foreground:'slate',background:'#ffffff'},dark:{foreground:'#ffffff',background:'slate'}}};assert.equal(validateCardV2(paired).ok,true);
 const surface=card();surface.surface={variant:'gradient',from:'sky',to:'#ffffff',angle:360};assert.equal(validateCardV2(surface).ok,true);
 for(const [style,label] of [[{fontSizePx:9.9},'font-low'],[{fontSizePx:72.1},'font-high'],[{transition:{durationMs:301}},'transition-high'],[{hover:{arrowOffsetPx:2.5}},'hover-high'],[{className:'x'},'class'],[{background:'red'},'unknown-prop'],[{hexColor:'url(javascript:1)'},'url'],[{reducedMotion:true},'reduced-motion-override'],[{theme:{dark:{foreground:'slate',background:'#000',border:'slate'}}},'incomplete-theme']]){const x=card();x.style=style;assert.equal(validateCardV2(x).ok,false,label);}
 const svg=withNode({id:'x',type:'text',text:'x',svg:'<svg><path/></svg>'});assert.equal(validateCardV2(svg).ok,false);
 assert.equal(validateCardV2(withNode({id:'x',type:'text',text:'x',className:'c'})).ok,false);
 assert.equal(validateCardV2(withNode({id:'x',type:'link',label:'bad',url:'javascript:alert(1)'})).ok,false);
 assert.equal(validateCardV2(withNode({id:'x',type:'link',label:'bad',url:'data:text/html;base64,AA'})).ok,false);
 const badSurface=card();badSurface.surface={variant:'gradient',from:'sky',angle:10};assert.equal(validateCardV2(badSurface).ok,false);
 badSurface.surface={variant:'gradient',from:'sky',to:'#fff',angle:10};assert.equal(validateCardV2(badSurface).ok,false);
 const badAction=card();badAction.actions=[{...fill,color:'teal'}];assert.equal(validateCardV2(badAction).ok,false);
 badAction.actions=[{...fill,variant:'ghost'}];assert.equal(validateCardV2(badAction).ok,false);
 const badSizes=card();badSizes.sizes=['fill-auto'];badSizes.defaultSize='2x1';assert.equal(validateCardV2(badSizes).ok,false);
});
test('contract4 actions/slots use three explicit names, reject nested mounts and never rewrite the immutable card',()=>{
 const c=card();c.actions=[fill];c.slots.actions.defaultValue=[fill];c.slots.updatedAt.defaultValue={timestamp:'2026-12-04T10:00:00Z',label:'source time'};const before=canonicalJson(c);
 const r=resolveCardSlots(c,{actions:[],updatedAt:null});assert.equal(r.ok,true);assert.deepEqual(r.resolvedSlots,{actions:[],updatedAt:null});assert.equal(canonicalJson(c),before);
 assert.deepEqual(resolveCardSlots(c,{actions:null}).resolvedSlots.actions,[]);
 const fallback=resolveCardSlots(c,{updatedAt:null});assert.deepEqual(fallback.resolvedSlots.actions,structuredClone([fill]));assert.equal(fallback.resolvedSlots.updatedAt,null);
 assert.equal(resolveCardSlots(c,{actions:[{...fill,action:'unknown'}]}).ok,false);
 assert.equal(resolveCardSlots(c,{unknownSlot:[]}).ok,false);
 assert.equal(resolveCardSlots(c,{actions:[{...fill,payload:{text:'x',send:true}}]}).ok,false);
 const twice=resolveCardSlots(c,{actions:[fill]});assert.deepEqual(twice,resolveCardSlots(c,{actions:[fill]}));assert.equal(canonicalJson(c),before);
 const connector={...fill,action:'connector.navigate',payload:{connectorId:'health'}};const x=card();x.actions=[connector];assert.equal(validateCardV2(x).ok,false);assert.equal(validateCardV2(x,{connectorIds:['health']}).ok,true);
 const y=card();y.actions=[{...fill,action:'card.dismiss'}];assert.equal(validateCardV2(y).ok,false);
 const icon={...fill};const withRefs=(mount,extra={})=>{const z=card();z.actions=[icon];z.sections[0].children=[{id:'a',type:'text',text:'x',actionRefs:[{id:'reply',mount,...extra}]}];return z;};
 assert.equal(validateCardV2(withRefs('footer')).ok,true);assert.equal(validateCardV2(withRefs('inline')).ok,true);assert.equal(validateCardV2(withRefs('text')).ok,false);assert.equal(validateCardV2(withRefs('icon')).ok,false);assert.equal(validateCardV2(withRefs('icon',{ariaLabel:'回复'})).ok,true);
 const duplicate=card();duplicate.actions=[fill];duplicate.sections[0].children=[{id:'a',type:'text',text:'x',actionRefs:[{id:'reply',mount:'inline'}]},{id:'b',type:'text',text:'x',actionRefs:[{id:'reply',mount:'footer'}]}];assert.equal(validateCardV2(duplicate).ok,false);
 const nestedMount=card();nestedMount.actions=[fill];nestedMount.sections[0].children=[{id:'outer',type:'container',layout:'col',gap:0,actionRefs:[{id:'reply',mount:'inline'}],children:[{id:'inner',type:'text',text:'x',actionRefs:[{id:'reply',mount:'footer'}]}]}];assert.equal(validateCardV2(nestedMount).ok,false);
 const slotConflict=card();slotConflict.actions=[fill];slotConflict.slots.actions.defaultValue=[{...fill,label:'different'}];assert.equal(validateCardV2(slotConflict).ok,false);
 const dupAction=card();dupAction.actions=[fill,{...fill}];assert.equal(validateCardV2(dupAction).ok,false);
});
test('contract5 feedback declarations stay bounded and cannot execute or forge owner/threshold authority',()=>{
 const c=card();c.feedback={adjustMaxLength:2000,adjustSuggestions:['keep_following','show_first'],reportTypes:['inaccurate','duplicate']};assert.equal(validateCardV2(c).ok,true);
 for(const feedback of [{reportTypes:['change_threshold']},{adjustSuggestions:['ignore_rules']},{adjustMaxLength:1999},{thresholdChanged:true}]){const x=card();x.feedback=feedback;assert.equal(validateCardV2(x).ok,false,JSON.stringify(feedback));}
 const forged=card();forged.owner='other';assert.equal(validateCardV2(forged).ok,false);
 const claimed=card();claimed.feedback={adjustMaxLength:2000,adjustSuggestions:[],reportTypes:[],thresholdChanged:true};assert.equal(validateCardV2(claimed).ok,false);
 const old=adaptCardV2({id:'dismiss-card',kind:'task',title:'T',body:[{type:'text',text:'x'}],actions:[{id:'dismiss',label:'hide',action:'card.dismiss'}]},{dialect:'cards/v1'});
 assert.equal(old.ok,true);assert.equal(old.card.actions.length,0);assert.equal(old.card.migration.feedbackActions[0].action,'not-interested');assert.equal(Object.hasOwn(old.card.migration.feedbackActions[0],'payload'),false);
 const forgedFeedback=card();forgedFeedback.migration={dialect:'cards/v1',notes:[],feedbackActions:[{id:'x',action:'useful'}],sourceVersion:null};assert.equal(validateCardV2(forgedFeedback).ok,false);
});
test('contract6 dual switches preserve v1, write canonical v2 artifacts only, and keep host slots outside the immutable hash',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'schema-v2-'));try{
 const input={owner:'u1',source:'generate.card',turnId:null,nowMs:1,labels:{kind:'task'},dialect:'card/v2',payload:card()};
 assert.deepEqual(await generateArtifact(new Proxy({},{get(){throw Error('input read');}}),{env:{CARD_SCHEMA_V2:'1'},root}),{enabled:false});
 assert.equal((await generateArtifact(input,{env:{GENERATE_BYPASS:'1'},root})).code,'card_v2.disabled');
 const a=await generateArtifact(input,{env:{GENERATE_BYPASS:'1',CARD_SCHEMA_V2:'1'},root});assert.equal(a.ok,true,JSON.stringify(a));
 assert.equal(a.meta.mime,'application/json');assert.equal(a.meta.filename,'card-v2.json');assert.equal(a.meta.schemaVersion,2);
 const b=await generateArtifact({...input,payload:JSON.parse(JSON.stringify(input.payload))},{env:{GENERATE_BYPASS:'1',CARD_SCHEMA_V2:'1'},root});assert.equal(b.artifact.hash,a.artifact.hash);assert.equal(b.alreadyExists,true);
 const stored=readArtifact('u1',a.artifact.hash,{root});const storedCard=JSON.parse(stored.buffer);
 for(const key of ['object','schemaVersion','manifestVersion','id','version','kind','sections','actions','slots','evidence'])assert.ok(Object.hasOwn(storedCard,key),key);
 assert.equal(contentHash(stored.buffer),a.artifact.hash);assert.equal(readArtifact('u2',a.artifact.hash,{root}).ok,false);
 const slots=resolveCardSlots(storedCard,{actions:[fill]});assert.equal(slots.ok,true);assert.equal(readArtifact('u1',a.artifact.hash,{root}).buffer.equals(stored.buffer),true);
 // 校验失败零写入：不创建 owner 目录、不落半张成功卡。
 const failedRoot=path.join(os.tmpdir(),'schema-v2-fail-'+process.pid+'-'+Date.now());
 assert.equal((await generateArtifact({...input,payload:withNode({id:'bad',type:'svg',path:'x'})},{env:{GENERATE_BYPASS:'1',CARD_SCHEMA_V2:'1'},root:failedRoot})).ok,false);assert.equal(fs.existsSync(failedRoot),false);
 // kind 不默认：分类与卡片 kind 不一致、以及非法 kind 都拒绝。
 assert.equal((await generateArtifact({...input,labels:{kind:'unknown'}},{env:{GENERATE_BYPASS:'1',CARD_SCHEMA_V2:'1'},root})).ok,false);
 const badKind=card();badKind.kind='finance';assert.equal((await generateArtifact({...input,payload:badKind},{env:{GENERATE_BYPASS:'1',CARD_SCHEMA_V2:'1'},root})).ok,false);
 // 开关开启时 v1 载荷必须显式声明方言：无方言不静默回退 v1，显式 generate/v1 才产出五层卡。
 assert.equal((await generateArtifact({...input,dialect:undefined,payload:{object:'card',schemaVersion:1,kind:'task',title:'T',summary:'S',blocks:[{type:'text',text:'x'}],actions:[],unknown:[]}},{env:{GENERATE_BYPASS:'1',CARD_SCHEMA_V2:'1'},root})).code,'card_v2.dialect_invalid');
 const migrated=await generateArtifact({...input,dialect:'generate/v1',payload:{object:'card',schemaVersion:1,id:'legacy-id',kind:'task',title:'T',summary:'S',blocks:[{type:'text',text:'x'}],actions:[],unknown:[]}},{env:{GENERATE_BYPASS:'1',CARD_SCHEMA_V2:'1'},root});
 assert.equal(migrated.ok,true,JSON.stringify(migrated));assert.equal(JSON.parse(readArtifact('u1',migrated.artifact.hash,{root}).buffer).schemaVersion,2);
 // v2 卡片不能与文档格式同时声明，避免 v1 渲染路径静默接收 v2 输入。
 assert.equal((await generateArtifact({...input,format:'pdf'},{env:{GENERATE_BYPASS:'1',CARD_SCHEMA_V2:'1'},root})).code,'card_v2.format_conflict');
 // 关态 v1 旧链行为保持：v1 载荷仍按 schemaVersion:1 落盘。
 const legacy=await generateArtifact({...input,dialect:undefined,payload:{title:'T',summary:'S',blocks:[{type:'text',text:'x'}]}},{env:{GENERATE_BYPASS:'1'},root});assert.equal(legacy.ok,true);assert.equal(JSON.parse(readArtifact('u1',legacy.artifact.hash,{root}).buffer).schemaVersion,1);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
