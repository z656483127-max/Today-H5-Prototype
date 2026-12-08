import {storeForOwner} from '@/server/tomorrow/application/persistence';
import {readForOwner} from '@/server/tomorrow/ownerRead';
export const dynamic='force-dynamic';
// Files are a local task-output projection, not a recovered independent cloud contract.
export async function GET(request) {
  return readForOwner(request,(actor)=>{
    const store=storeForOwner(actor);
    const files=[];
    for(const task of store.tasks.list({limit:100})) {
      for(const f of task.outputFiles || [])files.push({filename:f.filename,url:f.url,type:f.type,iconName:f.iconName,sizeBytes:f.sizeBytes,title:f.title,summary:f.summary,taskName:task.name,taskId:task.id});
    }
    return {object:'list',data:files,total:files.length};
  });
}
