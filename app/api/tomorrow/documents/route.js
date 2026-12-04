// GENERATE_BYPASS=1: owner-scoped content-addressed persistence; binary attachment remains compatible.
// Disabled: original render-only path. Artifact references are returned in X-Artifact-* headers.
// 方式：POST /api/tomorrow/documents 先过 ownerWriteSession（authn 会话 + 同源写 + 限流），
//       再解析 JSON 交给 documents/service.renderDocument 生成字节，最后以附件下载返回。
// 类型：请求 { format: 'docx'|'xlsx'|'pptx'|'pdf', title, markdown }；成功返回对应 MIME 的二进制，
//       失败返回统一错误信封 { object:'error', code, message }。
// 时间：请求内即时生成、不缓存（Cache-Control: private, no-store）；不读写历史，不落盘。
// 权重：会话与限流先于解析；非法格式/超长/空正文在渲染前拒绝；任何失败都不返回半成品附件。
// 呈现：Content-Disposition: attachment（含 RFC 5987 中文文件名），X-Content-Type-Options: nosniff。
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { generateArtifact, readArtifact } from '@/server/tomorrow/generate/service';
import { renderDocument } from '@/server/tomorrow/documents/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// RFC 5987：UTF-8 百分号编码，额外转义 encodeURIComponent 不收的 !'()*。
function encodeFilename(filename) {
  return encodeURIComponent(filename).replace(/['()!*]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
}

// 附件头同时给 ASCII 兜底名与 UTF-8 真名，避免中文文件名在旧客户端乱码或注入引号。
function attachmentDisposition(filename) {
  const extension = filename.slice(filename.lastIndexOf('.'));
  const asciiFallback = 'document' + extension;
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeFilename(filename)}`;
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;

  const parsed = await parseJsonObject(request);
  if (!parsed.ok) {
    return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  }

  let generated;
  let result;
  if(process.env.GENERATE_BYPASS==='1' && ['pptx','docx','pdf','xlsx'].includes(parsed.body.format)) {
    generated=await generateArtifact({format:parsed.body.format,payload:{title:parsed.body.title,markdown:parsed.body.markdown},labels:{kind:'unknown'},owner:session.actor,source:'documents.render',turnId:null,nowMs:Date.now()});
    if(generated.ok){const saved=readArtifact(session.actor,generated.artifact.hash);result=saved.ok?{ok:true,buffer:saved.buffer,mime:saved.artifact.mime,filename:saved.artifact.filename}:saved;}
    else result=generated;
  } else result=await renderDocument(parsed.body);
  const headers = new Headers(session.headers);
  headers.set('X-Content-Type-Options', 'nosniff');

  if (!result.ok) {
    headers.set('Content-Type', 'application/json; charset=utf-8');
    return new Response(JSON.stringify({ object: 'error', code: result.code, message: result.message }), {
      status: result.status || 500,
      headers,
    });
  }

  if(generated?.ok){headers.set('X-Artifact-Id',generated.artifact.hash);headers.set('X-Artifact-Hash',generated.artifact.hash);headers.set('X-Artifact-Download-Url',generated.artifact.downloadUrl);}
  headers.set('Content-Type', result.mime);
  headers.set('Content-Disposition', attachmentDisposition(result.filename));
  headers.set('Content-Length', String(result.buffer.length));
  return new Response(new Uint8Array(result.buffer), { status: 200, headers });
}
