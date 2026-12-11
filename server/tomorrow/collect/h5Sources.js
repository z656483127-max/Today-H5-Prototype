import {createMessageStore,createConversationStore} from '../messageStore.js';
import {createMemoryStore} from '../memory.js';
import {readVoiceNotes,resolveVoiceNotesPath} from '../voiceNoteStore.js';
import {readArtifact,artifactRoot,legacyArtifactRoot} from '../generate/service.js';
import fs from 'node:fs';
import path from 'node:path';
// H5 源探测（probe + 今日计数）——采集状态/前端数据源管理页的数据来源
// 契约：docs/plan/collect-h5-limit.md（H5 能采全采；统计只读不写）
import { storeForOwner } from '../authn/ownerStore.js';
import { createCalendarStore } from '../calendarStore.js';
import { businessDayKey } from '../businessDay.js';
import { listSourceRuns } from '../../store/sourceRuns.js';
import { sourceRunsEnabled } from '../pipelineFlags.js';

// 链路① P0-2：最近 sourceRuns（只读；开关关闭返回 null，status 响应不多字段）。
export function recentSourceRuns(actor, { env = process.env, limit = 5 } = {}) {
  if (!sourceRunsEnabled(env)) return null;
  try {
    const result = listSourceRuns({ actor, limit });
    return result.ok ? result.items : null;
  } catch {
    return null;
  }
}

function dayKeyOf(v) {
  if (v == null) return null;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const t = Date.parse(s);
  return Number.isFinite(t) ? businessDayKey(t) : null;
}

// 卡 D6（E13）：读面抛错必须显式（unavailable + note），不得吞错伪装 active+0。
// safeCount 返回错误信息（null=成功）；"无记录"（读面正常且为空）仍报 active+0，两者区分。
function safeCount(fn) {
  try { fn(); return null; } catch (error) { return String((error && error.message) || error).slice(0, 200); }
}

// 每源返回 { status, itemCountToday, lastCollectedAt }
export function probeH5Sources(actor, {env=process.env, nowMs=Date.now(), readers={}}={}) {
  if(env.COLLECT_TYPES!=='1')return {enabled:false};
  const today = businessDayKey(nowMs);
  const out = {};
  const owner = (() => { try { return storeForOwner(actor); } catch (_) { return null; } })();
  const cal = (() => { try { return createCalendarStore(); } catch (_) { return null; } })();

  // task
  let taskCount = 0, taskLast = null;
  const taskError = safeCount(() => {
    const rows = owner ? (owner.tasks.list({ limit: 200 }) ?? []) : [];
    for (const t of rows) {
      const d = dayKeyOf(t.createdAt ?? t.dueAt);
      if (d === today) { taskCount++; if (!taskLast || (t.createdAt > taskLast)) taskLast = t.createdAt; }
    }
  });
  out.task = { status: owner ? (taskError ? 'unavailable' : 'active') : 'unavailable', itemCountToday: taskError ? 0 : taskCount, lastCollectedAt: taskError ? null : taskLast, ...(taskError ? { note: taskError } : {}) };

  // calendar
  let calCount = 0, calLast = null;
  const calError = safeCount(() => {
    let rows = [];
    if (cal && typeof cal.listChecked === 'function') {
      const r = cal.listChecked({ actor });
      if (!r.ok) throw new Error(r.error);
      rows = r.entries;
    } else if (cal) rows = cal.list({ actor }) ?? [];
    for (const c of rows) {
      const d = dayKeyOf(c.date ?? c.startAt ?? c.occurredAt);
      if (d === today) { calCount++; if (!calLast || (c.date > calLast)) calLast = c.date; }
    }
  });
  out.calendar = { status: cal ? (calError ? 'unavailable' : 'active') : 'unavailable', itemCountToday: calError ? 0 : calCount, lastCollectedAt: calError ? null : calLast, ...(calError ? { note: calError } : {}) };

  const load={
    chat:()=>{const conversations=createConversationStore().list({actor});if(!conversations.ok)throw Error(conversations.code);const store=createMessageStore(),rows=[];for(const id of new Set(['main',...conversations.conversations.map(c=>c.conversationId)])){let cursor;do{const page=store.list({actor,conversationId:id,limit:50,...(cursor?{cursor}:{})});if(!page.ok)throw Error(page.code);rows.push(...page.items);cursor=page.nextCursor;}while(cursor);}return rows;},
    memory:()=>{const r=createMemoryStore().profileSnapshot(actor);if(!r.ok)throw Error(r.code);return r.state.facts.filter(f=>f.certainty!=='denied'&&(f.expiresAt==null||f.expiresAt>nowMs));},
    voice:()=>{const r=readVoiceNotes({actor,filePath:resolveVoiceNotesPath(env)},Infinity);if(!r.ok)throw Error(r.code);return r.items;},
    file:()=>{const hashes=new Set();for(const root of new Set([artifactRoot({env}),legacyArtifactRoot()])){let entries;try{entries=fs.readdirSync(path.join(root,Buffer.from(actor).toString('base64url')));}catch(e){if(e.code==='ENOENT')continue;throw e;}for(const h of entries)if(/^[A-Za-z0-9_-]{64}$/.test(h))hashes.add(h);}return [...hashes].map(h=>{const r=readArtifact(actor,h,{env});if(!r.ok)throw Error(r.code);return r.meta;});},
    mcp:()=>{throw Error('无已核实的账号级 MCP 清单读面；fixtures 不作为真实连接');}
  };
  for(const source of ['chat','memory','file','voice','mcp']){
    try{if(typeof actor!=='string'||!actor.trim())throw Error('缺账号');const rows=(readers[source]??load[source])(actor);if(!Array.isArray(rows))throw Error('读面无有效清单');let count=0,last=null;for(const row of rows){const raw=row.ts??row.createdAt??row.at;const ms=typeof raw==='number'?raw:Date.parse(raw);if(!Number.isFinite(ms)||ms>nowMs)continue;const at=new Date(ms).toISOString();if(businessDayKey(ms)===today)count++;if(ms<=nowMs&&(!last||at>last))last=at;}out[source]={status:'active',itemCountToday:count,lastCollectedAt:last,note:source==='file'?'仅已落盘生成产物，不包括尚无权威清单的上传附件':source==='voice'?'仅已确认语音记录，不代表所有通话':'按现有账号读面统计'};
    }catch(e){out[source]={status:'unavailable',itemCountToday:0,lastCollectedAt:null,note:String(e.message)};}
  }
  out.device={status:'unavailable',itemCountToday:0,lastCollectedAt:null,note:'无持久化设备采集记录，不把访问冒充采集'};

  return { dayKey: today, todayTotal: Object.values(out).reduce((sum,s)=>sum+s.itemCountToday,0), sources: out };
}
