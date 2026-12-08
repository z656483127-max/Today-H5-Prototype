// Pure adapter from caller-provided snapshots. Never loads production stores.
import {normalizeEvidence} from '../../evidenceChain.js';
import {dueOf} from '../../dueTime.js';
import {clock,timestamp} from './semantics.js';
export function adaptTask(task,{owner,nowMs}) {
  clock(nowMs);
  if(!owner||typeof owner!=='string')throw new TypeError('snapshot owner required');
  if(!task||typeof task!=='object'||typeof task.id!=='string'||!task.id)throw new TypeError('task id required');
  if(task.ownerId&&task.ownerId!==owner||task.owner&&task.owner!==owner)throw new TypeError('snapshot owner mismatch');
  const raw=task.result?.evidence??task.evidence;
  let evidence=[],sourceText='';
  if(Array.isArray(raw)){
    evidence=raw.map(e=>e&&typeof e==='object'?{...e}:null);sourceText=task.sourceText??task.description??task.name??'';
    if(evidence.some(e=>e?.owner&&e.owner!==owner))throw new TypeError('evidence owner mismatch');
  }else if(raw&&typeof raw==='object'){
    if(raw.owner&&raw.owner!==owner)throw new TypeError('evidence owner mismatch');
    if(raw.objectId&&raw.objectId!==task.id)throw new TypeError('evidence object mismatch');
    const normalized=normalizeEvidence(raw);sourceText=normalized.sourceText;
    const originals=Array.isArray(raw.quotes)?raw.quotes:[];
    evidence=originals.flatMap((quote,i)=>typeof quote==='string'&&quote?[{owner,quote,itemRef:typeof raw.refs?.[i]==='string'?raw.refs[i]:null,occurredAt:normalized.occurredAt,freshUntil:normalized.freshUntil}]:[]);
    if(!evidence.length&&sourceText)evidence=[{owner,quote:sourceText,itemRef:null,occurredAt:normalized.occurredAt,freshUntil:normalized.freshUntil}];
  }
  // dueOfTask already handles explicit and saved item time precision. No new parser is invented.
  const created=task.createdAt??task.created_at;
  const anchor=Number.isFinite(timestamp(created))?timestamp(created):nowMs;
  // dueOfTask uses parsedAnchor || Date.now(), which loses epoch=0. Reuse its dueOf parser with an explicit anchor.
  const parsed=(Array.isArray(task.result?.items)?task.result.items:[]).map(item=>dueOf(item?.when,anchor)).filter(d=>d.dueAt!==null).sort((a,b)=>a.dueAt-b.dueAt);
  const due=parsed[0]??{dueAt:null,graceUntil:null};
  const dueAt=task.dueAt??task.due??due.dueAt??null;
  return {timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,owner,objectType:'task',objectId:task.id,sourceText,text:[task.name,task.description,task.result?.title,task.title].filter(Boolean).join(' '),
    dueAt,graceUntil:due.graceUntil??null,disposition:task.disposition??'pending',status:task.status??null,evidence,nowMs,
    explicitStance:task.explicitStance??null,relAdvice:task.relAdvice??null,gaps:task.gaps??null,toolsAvailable:task.toolsAvailable??null,
    identityKey:task.identityKey??null,contentHash:task.contentHash??null,history:task.history??[],historyCoverage:task.historyCoverage??null,observationId:task.observationId??null};
}
