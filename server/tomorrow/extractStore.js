// 记忆抽取「待确认队列」（gateway 接线 · 2026-11-30）
// 记忆抽取模型/规则产出的候选先落这里，等用户确认（确认→POST /api/tomorrow/memory 落库；不对→移除）。
// 设计约束：候选不自动落库；队列只存"待确认"，已确认/已否决即删；同一文本去重。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { persistStateAtomic } from './feedback.js';
import { withFileLock } from './fileLock.js';
import { candidatePipelineEnabled, getPublishedSource, publishCandidate, withdrawPublishedTarget } from './candidatePipeline.js';
import { EVIDENCE_TTL_MS } from './evidenceChain.js';
import { routeCandidate } from './router.js';

const DATA_DIR = process.env.STORE_DATA_DIR || process.env.LEGACY_STORE_DIR || path.join(process.cwd(), '.data');
const FILE = process.env.TOMORROW_EXTRACT_PATH || path.join(DATA_DIR, 'extract-pending.json');

const CAP_PER_ACTOR = 100;

function read() {
  try {
    const state = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (state?.version !== 1 || !Array.isArray(state.pending) ||
        !state.pending.every(p => p && typeof p.actor === 'string' && p.actor &&
          typeof p.id === 'string' && p.id && typeof p.text === 'string')) {
      throw new Error('候选存储格式或版本不受支持');
    }
    const keys = state.pending.map(p => JSON.stringify([p.actor, p.id]));
    if (new Set(keys).size !== keys.length) throw new Error('候选编号重复');
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, pending: [] };
    throw error;
  }
}

function mutate(change) {
  try {
    return withFileLock(FILE, () => {
      const state = read();
      const result = change(state);
      if (result.ok === false) return result;
      const write = persistStateAtomic(FILE, state);
      if (!write.ok) throw new Error(write.message);
      return result;
    });
  } catch (error) {
    return { ok: false, code: 'extract.storage_error',
      message: error.code === 'EEXIST' ? '候选存储正忙，请重试' : '候选存储不可用，未保存更改' };
  }
}

export function listPending(actor, { limit = 20 } = {}) {
  if (!actor) return [];
  const owned = read().pending.filter((p) => p.actor === actor);
  if (!candidatePipelineEnabled()) return owned.slice(-limit).reverse();
  const active = owned.filter(p => {
    const prior = getPublishedSource({actor,sourceKind:'memory_extract',sourceId:p.admissionSourceId || p.id + ':' + p.type});
    if (!prior.ok) throw new Error(prior.code);
    return prior.publication?.ok && publicationFresh(prior.publication).ok;
  });
  return active.slice(-limit).reverse();
}

export function addPending(actor, facts, options = {}) {
  if (!actor || !Array.isArray(facts) || !facts.length) return { ok: true, added: 0 };
  const {originText = ''} = options;
  return mutate(state => candidatePipelineEnabled()
    ? appendAdmittedCandidates(state, actor, facts, options)
    : appendCandidates(state, actor, facts, originText));
}

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function publicationFresh(publication) {
  if (!publication?.ok || !publication.payload) return publication;
  const route = routeCandidate({id:publication.candidateId,...publication.payload},{now:Date.now()});
  return route.lane === 'refuse' ? {...publication,ok:false,lane:'refuse',code:'candidate.refused',
    reasonCode:route.reasonCode,status:422,message:'候选已失效，不能用旧来源重放恢复'} : publication;
}

