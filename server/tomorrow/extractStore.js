import { inferLabels } from './memory/goal.js';
import { isJunkFact } from './memory/autoCommit.js';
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
import { normalizeMemoryTheme } from '../../lib/memory-themes.js';
// KG-06/KG-03：规则版关系抽取的实体校验、开关、拒绝留痕（纯函数/只读旁路，不阻断候选抽取主链路）
import { validatePersonName, isTestActor } from './memory/entityValidate.js';
import { recordRelationRejects } from './memory/relationRejects.js';
// L2 关系时效：跳槽/离职信号（纯函数，与模型抽取共用同一口径）。
import { jobChangeSignal } from './memory/relationExtract.js';
// KG-06 规则版开关（"关得掉"）：与模型抽取共用一个 TOMORROW_RELATION_EXTRACT 闸（默认关，部署值由受管清单注入）。
// KG-01 若要拆出独立的 TOMORROW_RELATION_RULE，只需把这里换成对应判定；本线不新增环境键（env-registry 单一事实源归 KG-01）。
function relationRuleEnabled(env = process.env) {
  return env.TOMORROW_RELATION_EXTRACT === '1';
}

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

export function listPendingActors() {
  return [...new Set(read().pending.map((p) => p.actor))];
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

// R6 P1-1 R2（2026-12-15）：pending hold 治理读口——返回该账号全部候选（文件顺序，旧→新）；
// 不做 limit、不做候选管线过滤，只给 L4 application/extractAutoApply.pruneHeldCandidates 判 TTL/上限用。
// 不改 listPending / GET 既有语义（普通候选照旧读不到未发布的）；不写盘、不改变任何候选字段。
export function listAllPending(actor) {
  if (!actor) return [];
  return read().pending.filter((p) => p.actor === actor);
}

export function addPending(actor, facts, options = {}) {
  if (!actor || !Array.isArray(facts) || !facts.length) return { ok: true, added: 0 };
  const {originText = '', conversationId = null, messageId = null, turnId = null} = options;
  // W3 记忆质量第二轮（2026-12-14）：真实抽取入队（带 originText）前过保守垃圾过滤——碎片/纯时间/纯称呼/测试残留
  // 不进待确认也不进记忆。只挡明显垃圾，拿不准放行；规则与直写 splitForCommit 同一份（memory/autoCommit.js isJunkFact）。
  // 不带 originText 的调用（内部迁移/测试夹具/显式补录）不筛，避免改动非抽取入口的既有语义。
  const filter = typeof originText === 'string' && originText.trim().length > 0;
  // 结构合法才做垃圾过滤：空文本/超长文本必须留给校验层做整批拒绝（t25 契约：前项通过后项为空/超长 → 整批不写 pending）。
  const junkCheckable = (f) => {
    const text = f && typeof f.text === 'string' ? f.text : '';
    return text.trim().length > 0 && text.length <= 2000;
  };
  const kept = filter ? facts.filter((f) => !junkCheckable(f) || !isJunkFact(f && f.text)) : facts;
  const dropped = facts.length - kept.length;
  if (!kept.length) return { ok: true, added: 0, dropped };
  // P0-1 写侧来源（R7.1，additive）：候选带真实会话/消息/轮次上下文（仅非空才写），供确认/自动入库时落到 fact 来源字段。
  const sourceMeta = {
    ...(typeof conversationId === 'string' && conversationId.trim() ? { conversationId: conversationId.trim().slice(0, 100) } : {}),
    ...(typeof messageId === 'string' && messageId.trim() ? { messageId: messageId.trim().slice(0, 120) } : {}),
    ...(typeof turnId === 'string' && turnId.trim() ? { turnId: turnId.trim().slice(0, 100) } : {}),
  };
  const result = mutate(state => candidatePipelineEnabled()
    ? appendAdmittedCandidates(state, actor, kept, { ...options, ...sourceMeta })
    : appendCandidates(state, actor, kept, originText, sourceMeta));
  // 只为兼容旧调用断言：没有筛掉任何候选时返回形状与原实现逐字一致；有筛掉时加性带 dropped。
  return result && typeof result === 'object' && result.ok && dropped > 0 ? { ...result, dropped } : result;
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
function appendAdmittedCandidates(state, actor, facts, {originText = '', originId = null, observedAt, conversationId = null, messageId = null, turnId = null} = {}) {
  const admissions = [];
  let added = 0;
  const observed = observedAt ?? new Date().toISOString();
  for (const f of facts) {
    const text = String(f?.text || '').trim();
    if (!text) return {ok:false,code:'admission.rejected',reasonCode:'empty_fact',message:'候选需要非空的事实原文',added:0,candidateAdmissions:admissions};
    const scope = f.scope || 'global';
    const subject = ['self','agent','other'].includes(f.subject) ? f.subject : 'self';
    // 记忆架构补强 #2：goal 候选保持独立类型（确认入库时按目标类落库）；老数据只有 fact/taboo。
    const labels = f.type === 'taboo' ? {} : inferLabels(text, subject);
    const type = f.type === 'taboo' ? 'taboo' : (f.type === 'goal' || f.goal === true || (f.goal === undefined && labels.goal) ? 'goal' : 'fact');
    const topic = normalizeMemoryTheme(f.topic ?? f.theme ?? labels.topic) || null;
    const goalReason = type === 'goal' && typeof f.goalReason === 'string' ? f.goalReason.slice(0, 80) : null;
    const existing = state.pending.find(p => p.actor === actor && p.text === text &&
      (p.scope || 'global') === scope && (p.subject || 'self') === subject);
    // 同文候选：普通事实不覆盖已有禁忌；但「升级为目标」要落新候选（主题/目标不能因旧候选被吞掉）
    const upgradeToGoal = type === 'goal' && existing && existing.type === 'fact';
    const keepExisting = existing && !upgradeToGoal && (type !== 'taboo' || existing.type === 'taboo');
    const candidate = keepExisting ? {...existing} : {
      id:existing?.id || 'ex-' + digest([actor,originId || originText,text,scope,subject,type]).slice(0,32),
      actor,text,type,scope,domain:f.domain || null,subject,
      ...(topic ? { topic } : {}), ...(goalReason ? { goalReason } : {}),
      ...(Array.isArray(f.conflictWith) && f.conflictWith.length ? { conflictWith: [...new Set(f.conflictWith.filter((x) => typeof x === 'string'))].slice(0, 8) } : {}),
      ...(f.requiresConfirmation ? {requiresConfirmation:true} : {}),
      ...(f.correction === true ? { correction: true } : {}),
      ...(f.timeContext ? { timeContext: f.timeContext } : {}), ...(f.timeUnconfirmed ? { timeUnconfirmed: true } : {}),
      certainty:['stated','confirmed','inferred'].includes(f.certainty) ? f.certainty : 'inferred',
      source:f.source || '对话抽取（待确认）',originText:String(originText || ''),at:observed,
      ...(conversationId ? { conversationId } : {}), ...(messageId ? { messageId } : {}), ...(turnId ? { turnId } : {}),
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

function appendCandidates(state, actor, facts, originText, source = {}) {
  const nowIso = new Date().toISOString();
  let added = 0;
  for (const f of facts) {
    const text = String((f && f.text) || '').trim();
    if (!text) continue;
    const scope = f.scope || 'global';
    const subject = ['self', 'agent', 'other'].includes(f.subject) ? f.subject : 'self';
    const labels = f.type === 'taboo' ? {} : inferLabels(text, subject);
    const type = f.type === 'taboo' ? 'taboo' : (f.type === 'goal' || f.goal === true || (f.goal === undefined && labels.goal) ? 'goal' : 'fact');
    const topic = normalizeMemoryTheme(f.topic ?? f.theme ?? labels.topic) || null;
    const goalReason = type === 'goal' && typeof f.goalReason === 'string' ? f.goalReason.slice(0, 80) : null;
    const existing = state.pending.find(p => p.actor === actor && p.text === text &&
      (p.scope || 'global') === scope && (p.subject || 'self') === subject);
    // A later explicit "别再提" must survive an earlier ordinary extraction of the same text.
    const upgradeToGoal = type === 'goal' && existing && existing.type === 'fact';
    if (existing && !upgradeToGoal && (type !== 'taboo' || existing.type === 'taboo')) continue;
    const candidate = {
      id: existing?.id || 'ex-' + randomUUID(),
      actor,
      text,
      type,
      scope,
      domain: f.domain || null,
      subject,
      ...(topic ? { topic } : {}),
      ...(goalReason ? { goalReason } : {}),
      ...(Array.isArray(f.conflictWith) && f.conflictWith.length ? { conflictWith: [...new Set(f.conflictWith.filter((x) => typeof x === 'string'))].slice(0, 8) } : {}),
      ...(f.requiresConfirmation ? {requiresConfirmation:true} : {}),
      ...(f.correction === true ? { correction: true } : {}),
      ...(f.timeContext ? { timeContext: f.timeContext } : {}),
      ...(f.timeUnconfirmed ? { timeUnconfirmed: true } : {}),
      certainty: ['stated', 'confirmed', 'inferred'].includes(f.certainty) ? f.certainty : 'inferred',
      source: f.source || '对话抽取（待确认）',
      originText: String(originText || '').slice(0, 500),
      at: nowIso,
      ...(source.conversationId ? { conversationId: source.conversationId } : {}),
      ...(source.messageId ? { messageId: source.messageId } : {}),
      ...(source.turnId ? { turnId: source.turnId } : {}),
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

// 「刚说的这个别记」（卡 05 复核 H05）：撤回本对话最近一轮生成、还在待确认的候选（只认同一会话、同一轮、窗口内）。
// 返回被撤回候选的原文（给负反馈指纹用）；不碰已确认的记忆、不碰别的会话。
export function retractLatestTurnPending(actor, conversationId, { now = Date.now(), windowMs = 15 * 60e3 } = {}) {
  if (!actor || !conversationId) return { ok: true, removed: [] };
  const mine = read().pending.filter((p) => p.actor === actor && p.conversationId === conversationId && Number.isFinite(Date.parse(p.at)) && now - Date.parse(p.at) <= windowMs);
  if (!mine.length) return { ok: true, removed: [] };
  const latestAt = Math.max(...mine.map((p) => Date.parse(p.at)));
  const latest = mine.filter((p) => (p.turnId && p.turnId === mine.find((q) => Date.parse(q.at) === latestAt).turnId) || Date.parse(p.at) === latestAt);
  const removed = [];
  for (const p of latest) {
    const r = removePending(actor, p.id);
    if (r && r.ok && r.removed) removed.push(p.text);
  }
  return { ok: true, removed };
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


// ---------- 关系自动抽取（内测判断精准度）：对话里出现"我爸/王总/客户"这类明确关系人
// → 落一条关系边（from=actor, to=称呼/人名, kind=fact, depth 按关系类型）。
// 目的：relationCostOf 的判断此前恒 insufficient_evidence（关系库空）→ nudge/推送只能保守 say_less。
// 不新建概念、不加新数据源——只把对话里本来就有的关系信息落到既有关系图。
// KG-06 降噪（research §3②/§4-问题1）：规则只做"候选生成"，可建节点必须过 entityValidate；
// 英文单词/类别词/测试号/ID 一律拒绝并留痕（relation-rejects.json），不再直接写可见边。
const RELATION_PATTERNS = [
  { re: /我爸|我爸爸|父亲|老妈|我妈|我妈妈|母亲|伴侣|老婆|老公|媳妇|丈夫|妻子|孩子|儿子|女儿/u, depth: 'core', category: 'family' },
  { re: /老板|领导|上司|客户|供应商|合作方|合伙人|投资人/u, depth: 'core', category: 'business' },
  { re: /同事|同学|朋友|邻居|下属|助理/u, depth: 'peripheral', category: 'social' },
];
// 人名/称呼：常见「老王/王总/李经理/张工/小陈」或「我爸/我妈」。
// KG-06：删掉原来的 [A-Z][a-z]{1,12}——任意英文单词（Rust/Business/Meeting…）会被当人名建边，正是噪声根因。
// 英文候选仍会被 CANDIDATE_RE 扫出来送校验器，只是结果是 english 拒绝并留痕（不静默丢）。
const SURNAME = '王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤';
const PERSON_RE = new RegExp('(?:[' + SURNAME + '](?:[总工处师哥姐弟妹叔姨伯]|经理|老师|主任|医生)|老[' + SURNAME + ']|小[' + SURNAME + '])', 'u');
// 候选扫描（含英文词）：只用于"拒绝留痕"，通过校验器的中文称呼才建边。
const CANDIDATE_RE = new RegExp('(?:' + PERSON_RE.source + ')|[A-Z][a-z]{1,12}', 'gu');
const SELF_RELATION_RE = /(?:我爸|我爸爸|父亲|老妈|我妈|我妈妈|母亲|伴侣|老婆|老公|媳妇|丈夫|妻子|孩子|儿子|女儿)/gu;
const DEPTH_RANK = { core: 3, peripheral: 2, stranger: 1 };

export async function extractRelations(actor, text, { env = process.env, at = Date.now() } = {}) {
  if (typeof actor !== 'string' || !actor.trim() || typeof text !== 'string' || !text.trim()) return { added: 0 };
  // KG-06「关得掉」：规则版写边受关系闸控制（显式 RULE 键优先；未配置时跟随 EXTRACT；都未配置=关）。
  if (!relationRuleEnabled(env)) return { added: 0, skipped: 'switch_off' };
  // 测试账号（内测脚本号 own-test-*）不写关系图：否则每次回归都往关系边里灌测试噪声（P0-B 清的就是它）。
  if (isTestActor(actor)) return { added: 0, skipped: 'test_actor' };
  let added = 0;
  let upsert = null;
  let relationStore = null;
  try {
    /* ESM 动态 import（本文件是 ESM，不能用 require） */
    const { createRelationStore } = await import('./relationGraph.js');
    const store = createRelationStore();
    relationStore = store;
    upsert = (input) => store.upsert(actor, input);
  } catch (_) { upsert = null; }
  if (!upsert) return { added: 0 };
  const rejects = [];
  // R-05/G-03 修复：规则边也写「关系叫法」label（同事/老板/朋友…），否则前同事逻辑
  // （markFormerColleagues 只认 label=同事/同僚 的边）对规则边 100% 不生效（线上主流边就是规则边）。
  // 家人不写 label：to 本身就是「我爸/老婆」这类叫法，泛称也没有「前家人」语义。
  const targets = new Map(); // to -> {depth, label}（同人取最亲层级 + 第一个明确关系叫法）
  const put = (to, depth, label = '') => {
    const old = targets.get(to);
    if (!old) { targets.set(to, { depth, label }); return; }
    targets.set(to, {
      depth: (DEPTH_RANK[depth] || 0) > (DEPTH_RANK[old.depth] || 0) ? depth : old.depth,
      label: old.label || label,
    });
  };
  for (const p of RELATION_PATTERNS) {
    const m = p.re.exec(text);
    if (!m) continue;
    let to;
    if (p.category === 'family') {
      /* 家人用对话里的原称呼（"我爸"/"我妈"）——不能拿文本里别的人名顶替 */
      to = m[0];
    } else {
      /* 商务/社交：优先显式人名（王总/李经理）；抽不到显式人名就不写（类别词只做 role 证据，不做节点名） */
      const explicit = PERSON_RE.exec(text)?.[0];
      if (!explicit) { rejects.push({ to: m[0], category: p.category, reason: 'category' }); continue; }
      to = explicit;
    }
    const verdict = validatePersonName(to);
    if (!verdict.ok) { rejects.push({ to, reason: verdict.reason }); continue; }
    // 关系叫法只对商务/社交记录（家人 to 已是叫法）；显式人名但没关系词的边不写 label（不猜测）。
    put(to, p.depth, p.category === 'family' ? '' : m[0]);
  }
  /* 显式人名（王总/李经理/小陈）即使没命中商务词，也建关系边——判断"这人多重要"要有数据。
     老板/领导 → core；其余同事/朋友 → peripheral。家人已在上面用原称呼处理，不重复。 */
  const nameHits = typeof text.match === 'function' ? (text.match(CANDIDATE_RE) || []) : [];
  for (const name of nameHits.slice(0, 5)) {
    if (/^(?:我爸|我妈|爸爸|妈妈|父亲|母亲|老婆|老公|孩子|儿子|女儿)$/u.test(name)) continue;
    const verdict = validatePersonName(name);
    if (!verdict.ok) { rejects.push({ to: name, reason: verdict.reason }); continue; }
    put(name, /老板|领导|上司/u.test(name) ? 'core' : 'peripheral');
  }
  for (const [to, target] of targets) {
    try {
      const r = upsert({ from: actor, to, kind: 'fact', depth: target.depth, origin: 'rule', at, ...(target.label ? { label: target.label } : {}) });
      if (r && r.ok) added++;
    } catch (_) { /* 单条失败不影响其他 */ }
  }
  // L2 关系时效：跳槽/离职信号 → 旧「同事」边转 ended（前同事），在规则抽取入口也能写失效。
  // （模型抽取入口在 chat/admission.js 同一信号再兜一次；夜间维护 relationGraph.maintain 还会对账。）
  if (relationStore && jobChangeSignal(text)) {
    try { relationStore.markFormerColleagues(actor, { at }); } catch (_) { /* 失效写入失败不影响抽取 */ }
  }
  if (rejects.length) {
    // 被拒候选可看到原因（不黑箱）；写日志失败不影响抽取结果。
    try { recordRelationRejects({ actor, text, rejects }); } catch (_) { /* ignore */ }
  }
  return { added, rejected: rejects.length };
}
