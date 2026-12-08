// L4 declarative validator. No evaluation, HTML/SVG/CSS compilation, network or business writes.
export const CARD_KINDS=Object.freeze(['weather','brief','news','market','health','task','memory','insight']);
const COLORS=['sky','teal','cyan','amber','rose','emerald','indigo','red','green','slate','orange'];
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o??{},k);
const obj=v=>v&&typeof v==='object'&&!Array.isArray(v)&&[Object.prototype,null].includes(Object.getPrototypeOf(v));
function requireIt(ok,path){if(!ok)throw Error(path);}
function keys(v,allowed,path){requireIt(obj(v),path);requireIt(Object.keys(v).every(k=>allowed.includes(k)),path+'.unknown_field');}
const str=(v,max=2000)=>typeof v==='string'&&Array.from(v).length<=max;
const finite=v=>typeof v==='number'&&Number.isFinite(v);
const number=(v,min,max)=>finite(v)&&v>=min&&v<=max;
const scalar=v=>str(v)||finite(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9._-]{1,100}$/.test(v);
const arr=(v,max)=>Array.isArray(v)&&v.length<=max;
function url(v){try{const u=new URL(v);return typeof v==='string'&&/^https?:\/\//i.test(v)&&['http:','https:'].includes(u.protocol)&&!u.username&&!u.password;}catch{return false;}}
function timestamp(v){if(typeof v!=='string'||!/(?:Z|[+-]\d\d:\d\d)$/.test(v))return null;const t=Date.parse(v);return Number.isFinite(t)?new Date(t).toISOString():null;}
function jsonTree(value){const seen=new Set();let count=0;const walk=(v,depth)=>{requireIt(depth<=24&&++count<=20000,'json.budget');if(v===null||typeof v==='boolean'||typeof v==='string'||finite(v))return;if(Array.isArray(v)||obj(v)){requireIt(!seen.has(v),'json.cycle');seen.add(v);for(const x of Array.isArray(v)?v:Object.values(v))walk(x,depth+1);seen.delete(v);return;}throw Error('json.unsupported');};walk(value,0);requireIt(Buffer.byteLength(JSON.stringify(value))<=262144,'json.bytes');}
export const assertCardJson=value=>jsonTree(value);
export function validateStyle(s,path='style'){
 keys(s,['accent','theme','density','tone','radius','spacing','typography','hover','transition','fontSizePx','radiusPx','gapPx','opacity','lineHeight','letterSpacingEm','hexColor'],path);
 for(const k of ['accent','tone'])if(own(s,k))requireIt(COLORS.includes(s[k]),path+'.'+k);
 if(own(s,'theme')){if(typeof s.theme==='string')requireIt(['light','dark','auto'].includes(s.theme),path+'.theme');else{keys(s.theme,['light','dark'],path+'.theme');requireIt(own(s.theme,'light')&&own(s.theme,'dark'),path+'.theme.pair');for(const k of ['light','dark']){keys(s.theme[k],['foreground','background','border'],path+'.theme.'+k);for(const v of Object.values(s.theme[k]))requireIt(COLORS.includes(v)||/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(v),path+'.theme.color');}}}
 if(own(s,'density'))requireIt(['fine','coarse'].includes(s.density),path+'.density');
 if(own(s,'radius'))requireIt(['none','sm','md','lg'].includes(s.radius),path+'.radius');
 if(own(s,'spacing'))requireIt(['none','sm','md','lg'].includes(s.spacing),path+'.spacing');
 const ranges={fontSizePx:[10,72],radiusPx:[0,32],gapPx:[0,48],opacity:[0,1],lineHeight:[1,2],letterSpacingEm:[-.05,.2]};
 for(const [k,[lo,hi]] of Object.entries(ranges))if(own(s,k))requireIt(number(s[k],lo,hi),path+'.'+k);
 if(own(s,'hexColor'))requireIt(typeof s.hexColor==='string'&&/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(s.hexColor),path+'.hexColor');
 if(own(s,'typography')){keys(s.typography,['fontSizePx','lineHeight','letterSpacingEm','weight','align','clamp','italic','strike','tabular'],path+'.typography');for(const [k,[lo,hi]] of Object.entries(ranges))if(own(s.typography,k))requireIt(number(s.typography[k],lo,hi),path+'.typography.'+k);if(own(s.typography,'weight'))requireIt([400,500,600,700].includes(s.typography.weight),path+'.weight');if(own(s.typography,'align'))requireIt(['start','center','end'].includes(s.typography.align),path+'.align');if(own(s.typography,'clamp'))requireIt(Number.isInteger(s.typography.clamp)&&number(s.typography.clamp,1,6),path+'.clamp');for(const k of ['italic','strike','tabular'])if(own(s.typography,k))requireIt(typeof s.typography[k]==='boolean',path+'.'+k);}
 if(own(s,'hover')){keys(s.hover,['tone','arrowOffsetPx','dividerOpacity'],path+'.hover');if(own(s.hover,'tone'))requireIt(COLORS.includes(s.hover.tone),path+'.hover.tone');if(own(s.hover,'arrowOffsetPx'))requireIt(number(s.hover.arrowOffsetPx,-2,2),path+'.hover.arrow');if(own(s.hover,'dividerOpacity'))requireIt(number(s.hover.dividerOpacity,0,1),path+'.hover.opacity');}
 if(own(s,'transition')){keys(s.transition,['durationMs'],path+'.transition');requireIt(number(s.transition.durationMs,0,300),path+'.transition.duration');}
 return s;
}
function action(a,options,path){
 keys(a,['id','label','action','payload','variant','color'],path);requireIt(id(a.id)&&str(a.label,200)&&a.label.length>0,path+'.identity');requireIt(['primary','secondary'].includes(a.variant)&&['sky','red'].includes(a.color),path+'.appearance');
 if(a.action==='chat.composer.fill'){keys(a.payload,['text'],path+'.payload');requireIt(str(a.payload.text,16000)&&a.payload.text.length>0,path+'.text');}
 else if(a.action==='web.open'){keys(a.payload,['url','title'],path+'.payload');requireIt(url(a.payload.url)&&(!own(a.payload,'title')||str(a.payload.title,200)),path+'.url');}
 else if(a.action==='connector.navigate'){keys(a.payload,['connectorId'],path+'.payload');requireIt(id(a.payload.connectorId)&&(options.connectorIds??[]).includes(a.payload.connectorId),path+'.connector_registry');}
 else throw Error(path+'.unknown_action');
}
function updated(v,unknown,path){if(v===null)return null;keys(v,['timestamp','label'],path);requireIt(str(v.label,200),path+'.label');const at=timestamp(v.timestamp);if(!at){unknown.push(path+'.timestamp');return null;}return {timestamp:at,label:v.label};}
export function validateCardV2(value,options={}){
 try{
 jsonTree(value);const card=structuredClone(value);const unknown=[...(card.unknown??[])];
 keys(card,['object','schemaVersion','manifestVersion','id','version','kind','name','summary','type','engines','sizes','defaultSize','defaultState','locale','surface','style','sections','actions','slots','evidence','unknown','feedback','migration'], 'card');
 requireIt(card.object==='card'&&card.schemaVersion===2&&card.manifestVersion===3&&card.type==='feed','card.version');requireIt(id(card.id)&&Number.isSafeInteger(card.version)&&card.version>=1,'card.id_version');requireIt(CARD_KINDS.includes(card.kind),'card.kind_unknown');requireIt(str(card.name,200)&&str(card.summary,2000),'card.copy');
 keys(card.engines,['abi'],'card.engines');requireIt(card.engines.abi==='json-card/v2','card.abi');
 requireIt(arr(card.sizes,3)&&card.sizes.length>0&&card.sizes.every(x=>['fill-auto','1x1','2x1'].includes(x))&&card.sizes.includes(card.defaultSize),'card.sizes');requireIt(obj(card.defaultState)&&Object.keys(card.defaultState).length===0,'card.defaultState_persistence_unsupported');
 keys(card.locale,['default','supported'],'card.locale');requireIt(str(card.locale.default,40)&&arr(card.locale.supported,10)&&card.locale.supported.includes(card.locale.default)&&card.locale.supported.every(x=>typeof x==='string'&&/^[A-Za-z0-9-]{1,40}$/.test(x)),'card.locale');
 keys(card.surface,['variant','from','to','angle','padding'],'card.surface');requireIt(['default','gradient','bleed'].includes(card.surface.variant),'card.surface');if(card.surface.variant==='gradient')requireIt([card.surface.from,card.surface.to].every(c=>COLORS.includes(c)||typeof c==='string'&&/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(c))&&number(card.surface.angle,0,360),'card.gradient');if(own(card.surface,'padding'))requireIt(['none','sm','md','lg'].includes(card.surface.padding),'card.padding');if(card.style)validateStyle(card.style);
 requireIt(arr(card.actions,20),'card.actions');const actions=new Map();for(const a of card.actions){action(a,options,'action');requireIt(!actions.has(a.id),'action.duplicate');actions.set(a.id,a);}
 keys(card.slots,['actions','updatedAt'],'slots');keys(card.slots.actions,['defaultValue'],'slots.actions');keys(card.slots.updatedAt,['defaultValue'],'slots.updatedAt');requireIt(arr(card.slots.actions.defaultValue,20),'slots.actions');const slotIds=new Set();for(const a of card.slots.actions.defaultValue){action(a,options,'slots.action');requireIt(!slotIds.has(a.id),'slots.action.duplicate');slotIds.add(a.id);if(actions.has(a.id))requireIt(JSON.stringify(a)===JSON.stringify(actions.get(a.id)),'slots.action.conflict');else actions.set(a.id,a);}
 card.slots.updatedAt.defaultValue=updated(card.slots.updatedAt.defaultValue,unknown,'slots.updatedAt');
 const ids=new Set(),mounts=new Set();let nodes=0,chartPoints=0,accessible=0;
 const refs=(n,path,parentMounted)=>{if(!own(n,'actionRefs'))return false;requireIt(arr(n.actionRefs,20)&&!parentMounted,path+'.nested_action');for(const ref of n.actionRefs){keys(ref,['id','mount','ariaLabel'],path+'.actionRef');requireIt(actions.has(ref.id)&&!mounts.has(ref.id)&&['inline','footer','icon'].includes(ref.mount),path+'.actionRef');if(ref.mount==='icon')requireIt(str(ref.ariaLabel,200)&&ref.ariaLabel.length>0,path+'.ariaLabel');mounts.add(ref.id);}return n.actionRefs.length>0;};
 const node=(n,depth,parentMounted=false,parentTracks=null)=>{
 requireIt(depth<=8&&++nodes<=256,'nodes.budget');requireIt(obj(n)&&id(n.id)&&!ids.has(n.id),'nodes.id');ids.add(n.id);const path='node.'+n.id;
 const common=['id','type','style','actionRefs','span'];const fields={container:['layout','children','gap','align','tracks'],text:['text','inlines'],list:['items'],kv:['items'],quote:['text','cite'],timeline:['items'],table:['columns','rows'],progress:['label','current','total','unit','baseline','target'],image:['src','alt'],link:['label','url'],divider:['line'],spacer:['size'],badge:['text','tone'],chip:['text','tone'],icon:['name','label'],checklist:['items'],callout:['text','tone'],statTile:['label','value','delta','tone','miniBar'],newsRow:['badge','title','description','source','date'],stageBadge:['number','label','state'],dotStreak:['days'],eventRow:['at','displayTime','title','place','tone'],progressGroup:['items'],expandable:['summary','children','initialExpanded'],chart:['kind','series','axes','annotations','thresholds','ariaLabel']};
 if(!own(fields,n.type)){const e=Error('unknown_block');e.unknownBlocks=[n.type??null];throw e;}keys(n,[...common,...fields[n.type]],path);if(n.style)validateStyle(n.style,path+'.style');if(own(n,'span'))requireIt(parentTracks&&Number.isInteger(n.span)&&number(n.span,1,parentTracks),path+'.span');const mounted=refs(n,path,parentMounted)||parentMounted;
 const strings=(o,ks)=>ks.every(k=>str(o[k]));
 switch(n.type){
 case 'container':requireIt(['row','col','grid'].includes(n.layout)&&arr(n.children,256)&&number(n.gap,0,48),'container.layout');if(n.align!==undefined)requireIt(['start','center','end','stretch'].includes(n.align),'container.align');let tracks=null;if(n.tracks!==undefined){requireIt(n.layout==='grid'&&arr(n.tracks,8)&&n.tracks.length>0,'container.tracks');for(const t of n.tracks){keys(t,['unit','value'],'track');requireIt(t.unit==='auto'&&!own(t,'value')||t.unit==='fr'&&number(t.value,1,12),'track.value');}tracks=n.tracks.length;}for(const c of n.children)node(c,depth+1,mounted,tracks);break;
 case 'expandable':requireIt(str(n.summary)&&n.summary.length>0&&n.initialExpanded===false&&arr(n.children,256),'expandable');accessible++;for(const c of n.children)node(c,depth+1,mounted);break;
 case 'text':requireIt(own(n,'text')!==own(n,'inlines'),'text.exclusive');if(own(n,'text'))requireIt(str(n.text),'text');else{requireIt(arr(n.inlines,100),'inlines');for(const x of n.inlines){keys(x,['type','text','url','style'],'inline');requireIt(['text','emphasis','strong','strike','code','link'].includes(x.type)&&str(x.text),'inline.type');if(x.type==='link')requireIt(url(x.url),'inline.url');else requireIt(!own(x,'url'),'inline.url');if(x.style)validateStyle(x.style,'inline.style');}}accessible++;break;
 case 'list':requireIt(arr(n.items,12)&&n.items.every(x=>str(x)),'list');accessible+=n.items.length;break;
 case 'kv':requireIt(arr(n.items,16),'kv');for(const x of n.items){keys(x,['k','v'],'kv.item');requireIt(strings(x,['k','v']),'kv.item');}accessible+=n.items.length;break;
 case 'quote':requireIt(str(n.text)&&(!own(n,'cite')||str(n.cite)),'quote');accessible++;break;
 case 'timeline':requireIt(arr(n.items,24),'timeline');for(const [j,x] of n.items.entries()){keys(x,['at','displayTime','text'],'timeline.item');requireIt(str(x.text)&&(!own(x,'displayTime')||str(x.displayTime)),'timeline.text');const at=timestamp(x.at);if(!at)unknown.push(path+'.items.'+j+'.at');x.at=at;}accessible+=n.items.length;break;
 case 'table':requireIt(arr(n.columns,8)&&n.columns.every(x=>str(x))&&arr(n.rows,40)&&n.rows.every(r=>arr(r,8)&&r.length===n.columns.length&&r.every(scalar)),'table');accessible+=n.rows.length;break;
 case 'progress':requireIt(str(n.label)&&number(n.current,0,Number.MAX_VALUE)&&(n.total===null||number(n.total,Number.MIN_VALUE,Number.MAX_VALUE)),'progress');for(const k of ['baseline','target'])if(own(n,k))requireIt(finite(n[k]),'progress.'+k);if(own(n,'unit'))requireIt(str(n.unit,100),'progress.unit');accessible++;break;
 case 'progressGroup':requireIt(arr(n.items,12),'progressGroup');for(const x of n.items){keys(x,['label','ratio','value'],'progressGroup.item');requireIt(str(x.label)&&number(x.ratio,0,1)&&scalar(x.value),'progressGroup.value');if(typeof x.value==='string'&&/^\d+(?:\.\d+)?%$/.test(x.value))requireIt(Math.abs(parseFloat(x.value)/100-x.ratio)<1e-8,'progressGroup.conflict');}accessible+=n.items.length;break;
 case 'image':requireIt(url(n.src)&&new URL(n.src).protocol==='https:'&&(options.imageHosts??[]).includes(new URL(n.src).hostname)&&str(n.alt)&&n.alt.length>0,'image.approved_source');accessible++;break;
 case 'link':requireIt(str(n.label)&&url(n.url),'link');accessible++;break;
 case 'divider':requireIt(['solid','dashed'].includes(n.line),'divider');break;
 case 'spacer':requireIt(number(n.size,0,48),'spacer');break;
 case 'badge':case 'chip':case 'callout':requireIt(str(n.text)&&COLORS.includes(n.tone),'decorator');accessible++;break;
 case 'icon':requireIt((options.iconNames??[]).includes(n.name)&&str(n.label)&&n.label.length>0,'icon.registry');accessible++;break;
 case 'checklist':requireIt(arr(n.items,12),'checklist');for(const x of n.items){keys(x,['text','done'],'checklist.item');requireIt(str(x.text)&&typeof x.done==='boolean','checklist.item');}accessible+=n.items.length;break;
 case 'statTile':requireIt(str(n.label)&&scalar(n.value),'statTile');if(own(n,'delta'))requireIt(scalar(n.delta),'statTile.delta');if(own(n,'tone'))requireIt(COLORS.includes(n.tone),'statTile.tone');if(own(n,'miniBar'))requireIt(arr(n.miniBar,100)&&n.miniBar.every(finite),'statTile.miniBar');accessible++;break;
 case 'newsRow':requireIt(strings(n,['title','source']),'newsRow');for(const k of ['badge','description','date'])if(own(n,k))requireIt(str(n[k]),'newsRow.'+k);accessible++;break;
 case 'stageBadge':requireIt(Number.isInteger(n.number)&&number(n.number,0,1000)&&str(n.label)&&['locked','active','done'].includes(n.state),'stageBadge');accessible++;break;
 case 'dotStreak':requireIt(arr(n.days,366),'dotStreak');for(const x of n.days){keys(x,['date','state'],'dotStreak.day');requireIt(typeof x.date==='string'&&/^\d{4}-\d\d-\d\d$/.test(x.date)&&['done','pending','unknown'].includes(x.state),'dotStreak.day');}accessible++;break;
 case 'eventRow':requireIt(str(n.title),'eventRow');for(const k of ['displayTime','place'])if(own(n,k))requireIt(str(n[k]),'eventRow.'+k);if(own(n,'tone'))requireIt(COLORS.includes(n.tone),'eventRow.tone');n.at=timestamp(n.at);if(!n.at)unknown.push(path+'.at');accessible++;break;
 case 'chart':requireIt(['line','bar','donut','gauge','stacked','gantt','sparkline','route','dots'].includes(n.kind)&&arr(n.series,40)&&str(n.ariaLabel)&&n.ariaLabel.length>0,'chart');for(const s of n.series){keys(s,['label','points','tone'],'chart.series');requireIt(str(s.label)&&arr(s.points,1000),'chart.series');if(s.tone!==undefined)requireIt(COLORS.includes(s.tone),'chart.tone');for(const point of s.points){chartPoints++;if(finite(point))continue;keys(point,['x','y','start','end','label'],'chart.point');requireIt((finite(point.x)&&finite(point.y))||(finite(point.start)&&finite(point.end)&&point.end>=point.start),'chart.point.values');if(point.label!==undefined)requireIt(str(point.label),'chart.point.label');}}requireIt(chartPoints<=1000,'chart.budget');for(const k of ['axes','annotations','thresholds'])if(own(n,k)){requireIt(arr(n[k],100),'chart.'+k);for(const x of n[k]){keys(x,['label','value','x','y','tone'],'chart.'+k);requireIt(str(x.label)&&['value','x','y'].some(p=>finite(x[p])),'chart.annotation');for(const p of ['value','x','y'])if(own(x,p))requireIt(finite(x[p]),'chart.annotation.value');if(x.tone!==undefined)requireIt(COLORS.includes(x.tone),'chart.annotation.tone');}}accessible++;break;
 }
 };
 requireIt(arr(card.sections,20),'sections');for(const section of card.sections){keys(section,['role','children'],'section');requireIt(['header','title','subtitle','body','footer'].includes(section.role)&&arr(section.children,256),'section');for(const n of section.children)node(n,1);}
 requireIt(accessible>0,'card.empty');
 keys(card.evidence,['basis','uncertainty','sources'],'evidence');requireIt(Array.isArray(card.evidence.basis)&&Array.isArray(card.evidence.sources),'evidence.arrays');keys(card.evidence.uncertainty,['recorded','items'],'uncertainty');requireIt(typeof card.evidence.uncertainty.recorded==='boolean'&&Array.isArray(card.evidence.uncertainty.items),'uncertainty');
 if(card.feedback){keys(card.feedback,['adjustMaxLength','adjustSuggestions','reportTypes'],'feedback');requireIt(card.feedback.adjustMaxLength===2000&&arr(card.feedback.adjustSuggestions,2)&&card.feedback.adjustSuggestions.every(x=>['keep_following','show_first'].includes(x))&&arr(card.feedback.reportTypes,2)&&card.feedback.reportTypes.every(x=>['inaccurate','duplicate'].includes(x)),'feedback.values');}
 requireIt(arr(unknown,256)&&unknown.every(x=>str(x,300)),'unknown');card.unknown=[...new Set(unknown)];
 if(card.migration){keys(card.migration,['dialect','notes','feedbackActions','sourceVersion','timing'],'migration');requireIt(str(card.migration.dialect,40)&&arr(card.migration.notes,256)&&card.migration.notes.every(x=>str(x,300))&&arr(card.migration.feedbackActions,20),'migration');if(own(card.migration,'sourceVersion'))requireIt(card.migration.sourceVersion===null||str(card.migration.sourceVersion,40)||Number.isSafeInteger(card.migration.sourceVersion),'migration.sourceVersion');if(card.migration.timing!==undefined&&card.migration.timing!==null){keys(card.migration.timing,['label','freshUntil'],'migration.timing');requireIt((card.migration.timing.label===null||str(card.migration.timing.label))&&(card.migration.timing.freshUntil===null||str(card.migration.timing.freshUntil)),'migration.timing');}for(const x of card.migration.feedbackActions){keys(x,['id','action'],'migration.feedback');requireIt(id(x.id)&&x.action==='not-interested','migration.feedback');}}
 return {ok:true,card};
 }catch(error){return {ok:false,code:'card_v2.invalid',message:String(error.message),...(error.unknownBlocks?{unknownBlocks:error.unknownBlocks}:{})};}
}
export function resolveCardSlots(value,hostSlots,options={}){
 const base=validateCardV2(value,options);if(!base.ok)return base;
 try{jsonTree(hostSlots);keys(hostSlots,['actions','updatedAt'],'hostSlots');const unknown=[];
 const resolvedActions=own(hostSlots,'actions')?(hostSlots.actions===null?[]:hostSlots.actions):base.card.slots.actions.defaultValue;
 requireIt(arr(resolvedActions,20),'hostSlots.actions');const ids=new Set();for(const a of resolvedActions){action(a,options,'hostSlots.action');requireIt(!ids.has(a.id),'hostSlots.action.duplicate');ids.add(a.id);}
 const time=own(hostSlots,'updatedAt')?updated(hostSlots.updatedAt,unknown,'hostSlots.updatedAt'):base.card.slots.updatedAt.defaultValue;
 return {ok:true,resolvedSlots:{actions:structuredClone(resolvedActions),updatedAt:time},unknown:[...base.card.unknown,...unknown]};
 }catch(error){return {ok:false,code:'card_v2.invalid_slots',message:String(error.message)};}
}
