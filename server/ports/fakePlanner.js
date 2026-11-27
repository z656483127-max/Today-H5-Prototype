import {generateChecklist} from '../tomorrow/rules.js';
export function createFakePlannerProvider(){
  return {kind:'fake',async complete({messages,signal,onText}){
    if(signal.aborted)throw new Error('cancelled');
    const body=JSON.parse([...messages].reverse().find(m=>m.role==='user').content);
    const generated=generateChecklist(body.inputText);
    const payload=generated.ok?{title:generated.draft.title,items:generated.draft.items.map(item=>item.when && !item.sourceQuote.includes(item.when)?{...item,when:null,confirmNeeded:true,note:'时间表达需确认，未自动合成日期'}:item),uncertainties:generated.draft.uncertainties}:{abstain:true,reason:'规则样本没有可整理事项'};
    const text=JSON.stringify(payload);onText?.(text);
    return {text,finish:'stop'};
  }};
}
