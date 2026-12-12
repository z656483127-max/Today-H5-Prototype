import {adaptCardV2} from './dialects.js';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {renderDocument} from '../documents/service.js';
import {readZipEntries,writeZip} from '../documents/zip.js';
import {resolveMemoryCitation} from '../readModels/profile.js';
import {recordAccomplishment} from '../memory/accomplishments.js';
export const TEMPLATES=Object.freeze({weather:['text','kv'],brief:['text','list'],news:['text','list'],market:['kv','progress'],health:['timeline','progress'],task:['text','list','progress'],memory:['text','kv'],insight:['text'],default:['text']});
export const validHash=h=>typeof h==='string'&&/^[A-Za-z0-9_-]{64}$/.test(h);
const fail=(message,code='generate.invalid')=>({ok:false,code,message});
export function canonicalJson(v){
 const walk=x=>{if(x===null||typeof x==='string'||typeof x==='boolean')return x;if(typeof x==='number'&&Number.isFinite(x))return x;if(Array.isArray(x))return Array.from(x,walk);if(x&&Object.getPrototypeOf(x)===Object.prototype)return Object.fromEntries(Object.keys(x).sort().map(k=>[k,walk(x[k])]));throw Error('non JSON value');};
 return JSON.stringify(walk(v));
}
export const contentHash=bytes=>createHash('sha384').update(bytes).digest('base64url');
const str=(s,n)=>typeof s==='string'&&Array.from(s).length<=n;
export function validateBlocks(blocks){
 if(!Array.isArray(blocks)||blocks.length>100)return fail('blocks invalid');
 const unknownBlocks=blocks.filter(b=>!b||!['text','list','kv','timeline','progress','grid'].includes(b.type)).map(b=>b?.type??null);
 if(unknownBlocks.length)return {...fail('unknown blocks'),unknownBlocks};
 const out=[];const unknown=[];
 for(let i=0;i<blocks.length;i++){
 const b=structuredClone(blocks[i]);let ok=false;
 switch(b.type){
 case 'text':ok=str(b.text,2000);break;
 case 'list':ok=Array.isArray(b.items)&&b.items.length<=12&&b.items.every(x=>str(x,2000));break;
 case 'kv':ok=Array.isArray(b.items)&&b.items.length<=16&&b.items.every(x=>str(x?.k,2000)&&str(x?.v,2000));break;
 case 'timeline':ok=Array.isArray(b.items)&&b.items.length<=24&&b.items.every(x=>str(x?.text,2000));if(ok)b.items=b.items.map((x,j)=>{const ms=typeof x.at==='string'?Date.parse(x.at):NaN;if(!Number.isFinite(ms)){unknown.push(`blocks.${i}.items.${j}.at`);return {...x,at:null};}return {...x,at:new Date(ms).toISOString()};});break;
 case 'progress':ok=str(b.label,2000)&&Number.isFinite(b.current)&&b.current>=0&&(b.total===null||(Number.isFinite(b.total)&&b.total>0))&&(b.unit===undefined||str(b.unit,100));break;
 case 'grid':ok=Array.isArray(b.columns)&&b.columns.length<=8&&b.columns.every(x=>str(x,2000))&&Array.isArray(b.rows)&&b.rows.length<=40&&b.rows.every(r=>Array.isArray(r)&&r.length===b.columns.length&&r.every(x=>str(x,2000)));break;
 }
 if(!ok)return fail('block invalid or over limit');out.push(b);
 }
 return {ok:true,blocks:out,unknown};
}
const preview=new Set(['application/pdf','image/png','image/jpeg','text/plain','text/markdown','application/json']);
const office=new Set(['application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.presentationml.presentation']);
export function artifactLinks(meta){const url='/api/generate/v1/artifacts/'+meta.hash;const safe=preview.has(meta.mime)||office.has(meta.mime);return {downloadUrl:url+'?dl=1',previewUrl:preview.has(meta.mime)?url:null,mime:safe?meta.mime:'application/octet-stream',filename:meta.filename,bytes:meta.bytes};}
// 产物开关唯一口径（统一读取侧与写入侧对 GENERATE_BYPASS 的解释）：
//   GENERATE_BYPASS='1' → 独立 generate 特性开启，所有产物可用；
//   聊天产物（meta.source 以 'chat.' 开头）是已上线入口 → 不随特性开关启停，恒可用；
//   其余产物在开关关闭时不可访问（读取侧 404，写入侧 enabled:false）。
export function artifactGateEnabled(env, meta) {
  if (env && env.GENERATE_BYPASS === '1') return true;
  const source = meta && typeof meta === 'object' && meta.source !== undefined ? meta.source : null;
  return typeof source === 'string' && source.startsWith('chat.');
}
// 聊天产物恒开的写入侧约定：聊天入口（已上线）生成的产物必须持久化——由本函数提供该入口的
// 调用环境（统一写法，调用方不再手写 env 注入）；不修改调用方传入的 env 对象。
export function chatArtifactEnv(env = process.env) {
  return { ...env, GENERATE_BYPASS: '1' };
}
export const artifactRoot = ({root,env=process.env}={}) => path.resolve(root ?? (env.GENERATE_ARTIFACTS_DIR || path.join(env.STORE_DATA_DIR || path.join(process.cwd(),'data'),'artifacts')));
export const legacyArtifactRoot = () => path.resolve(process.cwd(),'server/tomorrow/generate/artifacts');
const root=artifactRoot;
// 2026-12-12 D1 文档实体化：导出 ownerKey 供迁移脚本按 owner 维度读 artifact（不自己拼路径）
export const ownerKey=owner=>Buffer.from(owner).toString('base64url');
export function readArtifact(owner,hash,options={}){
 try{if(typeof owner!=='string'||!owner||!validHash(hash))return fail('not found','generate.not_found');let dir=path.join(root(options),ownerKey(owner),hash);if(!Object.hasOwn(options,'root')&&!fs.existsSync(dir))dir=path.join(legacyArtifactRoot(),ownerKey(owner),hash);const meta=JSON.parse(fs.readFileSync(path.join(dir,'meta.json'),'utf8'));const bytes=fs.readFileSync(path.join(dir,'payload'));
 if(meta.owner!==owner||!meta.source||typeof meta.source!=='string'||!Object.hasOwn(TEMPLATES,meta.kind)&&meta.kind!=='unknown'||typeof meta.createdAt!=='string'||!Number.isFinite(Date.parse(meta.createdAt))||!(meta.turnId===null||typeof meta.turnId==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(meta.turnId))||meta.hash!==hash||typeof meta.filename!=='string'||/[\\/\x00-\x1f"<>]/.test(meta.filename)||typeof meta.mime!=='string'||/[\r\n]/.test(meta.mime)||contentHash(bytes)!==hash||bytes.length!==meta.bytes)return fail('artifact corrupt','generate.corrupt');return {ok:true,meta,buffer:bytes,artifact:{hash,...artifactLinks(meta)}};}catch{return fail('not found','generate.not_found');}
}
export async function generateArtifact(input,{env=process.env,...options}={}){
 if(env.GENERATE_BYPASS!=='1')return {enabled:false};
 options={...options,env};
 try{
 const {owner,source,turnId,nowMs}=input;
 if(typeof owner!=='string'||!owner||owner.length>200||typeof source!=='string'||!source||typeof nowMs!=='number'||!Number.isFinite(nowMs)||Math.abs(nowMs)>8.64e15||!(turnId===null||(typeof turnId==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(turnId))))return fail('metadata invalid');
 const kind=input.labels?.kind;const known=Object.hasOwn(TEMPLATES,kind)&&kind!=='default';const template=known?kind:env.GENERATE_USE_DEFAULT==='1'?'default':null;
 let bytes,mime,filename,schemaVersion=null;
 const v2Input=input.dialect==='card/v2'||input.payload?.schemaVersion===2;
 if(input.format&&v2Input)return fail('card v2 cannot be mixed with document format','card_v2.format_conflict');
 if(input.format){const rendered=await renderDocument({format:input.format,title:input.payload?.title,markdown:input.payload?.markdown});if(!rendered.ok)return rendered;bytes=rendered.buffer;mime=rendered.mime;filename=rendered.filename;
 if(input.format!=='pdf')bytes=writeZip(readZipEntries(bytes).map(e=>({name:e.name,content:e.name==='docProps/core.xml'?e.content.toString('utf8').replace(/(<dcterms:(?:created|modified)[^>]*>)[^<]*(<\/dcterms:(?:created|modified)>)/g,'$12000-01-01T00:00:00Z$2'):e.content})),{mtime:new Date('2000-01-01T00:00:00Z')});
 }else if(env.CARD_SCHEMA_V2==='1'){
 const validated=adaptCardV2(input.payload,{...options.validation,dialect:input.dialect,kind:input.labels?.kind,cardId:input.cardId});if(!validated.ok)return validated;
 if(validated.card.kind!==input.labels?.kind)return fail('classification kind mismatch');
 bytes=Buffer.from(canonicalJson(validated.card));mime='application/json';filename='card-v2.json';schemaVersion=2;
 }else{
 if(input.dialect==='card/v2'||input.payload?.schemaVersion===2)return fail('v2 disabled','card_v2.disabled');
 if(!template)return fail('kind unknown; pending confirmation','generate.pending_confirmation');
 const payload=input.payload??{};const v=validateBlocks(payload.blocks);if(!v.ok)return v;if(template==='default'&&v.blocks.some(b=>b.type!=='text'))return fail('default permits text only');
 const actions=payload.actions??[];if(!Array.isArray(actions)||actions.length>20||actions.some(a=>!a||!['chat.composer.fill','web.open'].includes(a.action)||!str(a.id,100)||!str(a.label,200)||(a.action==='web.open'&&!/^https?:\/\//i.test(a.payload?.url??''))))return fail('invalid action');
 if(!str(payload.title,200)||!str(payload.summary,2000))return fail('title/summary invalid');
 bytes=Buffer.from(canonicalJson({object:'card',schemaVersion:1,kind:known?kind:'unknown',title:payload.title,summary:payload.summary,blocks:v.blocks,actions,unknown:v.unknown}));mime='application/json';filename='card.json';
 }
 const hash=contentHash(bytes);if(input.hash!==undefined&&input.hash!==hash)return fail('hash mismatch');
 const meta={owner,source,kind:known?kind:'unknown',hash,createdAt:new Date(nowMs).toISOString(),turnId,mime,filename,bytes:bytes.length,...(schemaVersion===null?{}:{schemaVersion})};
 const dir=path.join(root(options),ownerKey(owner),hash);fs.mkdirSync(path.dirname(dir),{recursive:true});
 if(fs.existsSync(dir)){const old=readArtifact(owner,hash,options);return old.ok?{...old,buffer:undefined,alreadyExists:true}:old;}
 let raced=false;const tmp=dir+'.tmp-'+randomUUID();fs.mkdirSync(tmp);try{fs.writeFileSync(path.join(tmp,'payload'),bytes,{flag:'wx'});fs.writeFileSync(path.join(tmp,'meta.json'),canonicalJson(meta),{flag:'wx'});try{fs.renameSync(tmp,dir);}catch(error){if(!fs.existsSync(dir))throw error;raced=true;}}finally{fs.rmSync(tmp,{recursive:true,force:true});}
 const saved=readArtifact(owner,hash,options);return saved.ok?{ok:true,artifact:saved.artifact,meta:saved.meta,alreadyExists:raced,template:template?TEMPLATES[template]:null}:saved;
 }catch(error){return fail(String(error.message),'generate.failed');}
}

// Shared card-only projection: no artifact persistence, model call or flag escalation.
export function generateCardJson(payload,{env=process.env,...options}={}){
 if(env.CARD_SCHEMA_V2!=='1')return {ok:false,code:'card_v2.disabled',status:404};
 const result=adaptCardV2(payload,options);
 if(!result.ok)return result;
 // A2 来源锚接线：调用方传 citations:{store,actor,baseUrl,conversationBaseUrl,conversationExists,env}
 // → 卡片 evidence.sources 逐条挂来源锚（指向画像 citations 权威）；不传则行为与基线完全一致。
 const citations=options.citations;
 if(citations&&typeof citations==='object'&&typeof citations.actor==='string'&&citations.actor){
  return annotateCardEvidenceSources(result.card,citations);
 }
 return result;
}

const FACT_REF=/^[A-Za-z0-9._-]{1,100}$/;
function sourceFactId(source){
 const obj=source&&typeof source==='object'&&!Array.isArray(source)?source:null;
 if(!obj)return null;
 if(typeof obj.factId==='string'&&obj.factId)return obj.factId;
 if((obj.type==='memory'||obj.kind==='memory')&&typeof obj.id==='string'&&obj.id)return obj.id;
 return null;
}

// A2 来源锚（纯只读派生，不改写来源条目本身）：卡片 evidence.sources 逐条挂 anchor，
// 状态一律经画像 citations 权威 resolveMemoryCitation（同一权威 readMemoryProfileCitations）。
// 锚形状（schemaV2 只校验 evidence.sources 为数组，条目为自由 JSON，追加字段不破坏校验）：
//   {ref:'fact', factId, status:'valid'|'stale'|'missing'|'foreign'|'unknown'|'unavailable', permalink|null}
//   {ref:'conversation', conversationId, status:'valid'|'missing'|'unknown'|'unavailable', permalink|null}
//   {ref:'none', status:'available'} —— 无 factId/conversationId 的来源（task/web 等，跳转走既有动作）
// 字符串来源（遗留形状）原样保留，不挂锚。conversationId 存在性由调用方注入 conversationExists
// 探针判定（原对话已删除 → missing）；无探针 → unknown（不可访问）。失败不抛错、不半挂。
export function annotateCardEvidenceSources(card,{store=null,actor=null,baseUrl=null,conversationBaseUrl=null,conversationExists=null,env=process.env,nowMs=null}={}){
 if(!card||typeof card!=='object'||Array.isArray(card)||!card.evidence||!Array.isArray(card.evidence.sources))return {ok:false,code:'generate.invalid',message:'card evidence.sources required'};
 const out=structuredClone(card);
 const citationOptions={env,baseUrl,...(Number.isFinite(nowMs)?{nowMs}:{})};
 out.evidence.sources=out.evidence.sources.map(source=>{
  if(typeof source!=='object'||Array.isArray(source)||source===null)return source;
  const factId=sourceFactId(source);
  if(factId){
   if(!FACT_REF.test(factId))return {...source,anchor:{ref:'fact',factId,status:'unavailable',permalink:null}};
   const resolved=resolveMemoryCitation(store,actor,factId,citationOptions);
   return {...source,anchor:{ref:'fact',factId,status:resolved.status,permalink:resolved.permalink??null}};
  }
  const rawConversationId=typeof source.conversationId==='string'&&source.conversationId?source.conversationId:null;
  if(rawConversationId){
   if(!FACT_REF.test(rawConversationId))return {...source,anchor:{ref:'conversation',conversationId:rawConversationId,status:'unavailable',permalink:null}};
   // conversationExists 契约：true=存在、false=已删除、null/undefined/抛错=不可判定（unknown）
   let status='unknown';
   if(typeof conversationExists==='function'){
    try{const verdict=conversationExists(actor,rawConversationId);status=verdict===true?'valid':verdict===false?'missing':'unknown';}catch{status='unknown';}
   }
   const permalink=status==='valid'?String(conversationBaseUrl??'').replace(/\/+$/,'')+'#'+rawConversationId:null;
   return {...source,anchor:{ref:'conversation',conversationId:rawConversationId,status,permalink}};
  }
  return {...source,anchor:{ref:'none',status:'available'}};
 });
 return {ok:true,card:out};
}

// 受控产物层的原始字节写入口（chat 可视化页等聊天产物）。
// 与 GENERATE_BYPASS 无关：聊天是已上线入口，其产物必须持久化且 owner 隔离、内容寻址、可校验；
// 开关只管理独立 generate 特性。布局与校验完全复用 readArtifact 的口径（meta/hash/长度一致），
// 失败不落半成品；同内容同 owner 幂等（返回已存在产物）。
export function persistChatArtifact({ owner, source, mime, filename, bytes, turnId = null, nowMs = Date.now(), env = process.env, ...options }) {
  if (typeof owner !== 'string' || !owner || owner.length > 200
    || typeof source !== 'string' || !source
    || typeof mime !== 'string' || !mime || /[\r\n]/.test(mime)
    || typeof filename !== 'string' || !filename || /[\\/\x00-\x1f"<>]/.test(filename)
    || !Buffer.isBuffer(bytes) || bytes.length === 0
    || !Number.isFinite(nowMs)
    || !(turnId === null || (typeof turnId === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(turnId)))) {
    return fail('metadata invalid');
  }
  const hash = contentHash(bytes);
  const meta = { owner, source, kind: 'unknown', hash, createdAt: new Date(nowMs).toISOString(), turnId, mime, filename, bytes: bytes.length };
  const dir = path.join(root({ env, ...options }), ownerKey(owner), hash);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  if (fs.existsSync(dir)) {
    const old = readArtifact(owner, hash, { env, ...options });
    return old.ok ? { ok: true, artifact: old.artifact, meta: old.meta, alreadyExists: true } : old;
  }
  let raced = false;
  const tmp = dir + '.tmp-' + randomUUID();
  fs.mkdirSync(tmp);
  try {
    fs.writeFileSync(path.join(tmp, 'payload'), bytes, { flag: 'wx' });
    fs.writeFileSync(path.join(tmp, 'meta.json'), canonicalJson(meta), { flag: 'wx' });
    try { fs.renameSync(tmp, dir); } catch (error) { if (!fs.existsSync(dir)) throw error; raced = true; }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  const saved = readArtifact(owner, hash, { env, ...options });
  // U9 它替你办成的事：产物真落盘了才记（已存在的同内容产物不重复记）；best-effort，不影响产物返回。
  if (saved.ok) {
    try { recordAccomplishment(owner, 'file_created', { title: filename }); } catch { /* 记忆失败不阻断产物 */ }
  }
  return saved.ok ? { ok: true, artifact: saved.artifact, meta: saved.meta, alreadyExists: raced } : saved;
}
