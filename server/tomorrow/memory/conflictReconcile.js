// 记忆冲突对账（2026-12-14 第三轮 P0-B，shared-contract，纯函数、零 IO、零模型调用）。
// 背景：beta05 的 facts「我已经搬家到西安了」（12-11 20:59 CST 记忆页修改）与 12-10 原话「我上周搬到杭州了，住在西湖区」并存；
// 12-10 说的是旧情况（且当时没自动写进 facts），12-11 记忆页又改成西安 —— 两条都没错、但系统没做「按时间线谁算现在」的对账，
// 模型一会儿答杭州、一会儿答西安。同类：12-10 原话改口「喜欢拿铁」vs 12-11 15:20 又说「平时喜欢喝美式咖啡」。
// 口径：以较新的证据为准（事实的记忆/更新时间 vs 原话的 ts）；旧的只标注/提示，不删不改；若原话更新 → 旧事实标过时（画像不内联）并走候选/更新。
// 识别范围：居住地（搬家/搬到/住在/定居/现居 + 否定）与咖啡口味（喜欢喝…；「不对，我喜欢的是X，不是Y」）。其余域不乱判。

const COFFEE = '(?:冰美式|美式|拿铁|卡布奇诺|摩卡|澳白|茶|果汁)';
const COFFEE_RE = new RegExp('(?:喜欢(?:喝)?|爱喝|只喝|口味(?:是)?|喝的是)(?:的)?(?:是)?\\s*(' + COFFEE + ')', 'u');
const COFFEE_ANY_RE = new RegExp('(' + COFFEE + ')', 'u');
const RES_MOVE_RE = /(?:搬家到|搬到|搬去|搬回|搬到了|定居(?:在)?|现居(?:在)?|现在住(?:在)?|住在)\s*([\u4e00-\u9fffA-Za-z]{2,8}?)(?=市|区|县|了|的|[，,。；;、\s]|住|$)/u;
const RES_OLD_RE = /(?:不是|不在|不再住(?:在)?|不住(?:在)?|不是住(?:在)?)\s*([\u4e00-\u9fffA-Za-z]{2,8}?)(?=了|[，,。；;、\s]|$)/u;
const PLACE_STOP = /^(?:了|的|这里|那里|这边|那边|这儿|那儿|家|公司|学校|单位|现在|已经|上周|上个月|昨天|今天|明天|外面|外地|附近|这|那)$/u;

function cleanPlace(v) {
  let s = String(v || '').trim();
  if (!s) return '';
  if (/^(?:我|他|她|你)/.test(s)) s = s.slice(1);
  if (PLACE_STOP.test(s) || s.length < 2) return '';
  return s;
}

// 居住地取值（事实或原话同一口径）：搬家到/搬到/住在/定居/现居 → 地名（例：我已经搬家到西安了→西安；我上周搬到杭州了→杭州）。
export function placeValueOf(text) {
  const s = String(text || '');
  // 问句不是自述（「我住在哪个城市」「我住哪里」）——否则问题本身会被当成新的居住地说法参与对账。
  if (/[?？]|哪|什么|谁|几|怎么|吗|呢|是不是/.test(s)) return '';
  const m = s.match(RES_MOVE_RE);
  if (m) {
    const v = cleanPlace(m[1]);
    if (v) return v;
  }
  // 「我住在西湖区」这种只给了区/街道的（不当作城市级值，避免把区和市错配成冲突）→ 仅收看起来像城市的短名
  const m2 = s.match(/(?:住(?:在)?)\s*([\u4e00-\u9fff]{2,8}?)(?=市|了|的|[，,。；;、\s]|$)/u);
  if (m2) {
    const v = cleanPlace(m2[1]);
    if (v && !/(?:区|县|路|街|小区|花园|公寓)$/.test(v)) return v;
  }
  return '';
}

export function placeOldHintOf(text) {
  const s = String(text || '');
  if (/[?？]|哪|什么|谁|几|怎么|吗|呢|是不是/.test(s)) return '';
  const m = s.match(RES_OLD_RE);
  if (!m) return '';
  const v = cleanPlace(m[1]);
  if (!v || COFFEE_ANY_RE.test(v) || /(?:喜欢|爱|喝|吃|要|想|去|来|咖啡|拿铁|美式|茶)/.test(v)) return '';
  return v;
}

export function coffeeValueOf(text) {
  const m = String(text || '').match(COFFEE_RE);
  return m ? m[1] : '';
}

export function coffeeOldHintOf(text) {
  const m = String(text || '').match(new RegExp('(?:不是|而不是|别记成|不是喜欢)\\s*(?:喝|吃)?\\s*' + '(' + COFFEE + ')', 'u'));
  return m ? m[1] : '';
}

