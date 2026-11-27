import {verifyRequestSession} from '../p5/auth.js';
import {guardOwner} from './actor.js';

// Shared single-owner demo boundary, also used before streaming or parsing writes.
export function ownerSession(request) {
  const session=verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const gate=guardOwner(session);
  const headers={'Cache-Control':'private, no-store','Vary':'x-p5-session'};
  if(!gate.ok)return {ok:false,response:Response.json({object:'error',code:gate.status===401?'demo.unauthorized':'demo.forbidden',message:gate.error},{status:gate.status,headers})};
  return {ok:true,actor:session.actor,headers};
}

export function readForOwner(request, read) {
  const session=ownerSession(request);
  if(!session.ok)return session.response;
  try {
    const result=read(session.actor);
    if(result instanceof Response){for(const [key,value] of Object.entries(session.headers))result.headers.set(key,value);return result;}
    return Response.json(result,{headers:session.headers});
  } catch {
    return Response.json({object:'error',code:'store.unavailable',message:'数据读取失败，请重试'},{status:503,headers:session.headers});
  }
}
