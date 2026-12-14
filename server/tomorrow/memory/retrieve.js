// 按需检索（R1–R6 规则触发，纯函数 + 一次读；不花模型调用）
// 依据：Claude《记忆三档注入设计》§4（2026-11-30）。上限 5 条（与 normalizeMemoryRefs 口径一致）。
// 本期做服务端规则预取；「模型主动翻」留到工具层成熟后。
// R6 语义相关（2026-12-14 W1）：调用方把 embedding 余弦 topK 取好，以 semanticHits 传入（只按名次并集，无分数）；
// 本函数仍纯同步；无 semanticHits / 开关关 / 无 key 时与旧行为逐字一致。

const RECALL_PATTERNS = /你记得|我之前说过|我是不是说过|你怎么知道|别记错/;

// 2026-12-14 语义补偿：系统完成记录（「我替你办成了：…」）不是关于用户的长期事实 → 不进召回（只过滤，不删库）。
import { isPollutionFact } from './conceptLexicon.js';

// 归一主题键（复用 feedbackShadow.topicKey 的口径——此处用保守实现：小写去空白）
export function normKey(s) {
  return String(s || '').trim().toLowerCase().replace(/\s+/g, '');
}

function hitsText(keyList, text) {
  const t = normKey(text);
  return keyList.some((k) => k && t.includes(normKey(k)));
}

