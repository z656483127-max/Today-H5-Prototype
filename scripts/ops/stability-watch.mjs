// Invoke from the existing StabilityWatch task once per minute. No mutations
// to services here: recovery belongs to the canonical Windows restart scripts.
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import watch from '../../server/tomorrow/loopWatch.cjs';
import provider from '../../server/tomorrow/providerHealth.cjs';

export function diskChecks(dir,backup,now=Date.now()){
  const result={};
  try {
    const {bavail,bsize}=fs.statfsSync(dir);
    result.disk=bavail*bsize>=2*1024**3;
  } catch {result.disk=false;}
  try {
    const entries=fs.readdirSync(backup).filter(f=>/^tomorrow-backup-.*\.zip$/i.test(f));
    result.backup=entries.some(f=>{
      const stat=fs.lstatSync(path.join(backup,f));
      return stat.isFile() && stat.size>22 && stat.mtimeMs<=now && now-stat.mtimeMs<30*3600000;
    });
  } catch {result.backup=false;}
  for(const name of ['app','tomorrow']){
    const file=path.join(dir,name+'.sqlite');
    let db;
    try {
      db=new DatabaseSync(file,{readOnly:true});
      result[name]=db.prepare('PRAGMA quick_check(1)').get().quick_check==='ok'
        && !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table'").get();
      result[name+'Wal']=(fs.statSync(file+'-wal',{throwIfNoEntry:false})?.size||0)<512*1024**2;
    } catch {result[name]=false;} finally {db?.close();}
  }
  return result;
}

export async function sample({env=process.env,backup,nightly,runAt,now=Date.now(),fetchImpl=fetch}){
  const dir=env.STORE_DATA_DIR;
  if(!dir || !path.isAbsolute(dir) || !backup || !path.isAbsolute(backup)) throw Error('Absolute data and backup directories required');
  const file=path.join(dir,'stability.json');
  let prev={};
  if(fs.existsSync(file)) prev=JSON.parse(fs.readFileSync(file,'utf8'));
  const checks=diskChecks(dir,backup,now);
  checks.nightly=nightly==='0' && now>=runAt && now-runAt<30*3600000;
  const model=provider.snapshot(env);
  checks.provider=model.status==='ok' && now>=model.at && now-model.at<86400000;
  try {
    const r=await fetchImpl('http://127.0.0.1:3803/api/health',{redirect:'error',signal:AbortSignal.timeout(5000)});
    checks.service=r.ok && (await r.json()).status==='ok';
  } catch { checks.service=false; }
  const failures={};
  for(const [name,ok] of Object.entries(checks)){
    failures[name]=ok?0:(prev.failures?.[name]||0)+1;
    if(!ok && (failures[name]===1 || failures[name]%60===0)){
      const sent=await watch.reportLoopAlert({name:'stability.'+name,status:'failing',failures:failures[name],note:'check_failed'},{env,now,fetchImpl});
      if(!sent.persisted) throw Error('Alert persistence failed');
    }
  }
  const row={at:now,checks,failures};
  fs.writeFileSync(file+'.tmp',JSON.stringify(row),{mode:0o600});
  fs.renameSync(file+'.tmp',file);
  fs.appendFileSync(path.join(dir,'stability-'+new Date(now).toISOString().slice(0,10)+'.jsonl'),JSON.stringify(row)+'\n',{mode:0o600});
  return row;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [, ,backup,nightly,when]=process.argv;
  try {
    const row=await sample({backup,nightly,runAt:Number(when)});
    console.log(JSON.stringify(row));
    if(Object.values(row.checks).includes(false)) process.exitCode=1;
  }catch{console.error('Stability check failed'); process.exitCode=2;}
}
