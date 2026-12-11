// U9 记忆页【关于我自己】读口（2026-12-11）：GET → { object:'memoryAboutMe', items:[{factId,text,kind,title,at}] }
// 内容就是"它替你办成的事"（任务完成 / 文件生成 / 提醒送达），与对话注入的【关于我自己】段（memory/inject.js ③）
// 读同一批 subject='agent' 事实——记忆页不再只有"我答应的"，也看得见"我办成的"。
// 注：本文件被测试直接 import（deps 注入可测），故用相对路径。
import { ownerSession } from '../../../../../server/tomorrow/ownerRead.js';
import { listAccomplishments } from '../../../../../server/tomorrow/memory/accomplishments.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request, context = {}, deps = {}) {
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  const raw = Number(new URL(request.url).searchParams.get('limit'));
  const limit = Math.min(Math.max(Number.isFinite(raw) && raw > 0 ? raw : 20, 1), 50);
  const items = (deps.aboutMe ?? listAccomplishments)(session.actor, { limit });
  return Response.json(
    { object: 'memoryAboutMe', items },
    { headers: { ...session.headers, 'Cache-Control': 'private, no-store' } },
  );
}
