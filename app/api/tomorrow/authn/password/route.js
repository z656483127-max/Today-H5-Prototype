import { authnHandlers } from '../../../../../server/tomorrow/authn/http.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export function POST(request) {
  return authnHandlers.password(request);
}
