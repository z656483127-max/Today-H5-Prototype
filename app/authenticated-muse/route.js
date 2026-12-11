import { readFileSync } from 'node:fs';
import path from 'node:path';
import { authnEnabled, authenticateRequest } from '@/server/tomorrow/authn/index.js';
import { assembleTomorrowPage } from './assemble.js';
import { renderAuthenticatedMuse, renderLogin } from './view.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'Vary': 'Cookie',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
};

export function GET(request) {
  if (!authnEnabled()) return new Response(null, { status: 404, headers });

  try {
    const session = authenticateRequest(request);
    if (!session.ok) {
      const unavailable = session.status >= 500;
      return new Response(renderLogin(unavailable), { status: unavailable ? 503 : 200, headers });
    }

    // 账号模式仍需“整页源码”做既有安全改写；先把外置的 6 个页面脚本按文档顺序装回，
    // 再交给 view.js。这样账号注入路径的行为与拆分前一致，页面本身仍是结构 + script src。
    const source = assembleTomorrowPage(readFileSync(path.join(process.cwd(), 'public/tomorrow.html'), 'utf8'));
    return new Response(renderAuthenticatedMuse(source, session), { headers });
  } catch {
    return new Response(renderLogin(true), { status: 503, headers });
  }
}