// Enabled path: retain the original evidence and first observation time, including retries
// after a JSON write failure. This is a pending-confirmation domain, never a confirmed fact.
function appendAdmittedCandidates(state, actor, facts, {originText = '', originId = null, observedAt} = {}) {
  const admissions = [];
  let added = 0;
  const observed = observedAt ?? new Date().toISOString();
  for (const f of facts) {
    const text = String(f?.text || '').trim();
    if (!text) return {ok:false,code:'admission.rejected',reasonCode:'empty_fact',message:'候选需要非空的事实原文',added:0,candidateAdmissions:admissions};
    const scope = f.scope || 'global';
    const subject = ['self','agent','other'].includes(f.subject) ? f.subject : 'self';
    const type = f.type === 'taboo' ? 'taboo' : 'fact';
    const existing = state.pending.find(p => p.actor === actor && p.text === text &&
      (p.scope || 'global') === scope && (p.subject || 'self') === subject);
    const keepExisting = existing && (type !== 'taboo' || existing.type === 'taboo');
    const candidate = keepExisting ? {...existing} : {
      id:existing?.id || 'ex-' + digest([actor,originId || originText,text,scope,subject,type]).slice(0,32),
      actor,text,type,scope,domain:f.domain || null,subject,
      certainty:['stated','confirmed','inferred'].includes(f.certainty) ? f.certainty : 'inferred',
      source:f.source || '对话抽取（待确认）',originText:String(originText || ''),at:observed,
    };
    // The same pending id may be upgraded from ordinary memory to a taboo instruction.
    // That is a new intent/version, while an ordinary replay must not erase the taboo.
    const sourceId = candidate.admissionSourceId || candidate.id + ':' + candidate.type;
    const prior = getPublishedSource({actor,sourceKind:'memory_extract',sourceId});
    if (!prior.ok) return {...prior,added:0,candidateAdmissions:admissions};
    let admission = prior.publication ? publicationFresh(prior.publication) : null;
    if (!admission) {
      const expiry = new Date(Date.parse(candidate.at) + EVIDENCE_TTL_MS);
      const freshUntil = Number.isFinite(expiry.getTime()) ? expiry.toISOString() : null;
      admission = publishCandidate({actor,sourceKind:'memory_extract',sourceId,
        source:{id:sourceId,name:candidate.source,certainty:candidate.certainty,confirmed:false,
          subject:candidate.subject,scope:candidate.scope,type:candidate.type},
        payload:{fact:candidate.text,evidences:[{text:candidate.originText,observedAt:candidate.at}],freshUntil},
        // A user's taboo instruction is a request awaiting confirmation, not banned content.
        target:{type:'memory_extract',id:candidate.id},
      });
    } else if (admission.payload) {
      candidate.at = admission.payload.evidences?.[0]?.observedAt || candidate.at;
      candidate.originText = admission.payload.evidences?.[0]?.text || candidate.originText;
    }
    admissions.push(admission);
    if (!admission.ok) return {...admission,added:0,candidateAdmissions:admissions};
    candidate.admissionSourceId = sourceId;
    candidate.candidateId = admission.candidateId;
    if (existing) state.pending.splice(state.pending.indexOf(existing),1);
    else added++;
    state.pending.push(candidate);
  }
  const owned = state.pending.filter(p => p.actor === actor);
  if (owned.length > CAP_PER_ACTOR) {
    const keep = new Set(owned.slice(-CAP_PER_ACTOR));
    state.pending = state.pending.filter(p => p.actor !== actor || keep.has(p));
  }
  // Publication precedes the JSON commit. On write failure the caller sees an error;
  // an orphan queue record is not a task and cannot enter the Feed/push task read model.
  return {ok:true,added,candidateAdmissions:admissions};
}

function appendCandidates(state, actor, facts, originText) {
  const nowIso = new Date().toISOString();
  let added = 0;
  for (const f of facts) {
    const text = String((f && f.text) || '').trim();
    if (!text) continue;
    const scope = f.scope || 'global';
    const subject = ['self', 'agent', 'other'].includes(f.subject) ? f.subject : 'self';
    const type = f.type === 'taboo' ? 'taboo' : 'fact';
    const existing = state.pending.find(p => p.actor === actor && p.text === text &&
      (p.scope || 'global') === scope && (p.subject || 'self') === subject);
    // A later explicit "别再提" must survive an earlier ordinary extraction of the same text.
    if (existing && (type !== 'taboo' || existing.type === 'taboo')) continue;
    const candidate = {
      id: existing?.id || 'ex-' + randomUUID(),
      actor,
      text,
      type,
      scope,
      domain: f.domain || null,
      subject,
      certainty: ['stated', 'confirmed', 'inferred'].includes(f.certainty) ? f.certainty : 'inferred',
      source: f.source || '对话抽取（待确认）',
      originText: String(originText || '').slice(0, 500),
      at: nowIso,
    };
    if (existing) state.pending.splice(state.pending.indexOf(existing), 1);
    else added++;
    state.pending.push(candidate);
  }
  const owned = state.pending.filter(p => p.actor === actor);
  if (owned.length > CAP_PER_ACTOR) {
    const keep = new Set(owned.slice(-CAP_PER_ACTOR));
    state.pending = state.pending.filter(p => p.actor !== actor || keep.has(p));
  }
  return { ok: true, added };
}

export function removePending(actor, id) {
  return mutate(state => {
    if (candidatePipelineEnabled()) {
      const withdrawal = withdrawPublishedTarget({actor,targetType:'memory_extract',targetId:id});
      if (!withdrawal.ok) return withdrawal;
    }
    const before = state.pending.length;
    state.pending = state.pending.filter((p) => !(p.actor === actor && p.id === id));
    return { ok: true, removed: before !== state.pending.length };
  });
}

export function clearPending(actor) {
  return mutate(state => {
    if (candidatePipelineEnabled()) {
      for (const candidate of state.pending.filter(p => p.actor === actor)) {
        const withdrawal = withdrawPublishedTarget({actor,targetType:'memory_extract',targetId:candidate.id});
        if (!withdrawal.ok) return withdrawal;
      }
    }
    state.pending = state.pending.filter((p) => p.actor !== actor);
    return { ok: true };
  });
}
