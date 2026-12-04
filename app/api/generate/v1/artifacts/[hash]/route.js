import {verifyOwnerRequest,gateOwnerRequest} from '@/server/tomorrow/ownerRead';
import {readArtifact} from '@/server/tomorrow/generate/service';
export const dynamic='force-dynamic';
export async function GET(request,{params}){
 if(process.env.GENERATE_BYPASS!=='1')return Response.json({code:'generate.disabled'},{status:404});
 const session=verifyOwnerRequest(request),gate=gateOwnerRequest(session);if(!gate.ok)return Response.json({code:gate.code},{status:gate.status});
 const {hash}=await params;const r=readArtifact(session.actor,hash);if(!r.ok)return Response.json({code:r.code},{status:404});
 const attachment=new URL(request.url).searchParams.get('dl')==='1'||r.artifact.previewUrl===null;
 return new Response(r.buffer,{headers:{'Content-Type':r.artifact.mime,'Content-Disposition':(attachment?'attachment':'inline')+"; filename*=UTF-8''"+encodeURIComponent(r.meta.filename),'Cache-Control':'private, no-store','Vary':'Cookie, x-p5-session','X-Content-Type-Options':'nosniff'}});
}
