// No URLs, identity, prompt, headers or exception text. One bounded aggregate
// per active minute. Flush the previous minute on the next completed request.
const fs = require('node:fs');
const path = require('node:path');
const minute = t => Math.floor(t/60000)*60000;
const instance=process.pid+"-"+Math.round(Date.now()-process.uptime()*1000);
let current;
function record(status,ms,now=Date.now(),env=process.env) {
  const at=minute(now);
  if(current && current.at!==at) {
    const dir=env.STORE_DATA_DIR || path.join(process.cwd(),'data');
    fs.mkdirSync(dir,{recursive:true});
    fs.appendFileSync(path.join(dir,'api-'+new Date(current.at).toISOString().slice(0,10)+'.jsonl'),
      JSON.stringify(current)+'\n',{mode:0o600});
    current=null;
  }
  if(!current) current={at,instance,limited:0,count:0,errors:0,slow:0,maxMs:0,rss:process.memoryUsage().rss};
  current.count++;
  current.limited+=Number(status===429);
  current.errors+=Number(status>=500);
  current.slow+=Number(ms>=3000);
  current.maxMs=Math.max(current.maxMs,ms);
  return {...current};
}
function observe(req,res){
  if(!req.url?.startsWith('/api/')) return;
  const start=Date.now();
  res.once('finish',()=>{
    try {record(res.statusCode,Date.now()-start);}
    catch {console.error('[runtime] metrics persistence failed');}
  });
}
module.exports={observe,record};
