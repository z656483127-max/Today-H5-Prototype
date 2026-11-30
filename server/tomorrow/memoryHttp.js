import {NextResponse} from 'next/server';
import {verifyRequestSession} from '../p5/auth.js';
import {guardOwner} from './actor.js';
import {createMemoryStore} from './memory.js';
import {recordMemorySaved} from './events/ingest.js';
const codes={invalid_input:400,not_found:404,forbidden:403,conflict:409,storage_error:503};
export async function memoryRequest(request, method, id) {
  const v=verifyRequestSession(request.headers.get('x-p5-session')||undefined), g=guardOwner(v);
  if(!g.ok)return NextResponse.json({object:'error',message:g.error},{status:g.status});
  const s=createMemoryStore(); let r;
  if(method==='GET') {
    const q=new URL(request.url).searchParams;
    r=id?s.get(v.actor,id):s.list({actor:v.actor,scope:q.get('scope'),theme:q.get('theme'),taskId:q.get('taskId')});
  } else {
    let b;try{b=await request.json();if(!b||typeof b!=='object'||Array.isArray(b))throw Error();}
    catch{return NextResponse.json({object:'error',code:'invalid_input'},{status:400});}
    if(method==='POST'&&(b.factId!==undefined||b.version!==undefined))return NextResponse.json({object:'error',code:'invalid_input',message:'use PATCH for corrections'},{status:400});
    r=method==='DELETE'?s.remove(v.actor,id,b.version):s.save(v.actor,{...b,factId:id});
    // 期一埋点②：记忆写成功 → 深档事件（尽力而为）
    if(method==='POST' && r.ok && r.fact){ try{ recordMemorySaved({ actor: v.actor, fact: r.fact }); }catch(_){ /* 事件丢失只丢溯源 */ } }
  }
  return NextResponse.json(r,{status:r.ok?200:codes[r.code]||500});
}
