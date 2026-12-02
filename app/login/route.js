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
      const destination = new URL(safeNext(url.searchParams.get('next')), request.url);
      // NOTE: Response.redirect() returns immutable headers in this
      // runtime, so build the 302 manually instead of mutating them.
      return new Response(null, {
        status: 302,
        headers: { Location: destination.toString(), 'Cache-Control': 'private, no-store' },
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
