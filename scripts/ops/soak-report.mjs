// Local operator: node scripts/ops/soak-report.mjs <data-directory> [hours]
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export function report(dir,hours=24,now=Date.now()){
  if(!Number.isFinite(hours)||hours<=0||hours>168) throw Error('Invalid soak duration');
  const start=now-hours*3600000;
  const provider=[];
  const samples={api:[],stability:[]};
  for(const file of fs.readdirSync(dir)){
    const m=/^(api|stability|provider)-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(file);
    if(!m||m[2]<new Date(start).toISOString().slice(0,10)) continue;
    for(const line of fs.readFileSync(path.join(dir,file),'utf8').trim().split('\n')){
      const row=JSON.parse(line);
      if(row.at>=start&&row.at<=now) (m[1]==='provider'?provider:samples[m[1]]).push(row);
    }
  }
  const failures={};
  for(const row of samples.stability) for(const [name,ok] of Object.entries(row.checks))
    if(!ok) failures[name]=(failures[name]||0)+1;
  const sum=key=>samples.api.reduce((n,row)=>n+row[key],0);
  const rss=samples.api.sort((a,b)=>a.at-b.at).map(row=>row.rss);
  const gap=rows=>{
    const times=[start,...rows.map(row=>row.at).sort((a,b)=>a-b),now];
    return Math.max(...times.slice(1).map((t,i)=>t-times[i]));
  };
  const restarts=samples.api.filter((row,i,rows)=>i && row.instance!==rows[i-1].instance).length;
  const limited=samples.api.reduce((n,row)=>n+(row.limited||0),0);
  const providerErrors=provider.filter(row=>row.reason!=='ok').length;
  const valid=samples.api.every(row=>row.instance && ['count','errors','limited','slow','rss'].every(k=>
    Number.isSafeInteger(row[k]) && row[k]>=0)) && samples.stability.every(row=>
      ['service','provider','backup','nightly','tomorrow','tomorrowWal','app','appWal','disk'].every(key=>typeof row.checks[key]==='boolean'));
  const complete=valid && Object.values(samples).every(rows=>rows.length>0 && gap(rows)<=180000);
  return {hours,complete,restarts,limited,providerCalls:provider.length,providerErrors,
    providerFailureRate:provider.length?providerErrors/provider.length:null,checks:samples.stability.length,failures,requests:sum('count'),
    errors:sum('errors'),slow:sum('slow'),rssStart:rss[0],rssEnd:rss.at(-1),rssPeak:rss.length?Math.max(...rss):null};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const result=report(process.argv[2],Number(process.argv[3]||24));
  console.log(JSON.stringify(result));
  if(!result.complete||result.restarts||result.providerErrors||result.limited||result.errors||Object.keys(result.failures).length) process.exitCode=1;
}
