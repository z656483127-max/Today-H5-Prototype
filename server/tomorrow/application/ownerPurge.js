// Owner erasure inventory. Runtime data only; protected legacy .data/store.json is excluded.
import fs from 'node:fs';
import path from 'node:path';
import {managementPartition} from '../../store/managementPreferences.js';
import {withFileLock} from '../fileLock.js';
import {persistStateAtomic} from '../../../lib/atomicJson.js';
import {artifactRoot} from '../generate/service.js';
import {createTckBundleStore,defaultTckDir} from '../../tck/store/index.mjs';
import {agentTaskBudgetPath} from '../budget/agentTaskBudget.js';
// F4 存储性能线：运行账按账号分片时，分片文件也要按归属人删干净（旧单文件仍由 jsonDomains 的 run-ledger 剥离）。
import {runLedgerShardPath} from '../runtime/runLedger.js';
import {purgeMessagesSqlite} from '../messageStore.js';
import {purgeUsageSqlite} from '../usageLedger.js';
import {purgeAgentTasksSqlite,agentTasksPath} from '../agentTasks/store.js';
// E0 第 2 批（2026-12-11）：tomorrow.sqlite 里的记忆行按 owner 删（删除指纹 erasures 按现有口径保留）。
import {purgeMemorySqlite,memoryPath} from '../memory/backend.js';

