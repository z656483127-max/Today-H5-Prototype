import {verifyRequestSession} from '../p5/auth.js';
import {guardOwner} from './actor.js';

// Single-owner demo boundary. A session is not a production login or row ownership model.
export function readForOwner(request, read) {
  const session=verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const gate=guardOwner(session);
  const headers={'Cache-Control':'private, no-store','Vary':'x-p5-session'};
  if(!gate.ok)return Response.json({object:'error',code:gate.status===401?'demo.unauthorized':'demo.forbidden',message:gate.error},{status:gate.status,headers});
  try {
    const result=read(session.actor);
    if(result instanceof Response){for(const [key,value] of Object.entries(headers))result.headers.set(key,value);return result;}
    return Response.json(result,{headers});
  } catch {
    return Response.json({object:'error',code:'store.unavailable',message:'数据读取失败，请重试'},{status:503,headers});
  }
}
