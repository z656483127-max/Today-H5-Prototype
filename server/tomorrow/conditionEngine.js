// Pure environment predicates shared by scheduling consumers. No I/O or timers.
export const CONDITIONS = Object.freeze({
  'nightly.morning': Object.freeze({type:'time-window',startHour:6,endHour:12}),
  'nightly.evening': Object.freeze({type:'time-window',startHour:18,endHour:22}),
  'nightly.night': Object.freeze({type:'time-window',startHour:22,endHour:6}),
  'proactive.ahead': Object.freeze({type:'due-window',beforeMs:3600000,afterMs:0,includeEnd:false}),
  'proactive.due': Object.freeze({type:'due-window',beforeMs:0,afterMs:3600000,includeEnd:true}),
  'push.before-nine': Object.freeze({type:'time-window',startHour:0,endHour:9}),
});
const invalid = () => ({ok:false,satisfied:false,basis:'invalid_condition'});
export function evaluateCondition(args = {}) {
  try { return evaluate(args, 0); } catch { return invalid(); }
}
function evaluate({actor,condition,ctx={},now=Date.now()}={}, depth) {
  if (depth > 16 || !ctx || typeof ctx !== 'object') return invalid();
  if(typeof actor!=='string'||!actor.trim()) return invalid();
  const ms=now instanceof Date?now.getTime():now;
  if(typeof ms!=='number'||!Number.isFinite(ms)) return invalid();
  const rule=typeof condition==='string'?CONDITIONS[condition]:condition;
  if(!rule||typeof rule!=='object'||Array.isArray(rule))return invalid();
  const result=value=>({ok:true,satisfied:value,basis:typeof condition==='string'?condition:rule.type});
  if(rule.type==='all'||rule.type==='any') {
    if(!Array.isArray(rule.conditions)||!rule.conditions.length||rule.conditions.length>32)return invalid();
    const outcomes=rule.conditions.map(child=>evaluate({actor,condition:child,ctx,now:ms}, depth + 1));
    if(outcomes.some(x=>!x.ok))return invalid();
    return result(rule.type==='all'?outcomes.every(x=>x.satisfied):outcomes.some(x=>x.satisfied));
  }
  if(rule.type==='time-window') {
    if(!Number.isInteger(rule.startHour)||!Number.isInteger(rule.endHour)||rule.startHour<0||rule.startHour>23||rule.endHour<0||rule.endHour>24)return invalid();
    const hour=new Date(ms).getHours();
    return result(rule.startHour<=rule.endHour?hour>=rule.startHour&&hour<rule.endHour:hour>=rule.startHour||hour<rule.endHour);
  }
  if(rule.type==='due-window') {
    const due=ctx.dueAt;
    if(typeof due!=='number'||!Number.isFinite(due)||!Number.isFinite(rule.beforeMs)||!Number.isFinite(rule.afterMs)||rule.beforeMs<0||rule.afterMs<0)return invalid();
    return result(ms>=due-rule.beforeMs&&(rule.includeEnd?ms<=due+rule.afterMs:ms<due+rule.afterMs));
  }
  if(rule.type==='scene')return typeof ctx.scene==='string'&&Array.isArray(rule.values)?result(rule.values.includes(ctx.scene)):invalid();
  if(rule.type==='task-state')return typeof ctx.taskStatus==='string'&&Array.isArray(rule.values)?result(rule.values.includes(ctx.taskStatus)):invalid();
  if(rule.type==='memory-change')return typeof ctx.memoryChanged==='boolean'?result(ctx.memoryChanged===true):invalid();
  if(rule.type==='device')return {ok:false,satisfied:false,basis:'device_context_unavailable'};
  return invalid();
}