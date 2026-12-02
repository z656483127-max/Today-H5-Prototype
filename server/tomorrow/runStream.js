// A stream displays a frozen draft; it never regenerates a planner response.
const live=new Map(),cancelled=new Set();
export function accumulateStart(runId,draftVersion=0){live.set(runId,{runId,draftVersion,text:'',chunks:0,done:false,status:'streaming'});}
export function accumulateChunk(runId,part,draftVersion){const s=live.get(runId);if(!s||(draftVersion!==undefined&&s.draftVersion!==draftVersion))return;s.text=s.text?s.text+'\n'+part:part;s.chunks++;}
export function accumulateDone(runId,draftVersion){const s=live.get(runId);if(s&&(draftVersion===undefined||s.draftVersion===draftVersion)){s.done=true;s.status='done';}}
export function accumulatedOf(runId){return live.get(runId)||null;}
export function resetAccumulated(runId){live.delete(runId);}
export function markCancelled(runId){cancelled.add(runId);}
export function isCancelled(runId){return cancelled.has(runId);}
export function clearCancelled(runId){cancelled.delete(runId);}
export function chunkPlanOf(run,draft){
  const parts=[];if(draft?.title)parts.push('清单：'+draft.title);
  (draft?.items||[]).forEach((it,i)=>parts.push('第'+(i+1)+'项：'+it.what+(it.when?'（'+it.when+'）':'')+(it.note?' · '+it.note:'')));
  if(Array.isArray(draft?.evidence?.quotes)&&draft.evidence.quotes.length)parts.push('依据：'+draft.evidence.quotes.join('；'));
  for(const u of draft?.uncertainties||[])parts.push('待确认：'+u);return parts;
}
export function fullTextOf(run,draft){return chunkPlanOf(run,draft).join('\n');}
export async function* streamRun(run,{draft=run.draft,delayMs=0,signal=null,isCurrent=()=>true,afterChunk=0}={}){
  const runId=run.id,draftVersion=run.draftVersion||0;
  const current=()=>!isCancelled(runId)&&!signal?.aborted&&isCurrent();
  if(!draft||!current())return;
  const parts=chunkPlanOf(run,draft);
  accumulateStart(runId,draftVersion);
  const entry=live.get(runId);
  try {
    yield {type:'run.started',runId,draftVersion,status:run.status||'previewing',mode:run.plannerMode||'rule',total:parts.length};
    let index=0;
    for(const part of parts){
      if(!current())return;
      if(delayMs>0)await new Promise(resolve=>setTimeout(resolve,delayMs));
      if(!current())return;
      if(live.get(runId)===entry)accumulateChunk(runId,part,draftVersion);
      index++;
      if (index > afterChunk) yield {type:'run.chunk',runId,draftVersion,index,text:part};
    }
    if(!current())return;
    if(live.get(runId)===entry)accumulateDone(runId,draftVersion);
    yield {type:'run.done',runId,draftVersion,chunks:index,text:parts.join('\n')};
  } finally {
    if (live.get(runId) === entry && !entry.done) {
      if (isCancelled(runId) || !isCurrent()) live.delete(runId);
      else if (signal?.aborted) entry.status = 'interrupted';
      else live.delete(runId);
    }
  }
}
export function sseEncode(ev){const {type,...rest}=ev;return 'event: '+type+'\ndata: '+JSON.stringify(rest)+'\n\n';}
