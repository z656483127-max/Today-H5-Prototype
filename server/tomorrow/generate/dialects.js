// Explicit versioned adapters, not field-guessing. Source paths are frozen in DIALECT_SOURCES.
import {validateCardV2,assertCardJson} from './schemaV2.js';
export const DIALECT_SOURCES=Object.freeze({'cards/v1':'lib/cards.js','cardgen/v1':'lib/cardgen.js + components/ui.jsx','generate/v1':'server/tomorrow/generate/service.js','pipeline/v1':'server/pipeline/generate.js','feed/v1':'server/tomorrow/presentation/feed.js','card/v2':'CARD-SCHEMA.md'});
const own=(v,k)=>Object.prototype.hasOwnProperty.call(v??{},k);
const clone=v=>structuredClone(v);
const LEGACY_TONES=Object.freeze({warn:'amber',info:'sky',success:'green',error:'red'});
const CHART_KINDS=Object.freeze(['line','bar','donut','gauge','stacked','gantt','sparkline','route','dots']);
const isStr=v=>typeof v==='string';
const isFiniteNumber=v=>typeof v==='number'&&Number.isFinite(v);
const isPlainObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
// Feed producers are in-process objects: omit undefined optional object fields exactly as
// the HTTP JSON envelope does; never coerce non-finite values, array holes or cycles.
function feedWire(value,seen=new Set(),depth=0,budget={nodes:0,bytes:0}){
 if(++budget.nodes>20000)throw Error('feed_nodes');
 if(depth>24)throw Error('feed_depth');
 if(typeof value==='string'){budget.bytes+=Buffer.byteLength(JSON.stringify(value));if(budget.bytes>262144)throw Error('feed_bytes');}
 if(value===null||typeof value!=='object')return value;
 if(seen.has(value))throw Error('feed_cycle');
 if(!Array.isArray(value)&&![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error('feed_non_json_object');
 seen.add(value);
 const out=Array.isArray(value)?Array.from(value,x=>feedWire(x,seen,depth+1,budget)):Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).map(([k,v])=>[k,feedWire(v,seen,depth+1,budget)]));
 seen.delete(value);return out;
}
export function adaptCardV2(value,{dialect,kind,actionPayloads={},...options}={}){
 try{
 if(!own(DIALECT_SOURCES,dialect))throw Error('explicit_dialect_required');if(dialect==='card/v2')return validateCardV2(value,options);
 const wire=dialect==='feed/v1'?feedWire(value):value;assertCardJson(wire);const input=clone(wire);if(!isPlainObject(input))throw Error('invalid_input');
 const permitted={
 'cards/v1':['id','version','kind','title','subtitle','body','actions','meta','feedback'],
 'cardgen/v1':['id','version','kind','title','subtitle','tagLabel','accent','body','actions','meta','feedback','createdAt'],
 'generate/v1':['object','schemaVersion','id','version','kind','title','summary','blocks','actions','unknown'],
 'pipeline/v1':['manifest','bundle','id','order','type','sizes','defaultSize','defaultState','locale','engines','schemaVersion','manifestVersion','version','name','summary','slots'],
 'feed/v1':['version','taskId','elements','decision']};
 if(Object.keys(input).some(k=>!permitted[dialect].includes(k)))throw Error('unsupported_source_field');
 const notes=[],feedbackActions=[];let seq=0;
 const actions=items=>{
 if(items!==undefined&&!Array.isArray(items))throw Error('invalid_actions');
 return (items??[]).map((a,i)=>{
 if(!isPlainObject(a))throw Error('invalid_action');const name=a.action??a.type;if(a.action&&a.type)throw Error('action_dialect_conflict');if(Object.keys(a).some(k=>!['id','label','action','type','payload','variant','color','enabled'].includes(k)))throw Error('unsupported_source_action_field');
 if(name==='card.dismiss'){feedbackActions.push({id:a.id??'dismiss-'+i,action:'not-interested'});notes.push('dismiss_mapped_to_feedback');return null;}
 const mapped=name==='chat.fill'?'chat.composer.fill':name==='open.url'?'web.open':name;
 let payload=a.payload??actionPayloads[a.id];if(typeof payload==='string'&&mapped==='chat.composer.fill')payload={text:payload};if(typeof payload==='string'&&mapped==='web.open')payload={url:payload};if(!payload)throw Error('action_payload_evidence_missing');
 const legacyVariant=['default','ghost'].includes(a.variant);const variant=legacyVariant?'secondary':a.variant??'secondary';if(legacyVariant)notes.push('legacy_variant_to_secondary');
 return {id:a.id??'action-'+i,label:a.label,action:mapped,payload,variant,color:a.color??'sky'};
 }).filter(Boolean);};
 const block=b=>{
 if(!isPlainObject(b))throw Error('invalid_block');const n=clone(b);n.id=n.id??'migrated-'+(++seq);
 if(n.type==='grid'){
 if(own(n,'items')&&(own(n,'columns')||own(n,'rows')))throw Error('mixed_grid_dialect');
 if(own(n,'items')){if(dialect!=='cardgen/v1')throw Error('grid_dialect_mismatch');n.type='container';n.layout='grid';n.gap=12;n.tracks=[{unit:'fr',value:1},{unit:'fr',value:1}];n.children=n.items.map((x,i)=>({id:n.id+'-metric-'+i,type:'statTile',label:x.k,value:x.n}));delete n.items;notes.push('metric_grid_to_container');}
 else {if(dialect!=='generate/v1')throw Error('grid_dialect_mismatch');n.type='table';notes.push('data_grid_to_table');}
 }
 if(n.type==='progressCompare'){if(dialect!=='cardgen/v1')throw Error('progress_dialect_mismatch');n.type='progressGroup';notes.push('precomputed_ratio_preserved');}
 if(dialect==='cardgen/v1'&&n.type==='chart'&&own(n,'data')){
 // 旧 cardgen 图表块 {chart:'bar',data:number[],label} 显式迁到 v2 chart{kind,series,ariaLabel}：
 // 只保留原始有限数值与索引坐标，不补造数据点，不接收 path/CSS/画布指令。
 if(own(n,'kind')||own(n,'series'))throw Error('mixed_chart_dialect');
 const chartKind=n.chart;
 if(!CHART_KINDS.includes(chartKind))throw Error('unsupported_chart_kind');
 if(!Array.isArray(n.data)||n.data.length>1000||n.data.some(y=>!isFiniteNumber(y)))throw Error('legacy_chart_data');
 const label=isStr(n.label)&&n.label?n.label:'data';const series=[{label,points:n.data.map((y,x)=>({x,y}))}];
 delete n.chart;delete n.data;delete n.label;
 n.kind=chartKind;n.series=series;n.ariaLabel=label;notes.push('legacy_chart_to_series');
 }
 if(n.type==='callout'&&dialect==='cardgen/v1'&&isStr(n.tone)&&own(LEGACY_TONES,n.tone)){n.tone=LEGACY_TONES[n.tone];notes.push('legacy_tone_mapped');}
 if(n.type==='timeline'){if(!Array.isArray(n.items))throw Error('timeline_items_required');n.items=n.items.map(x=>{if(own(x,'time')&&own(x,'at'))throw Error('mixed_timeline_dialect');if(own(x,'time')){if(!['cards/v1','cardgen/v1'].includes(dialect))throw Error('time_dialect_mismatch');const {time,...rest}=x;notes.push('relative_time_preserved_unknown');return {...rest,at:null,displayTime:time};}if(!['generate/v1'].includes(dialect))throw Error('at_dialect_mismatch');return x;});}
 return n;
 };
 const baseKind=kind??input.kind;
 if(!baseKind)throw Error('classification_kind_required');
 if(input.kind==='custom'){if(kind===undefined)throw Error('custom_pending_confirmation');notes.push('custom_mapped_by_classification');}
 const cardId=input.id??input.taskId??input.manifest?.id??options.cardId;
 if(!isStr(cardId)||!cardId)throw Error('card_identity_required');
 const base={object:'card',schemaVersion:2,manifestVersion:3,id:cardId,version:1,kind:baseKind,name:input.title??input.name??'',summary:input.summary??input.subtitle??'',type:'feed',engines:{abi:'json-card/v2'},sizes:['fill-auto'],defaultSize:'fill-auto',defaultState:{},locale:{default:'zh-Hans',supported:['zh-Hans']},surface:{variant:'default'},sections:[],actions:[],slots:{actions:{defaultValue:[]},updatedAt:{defaultValue:null}},evidence:{basis:[],uncertainty:{recorded:false,items:[]},sources:[]},unknown:[]};
 if(['cards/v1','cardgen/v1'].includes(dialect)){
 if(!isStr(input.title)||!input.title)throw Error('title_required');if(input.accent!==undefined&&!/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(input.accent))throw Error('unsupported_source_accent');if(input.accent)base.style={hexColor:input.accent};
 if(own(input,'blocks')||own(input,'sections'))throw Error('mixed_card_dialect');if(!Array.isArray(input.body)||!input.body.length)throw Error('body_required');
 if(own(input,'meta')||own(input,'feedback')||own(input,'createdAt')||own(input,'tagLabel'))notes.push('source_envelope_not_migrated');
 base.sections=[{role:'title',children:[{id:'migrated-title',type:'text',text:input.title}]},{role:'body',children:input.body.map(block)}];base.actions=actions(input.actions);
 }else if(dialect==='generate/v1'){
 if(own(input,'body')||own(input,'sections'))throw Error('mixed_card_dialect');if(!Array.isArray(input.blocks)||!input.blocks.length)throw Error('blocks_required');
 base.sections=[{role:'title',children:[{id:'migrated-title',type:'text',text:input.title??''}]},{role:'body',children:input.blocks.map(block)}];base.actions=actions(input.actions);
 }else if(dialect==='pipeline/v1'){
 const m=input.manifest??input;
 if(input.bundle?.hash!==undefined){if(!isStr(input.bundle.hash))throw Error('bundle_hash_invalid');if(/^local_/.test(input.bundle.hash))notes.push('local_bundle_hash_not_adopted');else if(!/^[A-Za-z0-9_-]{64}$/.test(input.bundle.hash))throw Error('fake_bundle_hash');}
 if(!isStr(m.id)||!m.id)throw Error('pipeline_identity_required');
 if(m.schemaVersion!==1||m.manifestVersion!==3||m.engines?.abi!=='v1')throw Error('pipeline_version');
 if(!isStr(m.name)||!isStr(m.summary))throw Error('pipeline_copy_required');
 if(!Array.isArray(m.sizes)||!m.sizes.length||!isStr(m.defaultSize)||!m.sizes.includes(m.defaultSize))throw Error('pipeline_sizes_required');
 base.id=m.id;base.name=m.name;base.summary=m.summary;base.locale=m.locale??base.locale;base.sizes=m.sizes;base.defaultSize=m.defaultSize;
 base.sections=[{role:'body',children:[{id:'migrated-summary',type:'text',text:m.summary}]}];base.slots.actions.defaultValue=actions(m.slots?.actions?.defaultValue);base.slots.updatedAt.defaultValue=m.slots?.updatedAt?.defaultValue??null;
 notes.push('manifest_projection_only_no_compiled_widget_import','source_business_version:'+m.version);
 }else if(dialect==='feed/v1'){
 const e=input.elements;
 if(input.version!==1||!isPlainObject(e))throw Error('feed_version');if(Object.keys(e).some(k=>!['title','conclusion','basis','uncertainty','sources','timing','actions'].includes(k)))throw Error('unsupported_feed_element');
 if(!isStr(e.title)||!isStr(e.conclusion)||!isPlainObject(e.uncertainty)||!Array.isArray(e.actions))throw Error('feed_elements_required');
 if(!Array.isArray(e.basis))throw Error('feed_basis_required');
 if(e.timing!=null&&(!isPlainObject(e.timing)||Object.keys(e.timing).some(k=>!['label','freshUntil'].includes(k))))throw Error('feed_timing_invalid');
 if(!isStr(e.sources)&&!Array.isArray(e.sources)&&!isPlainObject(e.sources))throw Error('feed_sources_required');
 const enabled=e.actions.filter(a=>a.enabled===true);if(enabled.length!==e.actions.length)notes.push('feed_actions_filtered_by_enabled');
 base.id=input.taskId;base.name=e.title;base.summary=e.conclusion;base.evidence={basis:e.basis,uncertainty:e.uncertainty,sources:Array.isArray(e.sources)?e.sources:[e.sources]};
 base.sections=[{role:'title',children:[{id:'migrated-title',type:'text',text:e.title}]},{role:'body',children:[{id:'migrated-conclusion',type:'text',text:e.conclusion}]}];base.actions=actions(enabled);base.slots.actions.defaultValue=clone(base.actions);
 if(input.decision==='give_brief'){const full=e.conclusion;const sentence=full.split(/(?<=[。！？.!?])/u)[0]||e.title;const summary=Array.from(sentence).slice(0,60).join('')||e.title;base.sections[1].children=[{id:'migrated-brief',type:'expandable',summary,initialExpanded:false,children:[{id:'migrated-conclusion',type:'text',text:full}]}];notes.push('brief_keeps_full_content_collapsed');}
 notes.push('task_id_is_not_artifact_hash','feed_contract_version_not_business_version');
 }
 const sourceVersion=input.manifest?.version??null;
 if(Number.isSafeInteger(sourceVersion)&&sourceVersion>=1)base.version=sourceVersion;else if(sourceVersion!==null)notes.push('source_version_not_integer');else notes.push('initial_migration_version_not_source_semver');
 base.migration={dialect,notes,feedbackActions,sourceVersion,...(dialect==='feed/v1'?{timing:input.elements.timing?{label:input.elements.timing.label??null,freshUntil:input.elements.timing.freshUntil??null}:null}:{})};return validateCardV2(base,options);
 }catch(error){return {ok:false,code:'card_v2.dialect_invalid',message:String(error.message)};}
}
