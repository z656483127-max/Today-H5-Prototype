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

// 北京日历日（与 feedBatches 同一口径 en-CA + Asia/Shanghai）：全站「今天」边界是北京日。
// 修复（跨日反例）：此前用 toISOString().slice(0,10)（UTC 日界）——北京凌晨 00:30 前的事件
// 会被算到昨天、23:59 后被算到明天，今日计数跨日错位。
const beijingDay = (() => {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
  return (value) => {
    const parts = Object.fromEntries(f.formatToParts(value).map((p) => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  };
})();
function dayKeyOf(v) {
  if (v == null) return null;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10); /* 日历日期串本身已是日历日，原样保留 */
  const t = Date.parse(s);
  return Number.isFinite(t) ? beijingDay(t) : null;
}

function safeCount(fn) {
  try { return fn(); } catch (_) { return 0; }
}

// 每源返回 { status, itemCountToday, lastCollectedAt }
export function probeH5Sources(actor, {env=process.env, nowMs=Date.now(), readers={}}={}) {
  if(env.COLLECT_TYPES!=='1')return {enabled:false};
  const today = beijingDay(nowMs);
  const out = {};
  const owner = (() => { try { return storeForOwner(actor); } catch (_) { return null; } })();
  const cal = (() => { try { return createCalendarStore(); } catch (_) { return null; } })();

  // task
  let taskCount = 0, taskLast = null;
  safeCount(() => {
    const rows = owner ? (owner.tasks.list({ limit: 200 }) ?? []) : [];
    for (const t of rows) {
      const d = dayKeyOf(t.createdAt ?? t.dueAt);
      if (d === today) { taskCount++; if (!taskLast || (t.createdAt > taskLast)) taskLast = t.createdAt; }
    }
  });
  out.task = { status: owner ? 'active' : 'unavailable', itemCountToday: taskCount, lastCollectedAt: taskLast };

  // calendar
  let calCount = 0, calLast = null;
  safeCount(() => {
    const rows = cal ? (cal.list({ actor }) ?? []) : [];
    for (const c of rows) {
      const d = dayKeyOf(c.date ?? c.startAt ?? c.occurredAt);
      if (d === today) { calCount++; if (!calLast || (c.date > calLast)) calLast = c.date; }
    }
  });
  out.calendar = { status: cal ? 'active' : 'unavailable', itemCountToday: calCount, lastCollectedAt: calLast };

  const load={
    chat:()=>{const conversations=createConversationStore().list({actor});if(!conversations.ok)throw Error(conversations.code);const store=createMessageStore(),rows=[];for(const id of new Set(['main',...conversations.conversations.map(c=>c.conversationId)])){let cursor;do{const page=store.list({actor,conversationId:id,limit:50,...(cursor?{cursor}:{})});if(!page.ok)throw Error(page.code);rows.push(...page.items);cursor=page.nextCursor;}while(cursor);}return rows;},
    memory:()=>{const r=createMemoryStore().profileSnapshot(actor);if(!r.ok)throw Error(r.code);return r.state.facts.filter(f=>f.certainty!=='denied'&&(f.expiresAt==null||f.expiresAt>nowMs));},
    voice:()=>{const r=readVoiceNotes({actor,filePath:resolveVoiceNotesPath(env)},Infinity);if(!r.ok)throw Error(r.code);return r.items;},
    file:()=>{const hashes=new Set();for(const root of new Set([artifactRoot({env}),legacyArtifactRoot()])){let entries;try{entries=fs.readdirSync(path.join(root,Buffer.from(actor).toString('base64url')));}catch(e){if(e.code==='ENOENT')continue;throw e;}for(const h of entries)if(/^[A-Za-z0-9_-]{64}$/.test(h))hashes.add(h);}return [...hashes].map(h=>{const r=readArtifact(actor,h,{env});if(!r.ok)throw Error(r.code);return r.meta;});},
    mcp:()=>{throw Error('无已核实的账号级 MCP 清单读面；fixtures 不作为真实连接');}
  };
  for(const source of ['chat','memory','file','voice','mcp']){
    try{if(typeof actor!=='string'||!actor.trim())throw Error('缺账号');const rows=(readers[source]??load[source])(actor);if(!Array.isArray(rows))throw Error('读面无有效清单');let count=0,last=null;for(const row of rows){const raw=row.ts??row.createdAt??row.at;const ms=typeof raw==='number'?raw:Date.parse(raw);if(!Number.isFinite(ms)||ms>nowMs)continue;const at=new Date(ms).toISOString();if(beijingDay(ms)===today)count++;if(ms<=nowMs&&(!last||at>last))last=at;}out[source]={status:'active',itemCountToday:count,lastCollectedAt:last,note:source==='file'?'仅已落盘生成产物，不包括尚无权威清单的上传附件':source==='voice'?'仅已确认语音记录，不代表所有通话':'按现有账号读面统计'};
    }catch(e){out[source]={status:'unavailable',itemCountToday:0,lastCollectedAt:null,note:String(e.message)};}
  }
  out.device={status:'unavailable',itemCountToday:0,lastCollectedAt:null,note:'无持久化设备采集记录，不把访问冒充采集'};

  return { dayKey: today, todayTotal: Object.values(out).reduce((sum,s)=>sum+s.itemCountToday,0), sources: out };
}
