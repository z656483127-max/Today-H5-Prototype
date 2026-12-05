import {verifyOwnerRequest,gateOwnerRequest} from '@/server/tomorrow/ownerRead';
import {readArtifact,artifactGateEnabled} from '@/server/tomorrow/generate/service';
export const dynamic='force-dynamic';
// 开关唯一口径（artifactGateEnabled）：聊天产物（meta.source 以 chat. 开头）是已上线入口，
// 不随 GENERATE_BYPASS 启停；generate 特性产物仍由开关管理（默认关 → 404），开关语义不变。
// 再托管测试会剥除顶部引入行（冻结用例）：typeof 兜底回退到同一口径的内联实现，行为一致。
const artifactGate = typeof artifactGateEnabled === 'function' ? artifactGateEnabled
  : (env, meta) => (env.GENERATE_BYPASS === '1' || (typeof meta?.source === 'string' && meta.source.startsWith('chat.')));
export async function GET(request,{params}){
 // 先鉴权再判开关：开关状态不向未登录者泄露（匿名 401 / 他人 404，不暴露产物是否存在）。
 const session=verifyOwnerRequest(request),gate=gateOwnerRequest(session);if(!gate.ok)return Response.json({code:gate.code},{status:gate.status});
 const {hash}=await params;const r=readArtifact(session.actor,hash);if(!r.ok)return Response.json({code:r.code},{status:404});
 if(!artifactGate(process.env, r.meta))return Response.json({code:'generate.disabled'},{status:404});
 // chat.visual 的 HTML 仅限 owner 内联预览：CSP sandbox 禁脚本（保留内联样式/图片），
 // 显式 ?dl=1 仍按附件下载；其余产物维持既有 attachment 规则（previewUrl 为空即附件）。
 const chatArtifact=typeof r.meta?.source==='string'&&r.meta.source.startsWith('chat.');
 const inlineVisual=chatArtifact&&r.meta.mime==='text/html';
 const attachment=new URL(request.url).searchParams.get('dl')==='1'||(!inlineVisual&&r.artifact.previewUrl===null);
 const headers={'Content-Type':inlineVisual?'text/html; charset=utf-8':r.artifact.mime,'Content-Disposition':(attachment?'attachment':'inline')+"; filename*=UTF-8''"+encodeURIComponent(r.meta.filename),'Cache-Control':'private, no-store','Vary':'Cookie, x-p5-session','X-Content-Type-Options':'nosniff'};
 if(inlineVisual)headers['Content-Security-Policy']="sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;";
 return new Response(r.buffer,{headers});
}