const jsonDomains = [
 ['feedback','TOMORROW_STATE_PATH','tomorrow-state.json'],
 ['calendar','TOMORROW_CALENDAR_PATH','calendar.json'],
 ['routines','TOMORROW_ROUTINES_PATH','routines.json'],
 ['proactive','TOMORROW_PROACTIVE_PATH','proactive-queue.json'],
 ['push','PUSH_SUBSCRIPTIONS_PATH','push-subscriptions.json'],
 ['voice','TOMORROW_VOICE_NOTES_PATH','voice-notes.json'],
 ['video',null,'video-frames.json'],
 ['automation','TOMORROW_AUTOMATION_PATH','automations.json'],
 ['brake','TOMORROW_BRAKE_PATH','brake.json'],
 ['capacity','TOMORROW_CAPACITY_LOG_PATH','capacity-log.json'],
 ['delivery','TOMORROW_DELIVERY_PATH','delivery-states.json'],
 ['quota','TOMORROW_QUOTA_PATH','engagement-quota.json'],
 ['dynamics','TOMORROW_DYNAMICS_PATH','dynamics-state.json'],
 ['extract','TOMORROW_EXTRACT_PATH','extract-pending.json'],
 ['x9','TOMORROW_X9_PATH','x9.json'],
 ['ask','TOMORROW_ASK_LOG_PATH','ask-log.json'],
 ['asks','TOMORROW_ASKS_PATH','asks.json'], // 问答卡 v2 提问/回答记录（含用户原话答案），cc 2026-12-06 补
 // A2 会话索引收敛（inf 审计 2026-12-08）：convos.json 是旁聊标题/删除的会话索引（messages.json 只有内容，
 // 没有这张表）；此前 purge 清单漏了它，删号后仍残留已删账号的旁聊标题行。
 ['convos','TOMORROW_CONVOS_PATH','convos.json'],
 ['scene','TOMORROW_SCENE_PATH','scene-state.json'],
 ['x9feed','TOMORROW_X9FEED_PATH','x9feed.json'],
 ['suppression','TOMORROW_SUPPRESSION_PATH','suppression-rules.json'],
 ['card-actions',null,'card-actions.json'],
 ['usage','TOMORROW_USAGE_PATH','usage.json'],
 ['wake','TOMORROW_WAKE_PATH','judge-wake.json'],
 ['profile','TOMORROW_PROFILE_PATH','person-profile.json'],
 ['nightly','TOMORROW_NIGHTLY_RUNS_PATH','nightly-runs.json'],
 ['verifier','TOMORROW_VERIFIER_PATH','verifier-log.json'], // A4 检查员日志
 ['proactive-shadow','TOMORROW_PROACTIVE_SHADOW_PATH','proactive-shadow.json'], // A2 主动开口影子日志
 ['semantic-shadow','TOMORROW_SEMANTIC_SHADOW_PATH','semantic-shadow.json'], // 任务卡 20261217-02 P1 语义判断影子日志（不含原文），按 actor 剥除
 ['agent-tasks','TOMORROW_AGENT_TASKS_PATH','agent-tasks.json'], // 后台任务（主控派的任务说明/过程/结果），cc 2026-12-08
 ['memory-files','TOMORROW_MEMORY_FILES_PATH','memory-files.json'], // 文件读进记忆（他上传的原文），cc 2026-12-09
 ['chat-files','TOMORROW_CHAT_FILES_PATH','chat-files.json'], // 对话附件副本（解析出的文字，7 天），cc 2026-12-10
 ['timing-feedback','TOMORROW_TIMING_FEEDBACK_PATH','timing-feedback.json'], // 提醒时机反馈（Today wasTimingRight），cc 2026-12-09
 ['capability-usage','TOMORROW_CAP_USAGE_PATH','capability-usage.json'], // 能力用量账（底座第一期），cc 2026-12-10
 ['run-ledger','TOMORROW_RUN_LEDGER_PATH','run-ledger.json'],
 ['eval-inbox','TOMORROW_EVAL_INBOX_PATH','eval-inbox.json'],
 ['nomemory','TOMORROW_NOMEMORY_PATH','nomemory.json'],
 ['owner-flags','TOMORROW_OWNER_FLAGS_PATH','owner-flags.json'], // 账号级小开关（打扰预算重置时间），cc 2026-12-10 // 「这次聊天不记」开关（按会话），cc 2026-12-10 // 失败样本回流候选箱（含他当轮原话前 300 字），cc 2026-12-10 // 运行账（底座第二期），cc 2026-12-10
 ['plan','TOMORROW_PLAN_STORE_PATH','plan-runs.json'], // 计划运行状态（底座第三期 C 线），cc 2026-12-10
 ['work-artifacts','TOMORROW_WORK_ARTIFACTS_PATH','work-artifacts.json'], // 工作域产物登记表（2026-12-14 工作闭环），按 owner 清除
 ['work-followups','TOMORROW_WORK_FOLLOWUPS_PATH','work-followups.json'], // 第二轮 P0-1 追问跟进 pending，按 owner 清除
 ['work-notifications','TOMORROW_WORK_NOTIFICATIONS_PATH','work-notifications.json'], // 第二轮 P0-3 到点投递记录，按 owner 清除
 ['judgments',null,'judgments.json'], // W3 判断留痕可选新记录（2026-12-14），按 actor 剥除；派生判断不落盘无需清
 ['memory-embeddings','TOMORROW_SEMANTIC_EMBEDDINGS_PATH','memory-embeddings.json'], // W1 语义索引（2026-12-14）：owners[actor] 向量+文本 hash，按 owner 剥离（派生物，可重建）
 ['json-store',null,'app.db.json'],
];
const dataDir=env=>env.STORE_DATA_DIR||path.join(process.cwd(),'data');
const belongs=(row,owner)=>row&&typeof row==='object'&&(['actor','ownerId','owner_id','owner'].some(k=>row[k]===owner||row[k]===managementPartition(owner))||row.feedback?.actor===owner);
function strip(value,owner,partition) {
 if(Array.isArray(value))return value.filter(row=>!belongs(row,owner)).map(row=>strip(row,owner,partition));
 if(!value||typeof value!=='object')return value;
 return Object.fromEntries(Object.entries(value).filter(([key,row])=>key!==owner&&key!==partition&&!belongs(row,owner)).map(([key,row])=>[key,strip(row,owner,partition)]));
}
function purgeJson(name,file,owner) {
 if(!fs.existsSync(file))return {name,removed:0,skipped:true};
 try{return withFileLock(file,()=>{
 if(path.resolve(file)===path.resolve(process.cwd(),'.data/store.json'))throw Error('protected legacy store');
 const state=JSON.parse(fs.readFileSync(file,'utf8'));
 if(!state||typeof state!=='object'||Array.isArray(state)||(state.version!==undefined&&state.version!==1))throw Error('unsupported state');
 const next=strip(state,owner,managementPartition(owner));
 if(JSON.stringify(state)===JSON.stringify(next))return {name,removed:0};
 const result=persistStateAtomic(file,next);if(!result.ok)throw Error(result.message||'write failed');
 return {name,removed:1}; // Changed file count; row totals belong to each domain's own schema.
 });}catch(error){return {name,failed:true,reason:String(error.message)};}
}
const quote=s=>'"'+s.replaceAll('"','""')+'"';
export function purgeSqlite(file,owner,name='app.sqlite') {
 if(!fs.existsSync(file))return {name,removed:0,skipped:true};
 let db;
 try {
 const {DatabaseSync}=process.getBuiltinModule('node:sqlite');db=new DatabaseSync(file);db.exec('PRAGMA busy_timeout=1500; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON;');
 const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r=>r.name);
 const cols=new Map(tables.map(t=>[t,new Set(db.prepare('PRAGMA table_info('+quote(t)+')').all().map(r=>r.name))]));
 let removed=0;
 const del=sql=>{removed+=Number(db.prepare(sql).run(owner).changes);};
 // Child tables without their own owner column must be erased before their parent.
 if(cols.get('tasks')?.has('owner_id')){
 if(cols.get('task_attempts')?.has('task_id')){
 if(cols.get('task_events')?.has('attempt_id'))del('DELETE FROM task_events WHERE attempt_id IN (SELECT id FROM task_attempts WHERE task_id IN (SELECT id FROM tasks WHERE owner_id=?))');
 del('DELETE FROM task_attempts WHERE task_id IN (SELECT id FROM tasks WHERE owner_id=?)');
 }
 }
 if(cols.get('tomorrow_events')?.has('actor'))for(const [table,columns] of cols)if(table!=='tomorrow_events'&&columns.has('event_id')&&!['owner_id','actor','ownerId'].some(k=>columns.has(k)))del('DELETE FROM '+quote(table)+' WHERE event_id IN (SELECT event_id FROM tomorrow_events WHERE actor=?)');
 for(const [table,columns] of cols){
 const keys=['owner_id','actor','ownerId'].filter(k=>columns.has(k));
 if(!keys.length)continue;
 const owners=[owner,managementPartition(owner)];
 const conditions=keys.map(k=>quote(k)+' IN (?,?)').join(' OR ');
 removed+=Number(db.prepare('DELETE FROM '+quote(table)+' WHERE '+conditions).run(...keys.flatMap(()=>owners)).changes);
 }
 db.exec('COMMIT');return {name,removed};
 }catch(error){try{db?.exec('ROLLBACK');}catch{}return {name,failed:true,reason:String(error.message)};}finally{db?.close();}
}
function purgeArtifacts(root,owner,name) {
 try {
 const absolute=path.resolve(root),target=path.join(absolute,Buffer.from(owner).toString('base64url'));
 if(path.dirname(target)!==absolute||target===absolute)throw Error('unsafe owner path');
 if(!fs.existsSync(target))return {name,removed:0,skipped:true};
 // Never follow a root/owner junction into a different owner's or unrelated directory.
 if(fs.lstatSync(absolute).isSymbolicLink()||fs.lstatSync(target).isSymbolicLink())throw Error('artifact symlink refused');
 if(path.dirname(fs.realpathSync(target))!==fs.realpathSync(absolute))throw Error('artifact boundary mismatch');
 fs.rmSync(target,{recursive:true,force:false});return {name,removed:1};
 }catch(error){return {name,failed:true,reason:String(error.message)};}
}
function purgeTck(owner,env) {
 try { const r=createTckBundleStore({dir:defaultTckDir(env)}).purgeOwner({ownerId:owner}); return {name:'tck',removed:r.removed}; }
 catch(error){ return {name:'tck',failed:true,reason:String(error.message)}; }
}
function dropFtsSidecar(env) {
 const file=(env.TOMORROW_MEMORY_PATH||path.join(dataDir(env),'memory.json'))+'.fts.sqlite';
 if(!fs.existsSync(file))return {name:'memory-fts',removed:0,skipped:true};
 try{ for(const f of [file,file+'-wal',file+'-shm']) if(fs.existsSync(f)) fs.rmSync(f,{force:true}); return {name:'memory-fts',removed:1}; }
 catch(error){ return {name:'memory-fts',failed:true,reason:String(error.message)}; }
}
// F4：运行账分片（run-ledger.json.d/<actorHash>.json）一个文件只装一个人，直接删；旧单文件里的行另由 purgeJson 剥。
function purgeRunLedgerShard(env,owner) {
 const file=env.TOMORROW_RUN_LEDGER_PATH||path.join(dataDir(env),'run-ledger.json');
 const target=runLedgerShardPath(file,owner);
 try{
  if(!fs.existsSync(target))return {name:'run-ledger-shard',removed:0,skipped:true};
  return withFileLock(target,()=>{
   if(!fs.existsSync(target))return {name:'run-ledger-shard',removed:0,skipped:true};
   fs.rmSync(target,{force:true});return {name:'run-ledger-shard',removed:1};
  });
 }catch(error){return {name:'run-ledger-shard',failed:true,reason:String(error.message)};}
}
export function purgeAdditionalDomains(owner,env) {
 const domains=[];
 for(const [name,key,filename] of jsonDomains){
 let file=env[key]||path.join(dataDir(env),filename);
 if(name==='nightly'&&!env[key])file=path.join(path.dirname(env.TOMORROW_MEMORY_PATH||path.join(dataDir(env),'memory.json')),filename);
 if(name==='extract'&&!env[key])file=path.join(env.STORE_DATA_DIR||env.LEGACY_STORE_DIR||path.join(process.cwd(),'.data'),filename);
 domains.push(purgeJson(name,file,owner));
 if(name==='feedback')domains.push(purgeJson('feedback-authn',/\.json$/i.test(file)?file.replace(/\.json$/i,'.authn.json'):file+'.authn.json',owner));
 }
 domains.push(purgeSqlite(env.TOMORROW_BILLING_DB||path.join(dataDir(env),'billing.sqlite'),owner,'billing.sqlite'));
 // 预算账本（task.run #14 + A5 检查员/影子/关系抽取子账）：路径推导与预算模块同源（agentTaskBudgetPath）。
 // 账本结构 {version:1,actors:{[actor]:{day,runs,tokens,jobs}}}，通用 strip 会按 owner/管理分区键剥离。
 domains.push(purgeJson('agent-task-budget',agentTaskBudgetPath(env),owner));
 // 数据地图补漏（cc 2026-12-10，docs/plan/DATA-MAP）：
 //  · relation-rejects.json：拒收的关系边留痕，带他原话前 60 字 → 按 owner 剥离（路径口径同 memory/relationRejects.js）
 //  · brief-schedule.json / tck-pregenerate.json：早晚简报与今日卡预生成的调度状态（按 actor 记当天跑没跑、运行摘要）
 //  · memory.json.fts.sqlite：记忆全文检索侧车，存着事实正文——记忆清除后整份删掉，下次读按 digest 自动重建
 domains.push(purgeJson('relation-rejects',path.join(env.STORE_DATA_DIR||env.LEGACY_STORE_DIR||path.join(process.cwd(),'.data'),'relation-rejects.json'),owner));
 domains.push(purgeJson('brief-schedule',env.TOMORROW_BRIEF_SCHEDULE_PATH||path.join(dataDir(env),'brief-schedule.json'),owner));
 domains.push(purgeJson('tck-pregenerate',path.join(dataDir(env),'tck-pregenerate.json'),owner));
 domains.push(dropFtsSidecar(env));
 domains.push(purgeRunLedgerShard(env,owner));
 // E0 第 4 批：tomorrow.sqlite 里迁过来的后台任务
 domains.push((()=>{const r=purgeAgentTasksSqlite(owner,{filePath:agentTasksPath(env),dbPath:env.TOMORROW_SQLITE_PATH||null});return r.ok?{name:'tomorrow-sqlite-agent-tasks',removed:r.removed}:{name:'tomorrow-sqlite-agent-tasks',failed:true,code:r.code};})());
 // E0 第 2 批：tomorrow.sqlite 里的记忆（facts/histories/profiles/…）；erasures 删除指纹保留
 domains.push((()=>{const r=purgeMemorySqlite(owner,{filePath:memoryPath(env),dbPath:env.TOMORROW_SQLITE_PATH||null});return r.ok?{name:'tomorrow-sqlite-memory',removed:r.removed}:{name:'tomorrow-sqlite-memory',failed:true,code:r.code};})());
 // E0 第 3 批：tomorrow.sqlite 里迁过来的用量账
 domains.push((()=>{const r=purgeUsageSqlite(owner,env);return r.ok?{name:'tomorrow-sqlite-usage',removed:r.removed}:{name:'tomorrow-sqlite-usage',failed:true,code:r.error};})());
 // E0 存储迁移（2026-12-11）：tomorrow.sqlite 里迁过来的消息（双写 / 只读写 SQLite 时）按 owner 删；库不存在 = 没东西可删
 domains.push((()=>{const mp=env.TOMORROW_MESSAGES_PATH||path.join(dataDir(env),'messages.json');const r=purgeMessagesSqlite(owner,{filePath:mp,dbPath:env.TOMORROW_SQLITE_PATH||path.join(path.dirname(mp),'tomorrow.sqlite')});return r.ok?{name:'tomorrow-sqlite',removed:r.removed}:{name:'tomorrow-sqlite',failed:true,code:r.code};})());
 domains.push(purgeArtifacts(artifactRoot({env}),owner,'artifacts'));
 domains.push(purgeArtifacts(path.join(process.cwd(),'server/tomorrow/generate/artifacts'),owner,'legacy-artifacts'));
 // TCK 今日卡：卡片包含对话原文摘录，按归属人删记录/反馈/运行留痕及无人引用的包文件
 domains.push(purgeTck(owner,env));
 return domains;
}
