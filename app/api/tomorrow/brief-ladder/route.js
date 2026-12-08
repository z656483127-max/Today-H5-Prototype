import { readForOwner } from '@/server/tomorrow/ownerRead';
import { getBriefLadder } from '@/server/tomorrow/application/briefViews';

export const dynamic = 'force-dynamic';

export function GET(request) {
  return readForOwner(request, getBriefLadder);
}
