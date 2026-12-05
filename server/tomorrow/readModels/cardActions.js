import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { storeForOwner } from '../authn/ownerStore.js';
import { withFileLock } from '../fileLock.js';
import { persistStateAtomic } from '../feedback.js';

export const readCardTask = (actor, id) => storeForOwner(actor).tasks.get(id);
const file = () => path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(),'data'),'card-actions.json');
export function cardReceiptCommand(actor, input, create, pendingConfirmation=false) {
  const target=file();
  return withFileLock(target,()=>{
    let state;
    try { state=JSON.parse(fs.readFileSync(target,'utf8')); }
    catch(e){if(e.code!=='ENOENT')throw e;state={version:1,receipts:[]};}
    if(state.version!==1 || !Array.isArray(state.receipts)) throw Error('invalid card action store');
    let row;
    if(create){
      const id='ca-'+createHash('sha256').update(JSON.stringify([actor,input.requestId])).digest('hex');
      row=state.receipts.find(r=>r.id===id);
      if(row){
        if(row.actor!==actor || row.taskId!==input.taskId || row.type!==input.type || row.revision!==input.revision || row.url!==input.url)
          return {ok:false,status:409,code:'card.action_conflict'};
        return {ok:true,receipt:row,duplicate:true};
      }
      // A3：pendingConfirmation=true 时只登记待确认意图（state=pending_confirmation），
      // 不构成可执行回执；确认（cardActionConfirmCommand）后才翻转为 prepared。
      row={...input,id,actor,state:pendingConfirmation?'pending_confirmation':'prepared',createdAt:Date.now(),expiresAt:Date.now()+300000};
      state.receipts.push(row);
    }else{
      row=state.receipts.find(r=>r.id===input.receiptId && r.actor===actor && r.taskId===input.taskId);
      if(!row)return {ok:false,status:404,code:'card.receipt_not_found'};
      if(row.revision!==input.revision)return {ok:false,status:409,code:'card.task_changed'};
      if(row.state!=='prepared')return row.outcome===input.outcome?{ok:true,receipt:row,duplicate:true}:{ok:false,status:409,code:'card.receipt_conflict'};
      if(Date.now()>=row.expiresAt)return {ok:false,status:410,code:'card.action_expired'};
      const allowed=row.type==='web.open'?['opened','blocked']:['filled','blocked'];
      if(!allowed.includes(input.outcome))return {ok:false,status:400,code:'card.invalid_outcome'};
      row.outcome=input.outcome;row.state='browser_reported';row.reportedAt=Date.now();
    }
    const saved=persistStateAtomic(target,state);
    if(!saved.ok)throw Error('card action write failed');
    return {ok:true,receipt:row,duplicate:false};
  });
}
// A3 确认回执命令：把 pending_confirmation 意图翻转为可执行 prepared 回执。
// 绑定 requestId+actor+taskId，复验 revision 与有效期；未确认、内容变化、过期一律拒绝；
// 已 prepared/reported 的行幂等返回（不构成新的授权）。
export function cardActionConfirmCommand(actor, input) {
  const target=file();
  return withFileLock(target,()=>{
    let state;
    try { state=JSON.parse(fs.readFileSync(target,'utf8')); }
    catch(e){if(e.code!=='ENOENT')throw e;state={version:1,receipts:[]};}
    if(state.version!==1 || !Array.isArray(state.receipts)) throw Error('invalid card action store');
    const id='ca-'+createHash('sha256').update(JSON.stringify([actor,input.requestId])).digest('hex');
    const row=state.receipts.find(r=>r.id===id && r.actor===actor && r.taskId===input.taskId);
    if(!row)return {ok:false,status:404,code:'card.confirmation_not_found'};
    if(row.revision!==input.revision)return {ok:false,status:409,code:'card.task_changed'};
    if(row.state==='prepared'||row.state==='browser_reported')return {ok:true,receipt:row,duplicate:true};
    if(row.state!=='pending_confirmation')return {ok:false,status:409,code:'card.receipt_conflict'};
    if(Date.now()>=row.expiresAt)return {ok:false,status:410,code:'card.action_expired'};
    row.state='prepared';row.consented=true;row.confirmedAt=Date.now();
    const saved=persistStateAtomic(target,state);
    if(!saved.ok)throw Error('card action write failed');
    return {ok:true,receipt:row,duplicate:false};
  });
}
