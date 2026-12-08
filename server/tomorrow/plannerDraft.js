import {z} from 'zod';
import {buildEvidence, evidenceFreshUntil} from './evidenceChain.js';
import {generateChecklist} from './rules.js';
const Item=z.object({what:z.string().trim().min(1).max(1000),when:z.string().trim().min(1).max(120).nullable(),sourceQuote:z.string().min(1).max(2000),confirmNeeded:z.boolean(),note:z.string().max(500).nullable()}).strict();
const Draft=z.object({title:z.string().trim().min(1).max(120),items:z.array(Item).min(1).max(20),uncertainties:z.array(z.string().min(1).max(500)).max(20)}).strict();
const Abstain=z.object({abstain:z.literal(true),reason:z.string().min(1).max(500)}).strict();

// When recovering a queued task, retain the original input's evidence lifetime.
export function rulePlanDraft(text, historicalRecord) {
  const generated = generateChecklist(text);
  if (!generated.ok || !historicalRecord) return generated;
  const occurredAt = historicalRecord.createdAt || null;
  generated.draft.evidence = { ...generated.draft.evidence, occurredAt, freshUntil: evidenceFreshUntil({ occurredAt }) };
  return generated;
}

export function parsePlannerDraft(text,inputText,mode) {
  if(typeof text!=='string'||typeof inputText!=='string'||!['fake','real'].includes(mode))return {ok:false,error:'invalid_draft'};
  let parsed;try{parsed=JSON.parse(text);}catch{return {ok:false,error:'invalid_json'};}
  const abstain=Abstain.safeParse(parsed);if(abstain.success)return {ok:false,error:'abstained',reason:abstain.data.reason};
  const checked=Draft.safeParse(parsed);if(!checked.success)return {ok:false,error:'invalid_draft'};
  for(const item of checked.data.items){
    if(!inputText.includes(item.sourceQuote))return {ok:false,error:'fabricated_quote'};
    if(item.when!==null&&!item.sourceQuote.includes(item.when))return {ok:false,error:'unsupported_time'};
  }
  return {ok:true,draft:{...checked.data,evidence:buildEvidence({sourceText:inputText,quotes:[...new Set(checked.data.items.map(i=>i.sourceQuote))],refs:checked.data.items.map((_,i)=>'item:'+i)}),mode:mode==='real'?'real-model':'fake-model',modeLabel:mode==='real'?'模型建议（需人工确认）':'假供应商演练（非真实模型）',schemaVersion:'planner-draft-v1'}};
}
