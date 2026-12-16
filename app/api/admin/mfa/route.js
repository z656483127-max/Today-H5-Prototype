import { requireAdmin } from '../../../../server/tomorrow/application/admin.js';
import { adminFactor } from '../../../../server/tomorrow/authn/index.js';
import { parseJsonObject } from '../../../../server/tomorrow/parseJsonObject.js';

export const dynamic='force-dynamic';
export const runtime='nodejs';
const headers={'Cache-Control':'private, no-store',Vary:'Cookie'};
function reply(result) {
  return result.ok ? Response.json(result,{headers}) :
    Response.json({object:'error',code:result.code,message:result.error},{headers,status:result.status});
}
export async function POST(request) {
  const admin=requireAdmin(request);
  if(!admin.ok) return reply(admin);
  const parsed=await parseJsonObject(request,{maxBytes:4096});
  if(!parsed.ok) return Response.json(parsed.error,{headers,status:parsed.status});
  return reply(await adminFactor(request,admin,parsed.body));
}
