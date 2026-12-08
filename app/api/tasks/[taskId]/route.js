import {storeForOwner} from '@/server/tomorrow/application/persistence';
import {readForOwner} from '@/server/tomorrow/ownerRead';
export const dynamic='force-dynamic';

// Direct lookup avoids list limits. Access policy matches protected Tomorrow reads.
export async function GET(request,{params}) {
  const {taskId}=await params;
  return readForOwner(request,(actor)=>{
    const store=storeForOwner(actor);
    const task=store.tasks.get(taskId);
    if(!task)return Response.json({object:'error',code:'task.not_found',message:'task not found'},{status:404});
    return {object:'task',data:task};
  });
}