// 用户自述/更正 → 领域值：[{domain:'residence'|'coffee', label, value, oldHint}]；没有明确自述就空。
export function parseSelfStatement(text) {
  const s = String(text || '').trim();
  if (!s) return [];
  const out = [];
  // 居住地：必须带明确自述/更正动词（避免「我住在西湖区」以外的话被误当新城市）
  const place = placeValueOf(s);
  if (place && /搬家|搬到|搬去|搬回|住在|定居|现居|不住|不是.*了|我住/.test(s)) {
    out.push({ domain: 'residence', label: '居住地', value: place, oldHint: placeOldHintOf(s) || null });
  } else {
    const old = placeOldHintOf(s);
    if (old) out.push({ domain: 'residence', label: '居住地', value: '', oldHint: old });
  }
  // 咖啡口味：喜欢(喝)…/爱喝…/口味是…（「买了一杯拿铁」不算口味自述）
  const coffee = coffeeValueOf(s);
  if (coffee) out.push({ domain: 'coffee', label: '咖啡口味', value: coffee, oldHint: coffeeOldHintOf(s) || null });
  return out;
}

function factAt(f, now) {
  if (Number.isFinite(Number(f?.evidenceAt))) return Number(f.evidenceAt);
  for (const k of ['updatedAt', 'createdAt']) {
    const v = Date.parse(f?.[k] || '');
    if (Number.isFinite(v)) return v;
  }
  return 0;
}

function activeSelfFact(f, now) {
  if (!f || !f.factId) return false;
  if (!['fact', 'goal', undefined, null].includes(f.type)) return false;
  if (f.scope !== 'global' || (f.subject || 'self') !== 'self') return false;
  if (f.certainty === 'denied') return false;
  if (f.expiresAt != null && f.expiresAt <= now) return false;
  if (/^(?:我|系统)(?:替你|帮您|为你|帮你)办(?:成了?|的事)[：:]/.test(String(f.text || '').trim())) return false;
  return true;
}

// 一条事实在某个域里的取值（只认明确的结构化/自述事实；不把「我叫周远，在杭州做产品经理」这种身份事实当居住地——它由 slot outdatedSlots 注记处理）
export function factDomainValues(fact) {
  const out = {};
  const t = String(fact?.text || '');
  const key = String(fact?.key || '');
  const topic = String(fact?.topic || '');
  if (key === '居住地' || /搬家|搬到|搬去|搬回|定居|现居|住在|住址/.test(t)) {
    const v = placeValueOf(t);
    if (v) out.residence = v;
  }
  if ((key === '饮食偏好' || key === '兴趣爱好' || topic === '饮食' || topic === '兴趣爱好') && COFFEE_ANY_RE.test(t)) {
    const v = coffeeValueOf(t);
    if (v) out.coffee = v;
  }
  return out;
}

const DOMAIN_LABEL = { residence: '居住地', coffee: '咖啡口味' };

function normValue(v) { return String(v || '').replace(/市$/, '').trim(); }

// 写入/候选前对账：新自述（at）vs 现有 active 事实。只返回「同一域、值不同」的冲突；按时间判断谁更新（at >= 事实时间 → 新说法更新）。
export function detectStatementConflicts(facts, text, { at = Date.now(), now = at } = {}) {
  const st = parseSelfStatement(text);
  const out = { statement: st, conflicts: [], action: 'none', newValues: {} };
  if (!st.length) return out;
  const atMs = Number.isFinite(Number(at)) ? Number(at) : Date.now();
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : atMs;
  for (const s of st) {
    if (!s.value) continue;
    out.newValues[s.domain] = s.value;
    for (const f of Array.isArray(facts) ? facts : []) {
      if (!activeSelfFact(f, nowMs)) continue;
      const vals = factDomainValues(f);
      const oldV = vals[s.domain];
      if (!oldV) continue;
      if (normValue(oldV) === normValue(s.value)) continue;
      const ft = factAt(f, nowMs);
      out.conflicts.push({
        domain: s.domain, label: s.label || DOMAIN_LABEL[s.domain], factId: f.factId, factText: String(f.text || '').slice(0, 120),
        factValue: oldV, newValue: s.value, factAt: ft, statementAt: atMs, newer: atMs >= ft, explicitCorrection: !!s.oldHint || /不对|不是|说错|记错|更正|改口|其实/.test(String(text || '')),
      });
    }
  }
  if (out.conflicts.length) out.action = out.conflicts.some((c) => c.newer) ? 'update_or_candidate' : 'stale_statement';
  return out;
}

