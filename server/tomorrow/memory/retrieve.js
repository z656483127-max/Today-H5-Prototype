// 按需检索（R1–R5 规则触发，纯函数 + 一次读；不花模型调用）
// 依据：Claude《记忆三档注入设计》§4（2026-11-30）。上限 5 条（与 normalizeMemoryRefs 口径一致）。
// 本期做服务端规则预取；「模型主动翻」留到工具层成熟后。

const RECALL_PATTERNS = /你记得|我之前说过|我是不是说过|你怎么知道|别记错/;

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
// opts = { text:用户这句话, personNames:[关系显示名], planDraft:null|{items:[{what}]}, indexOmitted }
export function retrieveMemory({ facts = [], versions = [], userText = '', personNames = [], personNodes = [], planItems = [], indexOmitted = 0, contentHits = [] } = {}) {
  const text = String(userText || '');
  // KG-04 埋点（research §4-问题6）：每条命中带 reason（哪一路捞到的）；R1b 命中额外记 trace
  // （哪个实体/哪个别名/哪条边/命中几条事实），供 reply 写「图谱一跳命中：<factId>」事件与离线统计。
  const out = { triggered: false, reasons: [], items: [], trace: [], byReason: {}, hopHit: false };
  const active = facts.filter((f) => f.certainty !== 'denied' && ['fact', 'goal', undefined, null].includes(f.type));
  const activeIndexable = active.filter((f) => f.certainty !== 'denied');
  const topicKeys = [...new Set(activeIndexable.map((f) => f.topic || f.theme || f.domain || '').filter(Boolean))];
  const personKeys = (personNames || []).filter(Boolean);

  const push = (arr, reason) => {
    arr.forEach((f) => {
      if (out.items.length >= 5) return;
      if (!out.items.some((x) => x.factId === f.factId)) {
        out.items.push({ factId: f.factId, text: f.text, version: f.version || 1, certainty: f.certainty || 'stated', subject: f.subject || 'self', reason });
      }
    });
    if (arr.length && !out.reasons.includes(reason)) out.reasons.push(reason);
  };

  // R1 用户这句话命中索引键（主题/人物）
  if (hitsText(topicKeys, text) || hitsText(personKeys, text)) {
    const hit = activeIndexable.filter((f) => hitsText([f.topic || f.theme || f.domain || ''], text) || hitsText([(f.subjectRef) || ''], text));
    push(hit, 'R1-命中主题/人物');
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
    const hit = [...versions, ...active].filter((f) => hitsText(topicKeys, text) && f.certainty !== 'denied');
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
  if (process.env.TOMORROW_MEMORY_R4 !== '0' && Array.isArray(contentHits) && contentHits.length) {
    const ids = new Set(activeIndexable.map((f) => f.factId));
    push(contentHits.filter((f) => f && ids.has(f.factId)), 'R4-内容相关');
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