// 主入口：判断触发并取数
// facts = 全部 active 事实（含历史版本？——R2 需要历史版本，由调用方传入 versions）
// opts = { text:用户这句话, personNames:[关系显示名], planDraft:null|{items:[{what}]}, indexOmitted, semanticHits: 语义召回 fact[]（按相关度降序）}
export function retrieveMemory({ facts = [], versions = [], userText = '', personNames = [], personNodes = [], planItems = [], indexOmitted = 0, contentHits = [], semanticHits = [], conceptHits = [] } = {}) {
  const text = String(userText || '');
  // KG-04 埋点（research §4-问题6）：每条命中带 reason（哪一路捞到的）；R1b 命中额外记 trace
  // （哪个实体/哪个别名/哪条边/命中几条事实），供 reply 写「图谱一跳命中：<factId>」事件与离线统计。
  const out = { triggered: false, reasons: [], items: [], trace: [], byReason: {}, hopHit: false };
  const active = facts.filter((f) => f.certainty !== 'denied' && ['fact', 'goal', undefined, null].includes(f.type) && !isPollutionFact(f));
  const activeIndexable = active.filter((f) => f.certainty !== 'denied');
  const topicKeys = [...new Set(activeIndexable.map((f) => f.topic || f.theme || f.domain || '').filter(Boolean))];
  const personKeys = (personNames || []).filter(Boolean);
  // 2026-12-14 T1.1：概念分路在场时给 R7 预留至多 2 席（R1 主题/人物命中先占其余席位）——
  // 否则「我是做什么工作的」会被 R1 的「工作」主题事实占满 5 条，概念分路命中「产品经理」进不来。
  // 无概念命中时 reserve=0：R1–R6 与旧版逐字一致。
  const idsActive = new Set(activeIndexable.map((f) => f.factId));
  const conceptViaContent = (Array.isArray(contentHits) ? contentHits : []).filter((f) => f && f.__concept);
  const explicitConcept = Array.isArray(conceptHits) ? conceptHits : [];
  const conceptReserve = process.env.TOMORROW_MEMORY_CONCEPT !== '0'
    ? Math.min(2, conceptViaContent.length + explicitConcept.length) : 0;

  const push = (arr, reason, cap = 5) => {
    arr.forEach((f) => {
      if (out.items.length >= cap) return;
      if (!out.items.some((x) => x.factId === f.factId)) {
        out.items.push({ factId: f.factId, text: f.text, version: f.version || 1, certainty: f.certainty || 'stated', subject: f.subject || 'self', reason });
      }
    });
    if (arr.length && !out.reasons.includes(reason)) out.reasons.push(reason);
  };

  // R1 用户这句话命中索引键（主题/人物）
  if (hitsText(topicKeys, text) || hitsText(personKeys, text)) {
    const hit = activeIndexable.filter((f) => hitsText([f.topic || f.theme || f.domain || ''], text) || hitsText([(f.subjectRef) || ''], text));
    push(hit, 'R1-命中主题/人物', 5 - conceptReserve);
  }
  // R1b 图谱 1 跳（B4，cc 2026-12-08）：他提到某个人（名字或关系叫法任一）→ 记忆里写着这人任一叫法的事实。
  // 「我老婆喜欢什么」↔「王丽喜欢郁金香」字面零重合，靠图谱里 王丽=老婆 接上。叫法至少 2 个字，防「姨」这类单字误连。
  for (const node of personNodes || []) {
    const keys = [node && node.name, ...((node && node.aliases) || [])].filter((k) => typeof k === 'string' && normKey(k).length >= 2);
    if (!keys.length) continue;
    const aliasHit = keys.find((k) => hitsText([k], text)) || '';
    if (!aliasHit) continue;
    // 一个人可能有很多条：和这句话字面更贴的排前（他问「我妈喜欢什么花」，「妈妈喜欢兰花」先于「妈妈住杭州」），最多 3 条，给后面的内容相关留位
    const bi = (x) => { const t = normKey(x); const o = new Set(); for (let i = 0; i < t.length - 1; i++) o.add(t.slice(i, i + 2)); return o; };
    const q = bi(text);
    const score = (f) => { let n = 0; for (const b of bi(f.text)) if (q.has(b)) n++; return n; };
    const hits = activeIndexable.filter((f) => hitsText(keys, f.text) || hitsText([f.subjectRef || ''], keys.join(' ')))
      .map((f, i) => [f, score(f), i]).sort((a, b) => b[1] - a[1] || a[2] - b[2]).slice(0, 3).map((x) => x[0]);
    push(hits, 'R1-图谱关联人物');
    if (hits.length) {
      out.hopHit = true;
      out.trace.push({
        path: 'R1b', hop: 1, entity: node.name, aliasHit,
        edgeIds: Array.isArray(node.edgeIds) ? node.edgeIds : [],
        factIds: hits.map((f) => f.factId),
      });
    }
  }
  // R2 回忆/质疑记忆 → 相关主题全部版本
  if (RECALL_PATTERNS.test(text)) {
    const hit = [...versions, ...active].filter((f) => hitsText(topicKeys, text) && f.certainty !== 'denied' && !isPollutionFact(f));
    push(hit, 'R2-回忆/质疑');
  }
  // R3 计划草案里出现人物/主题
  if (Array.isArray(planItems) && planItems.length) {
    const planText = planItems.map((i) => (i && i.what) || '').join(' ');
    if (hitsText(topicKeys, planText) || hitsText(personKeys, planText)) {
      const hit = activeIndexable.filter((f) => hitsText([f.topic || f.theme || f.domain || ''], planText));
      push(hit, 'R3-计划用');
    }
  }
  // R4 内容相关（cc 2026-12-06）：调用方用记忆库 FTS 按这句话取回、且确有词面重合的事实（已过 denied/归属过滤）
  // TOMORROW_MEMORY_R4（对齐总纲 P2-7，默认开）：'0' = 关闭内容相关检索（手册「全量不自动注入」的克制口径，供对照实验）
  // R7-概念相关（2026-12-14 T1.1）：确定性概念/同义扩展命中（零模型零 key）。只补位、不写进 reasons 引文文案；
  // 调用方（chat/context）已把 baseline 词面与概念路做 RRF 融合（text 权重 1 > concept 0.85 → 原路优先）；
  // 融合结果里带 __concept 标记的条目在这里记为 R7（其余仍记 R4-内容相关）。
  const pushConcept = (arr) => {
    for (const f of arr || []) {
      if (out.items.length >= 5) break;
      if (!f || !idsActive.has(f.factId)) continue;
      if (out.items.some((x) => x.factId === f.factId)) continue;
      out.items.push({ factId: f.factId, text: f.text, version: f.version || 1, certainty: f.certainty || 'stated', subject: f.subject || 'self', reason: 'R7-概念相关' });
    }
  };
  if (Array.isArray(contentHits) && contentHits.length) {
    const base = contentHits.filter((f) => f && idsActive.has(f.factId) && !f.__concept);
    const viaConcept = contentHits.filter((f) => f && idsActive.has(f.factId) && f.__concept);
    // 概念分路在场时 R4 基线至多先占 5-reserve 席（与 R1 同理）：给 R7 留出补位席位，避免长尾概念命中被词面刷满挤掉。
    if (process.env.TOMORROW_MEMORY_R4 !== '0') push(base, 'R4-内容相关', 5 - conceptReserve);
    pushConcept(viaConcept);
  }
  if (process.env.TOMORROW_MEMORY_CONCEPT !== '0' && Array.isArray(conceptHits) && conceptHits.length) pushConcept(conceptHits);
  // R6 语义相关（W1，2026-12-14）：换说法也能找到（如「我住在哪个城市」↔「已经搬家到西安」）。
  // semanticHits 是调用方用 query 向量对「当前生效事实」做余弦 topK 后的名次（semanticIndex.cachedSemanticRecall），
  // 这里只按传入名次并集：只认 activeIndexable（本人/非 denied/fact|goal/未过期——删除/取代的事实不在 facts 里），
  // 与 R1–R4 去重并共用 5 条上限；不改 R1–R5 的顺序与上限。语义命中不写 reasons（reasonText 会拼成「因为你提到了…」，
  // 语义命中没有可引用的词）；只记 item.reason 与 byReason，供埋点区分。开关 TOMORROW_SEMANTIC_RECALL=0 时忽略。
  if (process.env.TOMORROW_SEMANTIC_RECALL !== '0' && Array.isArray(semanticHits) && semanticHits.length) {
    const byId = new Map(activeIndexable.map((f) => [f.factId, f]));
    for (const hit of semanticHits) {
      if (out.items.length >= 5) break;
      const f = hit && byId.get(hit.factId);
      if (!f) continue;
      if (out.items.some((x) => x.factId === f.factId)) continue;
      out.items.push({ factId: f.factId, text: f.text, version: f.version || 1, certainty: f.certainty || 'stated', subject: f.subject || 'self', reason: 'R6-语义相关' });
    }
  }
  // R5 索引省略过且问题笼统
  if (indexOmitted > 0 && /我有什么|我的偏好|关于我/.test(text)) {
    const hit = activeIndexable.slice(0, 5);
    push(hit, 'R5-补省略');
  }

  out.triggered = out.items.length > 0;
  // KG-04 埋点：各分路命中数（同一事实只计第一次命中的分路，与 items 去重口径一致）
  for (const item of out.items) out.byReason[item.reason] = (out.byReason[item.reason] || 0) + 1;
  return out;
}