// 读路径对账：现有 active 事实 vs 原话（episodes: [{text, ts, conversationId?}]）按时间线找「同一域不同值」的冲突。
// 返回 { conflicts:[{domain,label,currentValue,currentSource:'fact'|'episode',currentAt,currentFactId?,staleFacts:[...],staleEpisodes:[...]}], staleEpisodeIndexes:[...] }
export function detectFactEpisodeConflicts(facts, episodes, { now = Date.now() } = {}) {
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const items = []; // {kind:'fact'|'episode', domain, value, at, fact?, index?, text, ts}
  for (const f of Array.isArray(facts) ? facts : []) {
    if (!activeSelfFact(f, nowMs)) continue;
    const vals = factDomainValues(f);
    for (const [domain, value] of Object.entries(vals)) {
      items.push({ kind: 'fact', domain, value, at: factAt(f, nowMs), fact: f });
    }
  }
  const eps = Array.isArray(episodes) ? episodes : [];
  eps.forEach((e, index) => {
    if (!e || !e.text) return;
    const ts = Date.parse(e.ts || e.at || '');
    if (!Number.isFinite(ts)) return;
    const st = parseSelfStatement(e.text);
    for (const s of st) {
      if (!s.value) continue;
      items.push({ kind: 'episode', domain: s.domain, value: s.value, at: ts, index, text: String(e.text).slice(0, 200), ts: e.ts || e.at || '' });
    }
  });
  const conflicts = [];
  const staleEpisodeIndexes = [];
  for (const domain of ['residence', 'coffee']) {
    const ds = items.filter((x) => x.domain === domain);
    if (!ds.length) continue;
    let latest = null;
    for (const x of ds) if (!latest || x.at > latest.at) latest = x;
    if (!latest) continue;
    const currentValue = latest.value;
    // 同时间戳但有不同值（都无法证明谁更新）→ 不硬判，留给模型轻问；这里跳过。
    const tieDifferent = ds.some((x) => x.at === latest.at && normValue(x.value) !== normValue(currentValue));
    if (tieDifferent) continue;
    const staleFacts = [];
    const staleEpisodes = [];
    for (const x of ds) {
      if (normValue(x.value) === normValue(currentValue)) continue;
      if (x.kind === 'fact') staleFacts.push({ factId: x.fact.factId, text: String(x.fact.text || '').slice(0, 120), at: x.at, value: x.value });
      else { staleEpisodes.push({ index: x.index, text: x.text, ts: x.ts, at: x.at, value: x.value }); staleEpisodeIndexes.push(x.index); }
    }
    staleEpisodes.sort((a, b) => b.at - a.at);
    staleFacts.sort((a, b) => b.at - a.at);
    if (!staleFacts.length && !staleEpisodes.length) continue;
    // 事实本身比最新说法旧 → 旧事实不该继续被画像当现状（画像抑制由 context 层处理）
    conflicts.push({
      domain, label: DOMAIN_LABEL[domain], currentValue, currentSource: latest.kind, currentAt: latest.at,
      ...(latest.kind === 'fact' ? { currentFactId: latest.fact.factId } : { currentEpisodeIndex: latest.index }),
      staleFacts, staleEpisodes,
    });
  }
  return { conflicts, staleEpisodeIndexes: [...new Set(staleEpisodeIndexes)] };
}

export function conflictTimeText(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return '';
  try {
    const iso = new Date(n + 8 * 3600e3).toISOString();
    return iso.slice(5, 10) + ' ' + iso.slice(11, 16);
  } catch { return ''; }
}

// 给模型看的紧凑对账提示（≤~700 字）：明确「以哪个为准」、哪些已过时、不要反问哪条是现在的。
export function conflictNoteText(result, { maxChars = 760 } = {}) {
  if (!result || !Array.isArray(result.conflicts) || !result.conflicts.length) return '';
  const lines = ['【记忆冲突对账·按时间线以较新的为准】'];
  for (const c of result.conflicts.slice(0, 4)) {
    let line = '- ' + c.label + '：以「' + c.currentValue + '」为准（' + (c.currentSource === 'fact' ? '事实记忆' : '原话') + '，' + conflictTimeText(c.currentAt) + '）';
    const stale = [];
    for (const e of (c.staleEpisodes || []).slice(0, 2)) stale.push('较早原话「' + e.value + '」' + conflictTimeText(e.at));
    for (const f of (c.staleFacts || []).slice(0, 2)) stale.push('旧事实「' + f.value + '」' + conflictTimeText(f.at));
    if (stale.length) line += '；已过时：' + stale.join('、');
    if (c.currentSource === 'episode' && (c.staleFacts || []).length) line += '（旧事实不再当现状；画像已暂停内联，等确认/更新后以新说法为准）';
    line += '。';
    lines.push(line);
  }
  lines.push('不要把已过时的说法当现状，也不要再反问"哪条是现在的"；如果用户这轮又明确更正，按他的新说法对账（生成候选/更新记忆）。');
  let out = lines.join('\n');
  if (out.length > maxChars) out = out.slice(0, maxChars - 1) + '…';
  return out;
}

// 原话是否属于「已被更新说法盖过的旧原话」（searchTool 标注用）
export function staleEpisodeKeySet(result) {
  const set = new Set();
  for (const c of (result && result.conflicts) || []) {
    for (const e of c.staleEpisodes || []) set.add(String(e.ts || '') + '|' + String(e.text || '').slice(0, 80));
  }
  return set;
}

// 事实是否被更新的原话盖过（searchTool 标注用）：factId → 冲突信息
export function staleFactMap(result) {
  const map = new Map();
  for (const c of (result && result.conflicts) || []) {
    for (const f of c.staleFacts || []) map.set(f.factId, { currentValue: c.currentValue, currentSource: c.currentSource, currentAt: c.currentAt, label: c.label });
  }
  return map;
}

export default {
  placeValueOf, placeOldHintOf, coffeeValueOf, coffeeOldHintOf, parseSelfStatement, factDomainValues,
  detectStatementConflicts, detectFactEpisodeConflicts, conflictNoteText, conflictTimeText, staleEpisodeKeySet, staleFactMap,
};
