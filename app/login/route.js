import { authnEnabled, authenticateRequest } from '@/server/tomorrow/authn/index.js';
import { renderLoginPage, safeNext } from './view.js';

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
    const url = new URL(request.url);
    const session = authenticateRequest(request);
    if (session.ok) {
      // 已登录访问 /login：跳回目标页。
      // 用相对路径而不是 new URL(..., request.url)——服务端监听 0.0.0.0 时
      // request.url 的 host 是内部的 0.0.0.0:3803，浏览器跳过去打不开
      // （公网/反代/隧道下 admin 会表现为"登录不上"）。相对 Location 由浏览器按当前源解析。
      const nextPath = safeNext(url.searchParams.get('next'));
      return new Response(null, {
        status: 302,
        headers: { Location: nextPath, 'Cache-Control': 'private, no-store' },
      });
    }

    return new Response(renderLoginPage({
      error: url.searchParams.get('error'),
      next: url.searchParams.get('next'),
    }), { headers });
  } catch {
    return new Response(renderLoginPage({ unavailable: true }), { status: 503, headers });
  }
}
