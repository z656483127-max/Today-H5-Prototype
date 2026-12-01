import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const NOTIFY_POLICIES = Object.freeze(['always', 'if_action']);
export const automationPath = () => process.env.TOMORROW_AUTOMATION_PATH || path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(),'data'),'automations.json');
export const validTime = n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 8.64e15;
export const validId = s => typeof s === 'string' && !!s.trim() && s.length <= 256 && !s.includes('\0');

export function readAutomations(filePath = automationPath()) {
  let state;
  try { state = JSON.parse(fs.readFileSync(filePath,'utf8')); }
  catch(error) { if(error.code === 'ENOENT') return {version:1,automations:[]}; throw error; }
  if(state?.version !== 1 || !Array.isArray(state.automations) || state.automations.some(row =>
    !validId(row?.id) || !validId(row?.actor) || !validId(row?.taskId))) throw new Error('invalid automation store');
  const keys = state.automations.map(row => JSON.stringify([row.actor,row.id]));
  if(new Set(keys).size !== keys.length) throw new Error('duplicate automation identity');
  return state;
}

export function occurrenceOf(row, now) {
  if(!validTime(now) || row.enabled !== true || !NOTIFY_POLICIES.includes(row.notifyPolicy)) return null;
  if(row.lastTriggeredAt != null && (typeof row.lastTriggeredAt !== 'string' || !Number.isFinite(Date.parse(row.lastTriggeredAt)))) throw new Error('invalid trigger receipt');
  if(row.schedule?.type === 'once') {
    const at = typeof row.schedule.executeAt === 'string' ? Date.parse(row.schedule.executeAt) : NaN;
    return Number.isFinite(at) && at <= now ? { at, key:'once:' + new Date(at).toISOString(), due:row.lastTriggeredAt == null } : null;
  }
  if(row.schedule?.type !== 'daily' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(row.schedule.time)) return null;
  const date = new Date(now), [hour,minute] = row.schedule.time.split(':').map(Number);
  const at = new Date(date.getFullYear(),date.getMonth(),date.getDate(),hour,minute).getTime();
  const dayKey = [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
  const previous = row.lastTriggeredAt == null ? null : new Date(row.lastTriggeredAt);
  const already = previous && previous.getFullYear() === date.getFullYear() && previous.getMonth() === date.getMonth() && previous.getDate() === date.getDate();
  return at <= now ? { at, key:'daily:' + dayKey, due:!already } : null;
}

function sorted(value) {
  if(Array.isArray(value)) return value.map(sorted);
  if(!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key,sorted(value[key])]));
}
export const automationTaskDigest = task => createHash('sha256').update(JSON.stringify(sorted({id:task.id,name:task.name,status:task.status,result:task.result}))).digest('hex');

// A staged SQLite candidate alone is not dispatch permission. The JSON receipt must
// confirm the same occurrence, owner, task and result before any consumer can use it.
export function isCommittedAutomation({ actor, sourceId, candidateId, source, task }) {
  const binding = source?.automation;
  if(!binding || !validId(binding.id) || source.id !== 'automation:' + binding.id || typeof binding.occurrence !== 'string'
    || sourceId !== 'automation:' + binding.id + ':' + binding.occurrence || binding.taskDigest !== automationTaskDigest(task)) return false;
  const row = readAutomations().automations.find(row => row.actor === actor && row.id === binding.id);
  return !!row && row.enabled === true && row.taskId === task.id && Array.isArray(row.dispatches) && row.dispatches.some(receipt =>
    receipt.sourceId === sourceId && receipt.candidateId === candidateId && receipt.taskDigest === binding.taskDigest);
}
