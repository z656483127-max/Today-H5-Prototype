import { readFileSync } from 'node:fs';
import path from 'node:path';
import { authnEnabled, authenticateRequest } from '@/server/tomorrow/authn/index.js';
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

    const source = readFileSync(path.join(process.cwd(), 'public/tomorrow.html'), 'utf8');
    return new Response(renderAuthenticatedMuse(source, session), { headers });
  } catch {
    return new Response(renderLogin(true), { status: 503, headers });
  }
}
