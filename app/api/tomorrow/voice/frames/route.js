import { ownerWriteSession, readForOwner } from '@/server/tomorrow/ownerRead';
import { parseJsonObjectText } from '@/server/tomorrow/parseJsonObject';
import { saveVideoFrame, listVideoFrames, clearVideoFrames } from '@/server/tomorrow/application/videoFrames';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export function GET(request){ return readForOwner(request,actor=>listVideoFrames(actor)); }
export async function POST(request){
  const session=ownerWriteSession(request);if(!session.ok)return session.response;
  const reader=request.body?.getReader();if(!reader)return Response.json({ok:false,code:'frame.empty'},{status:400});
  let size=0;const chunks=[];
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>140000){await reader.cancel();return Response.json({ok:false,code:'frame.too_large'},{status:413});}chunks.push(value);}
    const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    const parsed=parseJsonObjectText(new TextDecoder().decode(bytes));if(!parsed.ok)return Response.json(parsed.error,{status:400});
    const result=saveVideoFrame({...parsed.body,actor:session.actor,env:process.env,now:Date.now()});
    const {note,...body}=result;
    return Response.json({...body,...(note?{frame:{id:note.id,type:note.type,capturedAt:note.capturedAt,sha256:note.sha256,bytes:note.bytes}}:{})},{status:result.ok?200:result.code==='frame.rate_limited'?429:result.code==='storage_error'?503:400,headers:session.headers});
  } catch {return Response.json({ok:false,code:'frame.read_failed'},{status:400});}
  finally{reader.releaseLock();}
}

export function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const result = clearVideoFrames(session.actor);
  return Response.json(result, { status: result.ok ? 200 : result.code === 'storage_error' ? 503 : 400, headers: session.headers });
}
