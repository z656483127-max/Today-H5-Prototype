import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from './feedback.js';

import { brakeRecordOf } from './presentation/notificationHold.js';
export { BRAKE_RULES, brakeRuleForCode, brakeRecordOf, withBrake } from './presentation/notificationHold.js';

const validId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 512 && !value.includes('\0');
const fail = () => ({ok:false,code:'brake.storage_error',message:'刹车协商记录不可用，请稍后重试'});
const invalid = () => ({ok:false,code:'brake.invalid_input',message:'需要有效的账号与任务编号'});
const signature = gate => typeof gate?.contextKey === 'string' ? gate.contextKey : null;
const clock = now => typeof now === 'function' ? now() : now;
export const brakePath = () => process.env.TOMORROW_BRAKE_PATH || path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(),'data'),'brake.json');

export function createBrakeStore({filePath=brakePath(),now=Date.now}={}) {
  const evaluated = new Map();
  const key = (actor,taskId) => JSON.stringify([actor,taskId]);
  const read = () => {
    let state;
    try {state=JSON.parse(fs.readFileSync(filePath,'utf8'));}
    catch(error) {if(error.code==='ENOENT')return {version:1,overrides:[]};throw error;}
    if(state?.version!==1 || !Array.isArray(state.overrides) || state.overrides.some(row=>
      !validId(row?.actor)||!validId(row?.taskId)||!Number.isFinite(Date.parse(row.acceptedAt))||
      (row.contextKey!==null&&typeof row.contextKey!=='string')||
      (row.expiresAt!==null&&!Number.isFinite(Date.parse(row.expiresAt))))) throw new Error('Invalid brake state');
    if(new Set(state.overrides.map(row=>key(row.actor,row.taskId))).size!==state.overrides.length)throw new Error('Duplicate brake override');
    return state;
  };
  const active = (row,gate) => row && row.contextKey===signature(gate) &&
    (row.expiresAt===null || clock(now)<Date.parse(row.expiresAt));
  const evaluate = ({actor,taskId,gate}={}) => {
    const record=brakeRecordOf({taskId,gate});if(!record)return null;
    evaluated.set(key(actor,taskId),gate);
    const row=read().overrides.find(row=>row.actor===actor&&row.taskId===taskId);
    return active(row,gate) ? {...record,hold:false,overridden:true,acceptedAt:row.acceptedAt} : record;
  };
  return {
    evaluate,
    listOverrides({actor}={}) {return read().overrides.filter(row=>row.actor===actor).map(row=>({...row}));},
    acceptManualOverride({actor,taskId,gate,expiresAt=null}={}) {
      if(!validId(actor)||!validId(taskId)||(expiresAt!==null&&!Number.isFinite(Date.parse(expiresAt))))return invalid();
      try {
        return withFileLock(filePath,()=>{
          const state=read(),basis=gate||evaluated.get(key(actor,taskId));
          const current=state.overrides.find(row=>row.actor===actor&&row.taskId===taskId);
          const contextKey=signature(basis);
          const duplicate=!!current && current.contextKey===contextKey && active(current,basis);
          const override=duplicate?current:{actor,taskId,acceptedAt:new Date(clock(now)).toISOString(),contextKey,expiresAt};
          if(!duplicate){
            state.overrides=state.overrides.filter(row=>!(row.actor===actor&&row.taskId===taskId));state.overrides.push(override);
            if(!persistStateAtomic(filePath,state).ok)return fail();
          }
          const record=brakeRecordOf({taskId,gate:basis||{hold:true,code:'unclassified',reason:'你明确要求这条应该告诉你，后续仍可重新评估'}});
          return {ok:true,override:{...override},record:{...record,hold:false,overridden:true},duplicate};
        });
      } catch {return fail();}
    },
    revoke({actor,taskId}={}) {
      if(!validId(actor)||!validId(taskId))return invalid();
      try {return withFileLock(filePath,()=>{
        const state=read(),before=state.overrides.length;
        state.overrides=state.overrides.filter(row=>!(row.actor===actor&&row.taskId===taskId));
        if(state.overrides.length===before)return {ok:true,removed:false};
        return persistStateAtomic(filePath,state).ok?{ok:true,removed:true}:fail();
      });} catch{return fail();}
    },
  };
}

export const acceptManualOverride = input => createBrakeStore().acceptManualOverride(input);
