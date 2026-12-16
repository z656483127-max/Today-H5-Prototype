// IDs must be new in this actor's storage and correlated to this turn.
async function readActions(page) {
  const result=await page.evaluate(async()=>{
    const [events,tasks]=await Promise.all(['events','tasks'].map(name=>
      window.TomorrowAPI.get('/api/tomorrow/'+name+'?limit=50&verify='+Date.now())));
    if(!Array.isArray(events?.items)||!Array.isArray(tasks?.items)) return null;
    return {events:events.items,tasks:tasks.items};
  });
  if(!result) throw Error('Nightly action readback unavailable');
  return result;
}
function verified(before,after,sse,mark){
  const events=[];
  for(const block of sse.split(/\r?\n\r?\n/)){
    const name=block.match(/^event:\s*([^\r\n]+)/m)?.[1];
    const payload=block.match(/^data:\s*(.+)$/m)?.[1];
    if(name&&payload) events.push([name,JSON.parse(payload)]);
  }
  const turn=events.find(([name])=>name==='turn.completed')?.[1];
  if(!turn || events.some(([name])=>name==='turn.failed')) return false;
  const fresh=(domain,row)=>row.id && String(row.title||'').includes(mark) &&
    !before[domain].some(old=>old.id===row.id);
  return after.events.some(row=>fresh('events',row) && events.some(([name,r])=>
    name==='event.created' && r.event?.id===row.id && r.event.start===row.start)) ||
    (turn.tools?.includes('task_create') && after.tasks.some(row=>fresh('tasks',row))) || false;
}
module.exports={readActions,verified};
