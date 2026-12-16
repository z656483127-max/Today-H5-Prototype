import { authnEnabled } from '@/server/tomorrow/authn/index.js';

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

  // Legacy bookmark only. The canonical page performs its own live account check.
  // Never forward arbitrary query parameters, session material or an external target.
  const tab = new URL(request.url).searchParams.get('tab');
  const suffix = ['chat','tasks','today','mine','memory'].includes(tab) ? '?tab=' + tab : '';
  return new Response(null, { status: 307, headers: { ...headers, Location:'/tomorrow.html' + suffix } });
}
