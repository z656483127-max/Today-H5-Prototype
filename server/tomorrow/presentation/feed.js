import { presentBrief } from './brief.js';
import { cardFeedbackItem } from '../cardFeedbackReasons.js';

export function presentTask(item) {
  return {
    ...item, card: presentCardContract({id:item.id,title:item.title,brief:presentBrief(item.brief),decision:item.decision,eligible:['give_now','give_brief'].includes(item.decision)&&!item.suppressed,hasLink:!!item.brief.url,timing:{label:item.calendarLabel||null,freshUntil:item.brief.freshUntil}}), source: '原文依据：' + item.source,
    brief: presentBrief(item.brief),
    feedbackItems: item.feedbackItems.map(cardFeedbackItem),
  };
}


export function presentCardContract({id,title,brief,decision,timing,eligible,hasLink}){
  const actions=[{id:'reply',type:'chat.composer.fill',label:'回应这件事',enabled:!!eligible}];
  if(hasLink)actions.push({id:'open',type:'web.open',label:'打开来源',enabled:!!eligible});
  return {version:1,taskId:id,elements:{title:title||'',conclusion:brief.conclusion,
    basis:brief.evidence||[],uncertainty:{recorded:brief.uncertaintyRecorded===true,items:brief.uncertainties||[]},
    sources:brief.source,timing:timing||null,actions},decision:decision||null};
}
