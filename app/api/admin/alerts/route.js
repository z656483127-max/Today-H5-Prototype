import {requireAdmin} from '../../../../server/tomorrow/application/admin.js';
import {isSameOriginMutation} from '../../../../server/tomorrow/authn/index.js';
import {parseJsonObject} from '../../../../server/tomorrow/parseJsonObject.js';
import watch from '../../../../server/tomorrow/loopWatch.cjs';
import provider from '../../../../server/tomorrow/providerHealth.cjs';

export const dynamic = 'force-dynamic';
const reply = (data,status=200) => Response.json(data,{status,headers:{'Cache-Control':'private, no-store','Vary':'Cookie'}});

export function GET(request) {
  const admin = requireAdmin(request);
  if (!admin.ok) return reply({code:admin.code},admin.status);
  return reply({provider:provider.snapshot(),alerts:watch.loopAlertSnapshot()});
}

export async function POST(request) {
  const admin = requireAdmin(request);
  if (!admin.ok) return reply({code:admin.code},admin.status);
  if (!isSameOriginMutation(request)) return reply({code:'authn.origin'},403);
  const input=await parseJsonObject(request,{maxBytes:1024});
  if (!input.ok) return reply(input.error,input.status);
  const id=input.body.id;
  if (typeof id!=='string'||!id||id.length>256) return reply({code:'invalid_id'},400);
  const result=watch.ackAlert(id,admin.ownerId);
  return reply(result,result.status);
}
