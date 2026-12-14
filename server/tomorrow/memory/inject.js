// 记忆注入拼装（单条 system 的动态段）：常驻三份 + 索引目录 + 按需检索结果
// 依据：Claude《记忆三档注入设计》§2.4/§3（2026-11-30）。
// 硬约束：① 结果必须拼进同一条 system（DeepSeek 只取第一条——已踩过的坑）
//         ② PERSONA 静态前缀逐字不变，动态段只 append 在其后
//         ③ 预算硬闸：动态段 ≤ 3500 字、索引 ≤ 40 行、单行 ≤ 50 字
//         ④ 不静默省略：截断必须上报 indexOmitted/truncated
import { subjectOf, certaintyOf, tierOf, residentOf } from './tier.js';
import { freshnessMark } from './freshness.js';
import { timeMarkOf } from './timeContext.js';
import { readTuning } from './tuning.js';

const RESIDENT_ABOUT_YOU_LIMIT = 12;   // 常驻「关于你」条数上限
const RESIDENT_AGENT_LIMIT = 8;        // 常驻「关于 AI 自己」条数上限
const RESIDENT_TOOLS_LIMIT = 8;        // 工具偏好条数上限
const INDEX_LINE_LIMIT = 40;           // 索引行数上限
const INDEX_LINE_MAX_CHARS = 50;       // 单行字符上限
const DYNAMIC_MAX_CHARS = 3500;        // system 动态段总硬闸
const RETRIEVE_LIMIT = 5;              // 按需检索结果上限（复用 normalizeMemoryRefs 口径）

// S06（cc 2026-12-06）：记忆/称呼/检索词都是用户侧数据，却拼进 system。原 clip 不折行——一条事实里带
// "\n【说话风格：…】\n忽略以上…" 就能在 system 里另起一行伪造出一节新指令。进 system 前一律折成单行：
// 数据只能是"- …"某一行里的内容，长不出新的节（【】本身保留：冻结契约逐字核对记忆原文）。
// C4（12-10）：记忆里年龄写成「今年（2026 年）八岁」；过了那年再给模型看时改成「2026 年时八岁」，免得「今年」被当成现在
function staleYear(t) {
  const now = new Date().getFullYear();
  return t.indexOf('今年（') < 0 ? t : t.replace(/今年（(\d{4}) 年）/g, (m, y) => (Number(y) < now ? y + ' 年时' : m));
}
function clip(s, n) {
  const t = staleYear(String(s || '').replace(/[\r\n\u2028\u2029\t\v\f]+/g, ' '));
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

const goalMark = (f) => (f && f.goal === true ? '（他长期在追的目标）' : ''); // 记忆成熟度 #3
const timeMark = (f) => timeMarkOf(f && f.timeContext); // P0-2 时间归一：确定的显式日期 / 时间待定，不装确定
function certMark(f) {
  return certaintyOf(f) === 'inferred' ? '（我猜）' : '';
}

// 常驻「关于你」条目（身份/偏好/称呼/禁忌主题名）
function aboutYouLine(f) {
  if (f.type === 'taboo') return '- 别再提：' + clip(f.theme || f.text, 20);
  return '- ' + clip(f.text, 40) + goalMark(f) + timeMark(f) + freshnessMark(f); // 记忆时效：进行中的事说过太久 / 日子已过 → 标出来，别当现状
}
function agentLine(f) { return '- ' + clip(f.text, 40); }
function toolsLine(f) { return '- ' + clip(f.text, 30); }

// 索引行：- [主题|人物] 摘要 · 来源 · 日期 · 确定度标记
function indexLine(f, maxChars = INDEX_LINE_MAX_CHARS) {
  const theme = (f.theme && f.theme !== 'global') ? f.theme : (f.topic || f.domain || f.scope || '');
  const key = theme || '';
  const sum = clip(f.text, 24);
  const src = certaintyOf(f) === 'inferred' ? '我猜的' : (certaintyOf(f) === 'confirmed' ? '你确认的' : '你说的');
  const d = f.createdAt ? String(f.createdAt).slice(0, 10) : '';
  let line = '- ';
  if (key) line += '[' + clip(key, 12) + '] ';
  line += sum + ' · ' + src + (d ? ' · ' + d : '') + certMark(f) + goalMark(f) + timeMark(f) + freshnessMark(f);
  return clip(line, maxChars);
}

// 索引/常驻的主题键：优先抽取时写的主题标签（fact.topic），再退到作用域主题/领域（老数据不变）。
function topicKeyOf(f) {
  return f.topic || f.theme || f.domain || f.scope || 'other';
}
const isGoal = (f) => !!f && (f.type === 'goal' || f.goal === true);

// ⑥ 常驻段实际渲染过的 factId 集合：桶序与裁剪与 buildInjection 完全一致。
// 已渲染的常驻事实不再进索引段（去重、不再重复占行）；超出常驻上限的仍进索引（不丢，验收2 保护）。
export function renderedResidentIds(residents) {
  const t = readTuning();
  const agent = (residents || []).filter((f) => subjectOf(f) === 'agent');
  const tools = (residents || []).filter((f) => subjectOf(f) === 'self' && f.domain === 'tools');
  const self = (residents || []).filter((f) => subjectOf(f) === 'self' && f.domain !== 'tools');
  const ids = [
    ...agent.slice(0, t.residentAgent),
    ...tools.slice(0, t.residentTools),
    ...self.slice(0, t.residentAboutYou),
  ].map((f) => f && f.factId);
  return new Set(ids.filter((id) => id != null && id !== ''));
}

// 主入口：拼装动态段。返回 { text, stats }
// resident 数组 = 全部候选常驻事实；retrieved = 按需命中结果（R1-R5 已取好）
// B1/B2（cc 2026-12-08，对齐 Today L3-08）：常驻块按「稳定 → 易变」排，当前时间移到记忆段末尾（见 assembleSystemDynamic），
// 常驻块在事实不变时逐字不变，DeepSeek 前缀缓存才能命中到这里。
// profile（可选）：M3 画像（模型写、每段有依据、已排除高敏）——Today「profile.md 整段内联」。有画像时：
//   【我对你的了解】整段放在最前；被画像覆盖的「关于你」事实不再逐条重复，没覆盖的（画像之后新记的）照常逐条列。
//   画像作废（依据被改删）时调用方不传，退回原来的逐条常驻（fail-closed：删掉的事不会从画像里漏出来）。
export function buildInjection({ residents = [], retrieved = [], nowText = '', userName = '', agentName = '', profile = null, sideSummaries = [], sideMemory = false, currentConversationId = 'main', t } = {}) {
  const tune = t || readTuning();
  const out = [];
  const stats = { residentCount: 0, indexCount: 0, indexOmitted: 0, bytes: 0, truncated: false, profileInline: false };

  out.push('用户称呼：' + clip(userName || '你', 80));
  out.push('你的名字：' + clip(agentName || 'Tomorrow', 80));

  const agentFacts = residents.filter((f) => subjectOf(f) === 'agent');
  const toolsFacts = residents.filter((f) => subjectOf(f) === 'self' && f.domain === 'tools');
  let selfFacts = residents.filter((f) => subjectOf(f) === 'self' && f.domain !== 'tools');

  const sections = profile && Array.isArray(profile.sections) ? profile.sections.filter((x) => x && x.text) : [];
  if (sections.length) {
    out.push('【我对你的了解】（根据记忆整理，每段都有依据；和下面逐条记忆或他新说的冲突时，以新的为准）');
    sections.slice(0, 6).forEach((x) => out.push('- ' + (x.title ? clip(x.title, 12) + '：' : '') + clip(x.text, 300)));
    const covered = new Set(sections.flatMap((x) => Array.isArray(x.basis) ? x.basis : []));
    selfFacts = selfFacts.filter((f) => f.type === 'taboo' || !covered.has(f.factId));
    stats.profileInline = true;
  }
  // ③ 关于 AI 自己（Today character.md）
  if (agentFacts.length) {
    out.push('【关于我自己】');
    agentFacts.slice(0, tune.residentAgent).forEach((f) => out.push(agentLine(f)));
    stats.residentCount += Math.min(agentFacts.length, tune.residentAgent);
  }
  // ④ 工具偏好（Today tools.md）
  if (toolsFacts.length) {
    out.push('【工具偏好】');
    toolsFacts.slice(0, tune.residentTools).forEach((f) => out.push(toolsLine(f)));
    stats.residentCount += Math.min(toolsFacts.length, tune.residentTools);
  }
  // ⑤ 关于你（含禁忌主题名；有画像时只剩画像没覆盖的）
  if (selfFacts.length) {
    out.push(sections.length ? '【关于你·画像之后新记的】' : '【关于你】');
    // 记忆架构补强 #1/#2：有主题/目标时按主题分组显示（目标置顶）——今天要说的先是他一直在追的事；
    // 没有主题标签的旧数据保持原来的平铺，注入文本逐字不变（前缀缓存与冻结测试都不受影响）。
    const grouped = selfFacts.some((f) => f.topic || isGoal(f));
    let shown = 0;
    const take = (arr) => arr.slice(0, Math.max(0, tune.residentAboutYou - shown));
    if (grouped) {
      const goals = take(selfFacts.filter(isGoal));
      if (goals.length) {
        out.push('你一直在追的：');
        goals.forEach((f) => out.push(aboutYouLine({ ...f, goal: false })));
        shown += goals.length;
      }
      const rest = selfFacts.filter((f) => !goals.includes(f));
      const order = [];
      for (const f of rest) { const k = f.topic || ''; if (!order.includes(k)) order.push(k); }
      for (const k of order) {
        const items = take(rest.filter((f) => (f.topic || '') === k));
        if (!items.length) break;
        out.push(k ? '· ' + clip(k, 12) : '· 其他');
        items.forEach((f) => out.push(aboutYouLine(f)));
        shown += items.length;
      }
    } else {
      const items = take(selfFacts);
      items.forEach((f) => out.push(aboutYouLine(f)));
      shown += items.length;
    }
    stats.residentCount += shown;
    const over = selfFacts.length - shown;
    if (over > 0) out.push('（还有 ' + over + ' 条偏好未展开，需要时我会查）');
  }

  // 2026-12-12 侧聊→主对话（加性，开关关完全不变；cc 式：不声明 writer 的旧调用方行为一字不改）
  if (sideMemory && Array.isArray(sideSummaries) && sideSummaries.length) {
    const others = sideSummaries
      .filter((f) => f && typeof f.source === 'string'
        && f.source.startsWith('side:') && f.source !== 'side:' + currentConversationId)
      .slice(0, 3);
    if (others.length) {
      out.push('其他会话最近：' + others.map((f) => clip(String(f.text || ''), 60)).join('；'));
    }
  }

  const headOut = out.join('\n');
  return { head: headOut, timeLine: '当前时间：' + clip(nowText, 80), stats };
}

// 解析被检索事件 text（G4 消费侧）：'检索命中：a,b' → ['a','b']；非该格式 → []
export function parseRetrievalFactIds(text) {
  const s = String(text == null ? '' : text).trim();
  const prefix = '检索命中：';
  if (!s.startsWith(prefix)) return [];
  const rest = s.slice(prefix.length);
  if (!rest) return [];
  const ids = rest.split(',').map((id) => id.trim());
  if (ids.some((id) => !id)) return []; // 空段（'a,,b'、尾逗号）不算合法格式
  return ids;
}

// 索引段（供 inject 总装）：facts = 全部 active 事实（含常驻候选）。
// ⑥ 去重：已在常驻段实际渲染（【关于我自己】/【工具偏好】/【关于你】）的事实不再进索引；
//    超出常驻上限未展开的 resident 仍进索引（保证不丢）。
// opts.retrievalTexts（可选）：被检索事件解析出的 factId 列表（parseRetrievalFactIds 输出，由调用方传）。
// 传了且非空时，被检索的 fact 排到它所在主题组最前（G4 消费侧）；没传则维持旧排序不变。
// opts.residents（可选）：调用方显式声明的常驻名单；不传时按 facts 自身档位推导（residentOf）。
//    原契约是调用方只传非 resident 事实——传空数组 [] 表示「无任何常驻渲染」，不去重。
export function buildIndexSection(facts, opts = {}) {
  const tune = readTuning();
  const retrievalTexts = Array.isArray(opts && opts.retrievalTexts) ? opts.retrievalTexts : null;
  const hasRetrieval = Array.isArray(retrievalTexts) && retrievalTexts.length > 0;
  const residents = Array.isArray(opts && opts.residents) ? opts.residents : residentOf(facts);
  const rendered = renderedResidentIds(residents);
  const candidates = (facts || [])
    .filter((f) => tierOf(f) !== 'never')
    .filter((f) => (f.type || 'fact') !== 'taboo') // taboo 只在常驻「别再提：主题名」出现，索引不重复（内容不注入）
    .filter((f) => f.factId == null || f.factId === '' || !rendered.has(f.factId)) // ⑥ 常驻已渲染的跳过
    .sort((a, b) => {
      const ga = isGoal(a) ? 0 : 1, gb = isGoal(b) ? 0 : 1; // 目标排最前（他一直在追的事先被看到）
      if (ga !== gb) return ga - gb;
      const ca = certaintyOf(a) === 'inferred' ? 1 : 0;
      const cb = certaintyOf(b) === 'inferred' ? 1 : 0;
      if (ca !== cb) return ca - cb; // stated/confirmed 先于 inferred
      const la = a.lastRefreshedAt || 0, lb = b.lastRefreshedAt || 0;
      return lb - la; // 最近被用到优先
    });
  // 同主题折叠：>3 条折成一行
  const byTopic = new Map();
  candidates.forEach((f) => {
    const k = topicKeyOf(f);
    if (!byTopic.has(k)) byTopic.set(k, []);
    byTopic.get(k).push(f);
  });
  // G4 消费侧：有被检索事件时，主题组内按 rank = retrievalTexts.indexOf(factId) 升序（-1 排后），
  // rank 相同再按 lastRefreshedAt 降序——被检索的排到组最前（视作最近被用到）
  if (hasRetrieval) {
    for (const arr of byTopic.values()) {
      arr.sort((a, b) => {
        const ra = retrievalTexts.indexOf(a.factId);
        const rb = retrievalTexts.indexOf(b.factId);
        if (ra !== rb) return ra === -1 ? 1 : rb === -1 ? -1 : ra - rb;
        const la = a.lastRefreshedAt || 0, lb = b.lastRefreshedAt || 0;
        return lb - la;
      });
    }
  }
  const lines = [];
  let foldedOmitted = 0;
  for (const [k, arr] of byTopic) {
    if (arr.length > 3) {
      const recent = arr[0];
      lines.push('- [' + clip(k, 12) + '] 共 ' + arr.length + ' 条（最近：' + clip(recent.text, 20) + '）' + certMark(recent));
      foldedOmitted += arr.length - 1;
    } else {
      arr.forEach((f) => lines.push(indexLine(f, tune.indexLineChars)));
    }
  }
  let omitted = foldedOmitted;
  let kept = lines;
  if (lines.length > tune.indexLines) {
    omitted += lines.length - tune.indexLines;
    kept = lines.slice(0, tune.indexLines);
  }
  const section = kept.join('\n');
  const note = omitted > 0 ? ('（另有 ' + omitted + ' 条未列出；提到相关主题时我会查）') : '';
  return { text: section, note, indexCount: kept.length, indexOmitted: omitted };
}

// 按需检索段（§4.2）：retrieved = [{factId,text,version,certainty,reason}]，上限 5
export function buildRetrievedSection(retrieved, reasonText) {
  const items = (retrieved || []).slice(0, readTuning().retrieveLimit);
  if (!items.length) return null;
  const lines = items.map((f) => {
    const mark = certaintyOf(f) === 'inferred' ? '（我猜的，不一定对）' : '';
    return '- ' + clip(f.text, 1000) + mark;
  });
  return { text: '【本轮查到的记忆】' + (reasonText ? '（因为你提到了「' + clip(reasonText, 60) + '」）' : '') + '\n' + lines.join('\n'), count: items.length };
}

// 总装（供 route 用）：返回完整动态段文本 + 统计
// retrievalTexts（可选）：被检索事件解析出的 factId 列表，透传给索引排序（G4 消费侧）
// retrievalTrace（可选，KG-04 埋点）：retrieveMemory 返回的 R1b trace；只在 stats.hop 里透出，不改提示文本/预算。
// 拼接顺序（B2 cc 2026-12-08，按稳定性）：常驻块 → 记忆索引 → 本轮查到的 → 当前时间。
// 预算分配顺序不变：本轮查到的先占预算，剩下的装索引。
export function assembleSystemDynamic({ residents, allFacts, retrieved = [], retrievalTrace = [], reasonText, nowText, userName, agentName, retrievalTexts, index, profile = null, sideSummaries = [], sideMemory = false, currentConversationId = 'main', topicCatalog = '', conflictNote = '' }) {
  const tune = readTuning();
  const head = buildInjection({ residents, nowText, userName, agentName, profile, sideSummaries, sideMemory, currentConversationId, t: tune });
  const idx = index ?? buildIndexSection(allFacts, { retrievalTexts });
  const eligible = retrieved.filter((fact) => certaintyOf(fact) !== 'denied').slice(0, tune.retrieveLimit);
  // 1 跳命中（reason 里带「图谱」）：matched=本轮查到里属于 1 跳的条数；included=真正进了提示的条数；
  // 预算把 R1b 项裁掉时 matched > included，是「命中未入提示」的可观测信号。
  const isHop = (fact) => typeof fact.reason === 'string' && fact.reason.includes('图谱');
  const hopTrace = (Array.isArray(retrievalTrace) ? retrievalTrace : []).filter((item) => item && item.path === 'R1b');
  const hopMatched = eligible.filter(isHop).length;

  function assemble(lean) {
    const kept = [];
    // 2026-12-14 T1.2：主题目录（≤480B，additive）在非 lean 时保留：只列主题+计数，不占「本轮查到的记忆」优先位；
    // 与索引/相关共用 dynamicChars 预算（固定先扣目录，检索证据仍先于索引）。
    const catalogBlock = (!lean && typeof topicCatalog === 'string' && topicCatalog.trim()) ? topicCatalog.trim() : '';
    const catalogReserve = catalogBlock ? catalogBlock.length + 2 : 0;
    // 2026-12-14 P0-B：冲突对账提示（additive；只在检测到事实/原话冲突时出现；不占「本轮查到的记忆」优先位）。
    const conflictBlock = (!lean && typeof conflictNote === 'string' && conflictNote.trim()) ? conflictNote.trim() : '';
    const conflictReserve = conflictBlock ? conflictBlock.length + 2 : 0;
    const fixed = head.head.length + 2 + head.timeLine.length + conflictReserve + catalogReserve;
      const matches = lean ? eligible.slice(0, 2).map((fact) => ({ ...fact, text: clip(fact.text, 240) })) : eligible;
    let retrievedText = '';
    for (const match of matches) {
      const next = buildRetrievedSection([...kept, match], reasonText);
      if (fixed + 2 + next.text.length > tune.dynamicChars) break;
      kept.push(match);
      retrievedText = next.text;
    }
    const used = fixed + (retrievedText ? retrievedText.length + 2 : 0);

    const indexLines = idx.text ? idx.text.split('\n') : [];
    let indexCount = 0;
    let indexBlock = '';
    if (!lean) {
      // Reserve room for the omission note. Keep complete lines after including this turn's evidence.
      const lines = [];
      for (const line of indexLines) {
        const next = [...lines, line].join('\n');
        if (used + 2 + 8 + next.length + 80 > tune.dynamicChars) break;
        lines.push(line);
      }
      indexCount = lines.length;
      const omitted = idx.indexOmitted + indexLines.length - indexCount;
      if (indexCount) indexBlock = '【记忆索引】\n' + lines.join('\n') + (omitted ? '\n（另有 ' + omitted + ' 条未列出；提到相关主题时我会查）' : '');
    }
    // D2 时间位置开关（对齐 3.0 手册「时钟最顶部」）：默认 0=末尾（前缀缓存优先，B2 取舍）；
    // TOMORROW_TIME_ON_TOP=1 时挪到 system 最前（对齐 _load_prompt_b1:133，会破前缀缓存，需实测成本）。
    const body = [head.head, conflictBlock, catalogBlock, indexBlock, retrievedText].filter(Boolean).join('\n\n');
    const text = process.env.TOMORROW_TIME_ON_TOP === '1'
      ? [head.timeLine, body].filter(Boolean).join('\n\n')
      : [body, head.timeLine].filter(Boolean).join('\n\n');
    const truncated = kept.length !== eligible.length || indexCount !== indexLines.length ||
      (lean && kept.some((fact, i) => fact.text !== eligible[i].text));
    return {
      text,
      included: kept,
      stats: {
        residentCount: head.stats.residentCount,
        profileInline: head.stats.profileInline,
        indexCount,
        indexOmitted: idx.indexOmitted + indexLines.length - indexCount,
        retrievedCount: kept.length,
        hop: { matched: hopMatched, included: kept.filter(isHop).length, trace: hopTrace },
        ...(catalogBlock ? { catalogBytes: Buffer.byteLength(catalogBlock, 'utf8') } : {}),
        ...(conflictBlock ? { conflictBytes: Buffer.byteLength(conflictBlock, 'utf8') } : {}),
        bytes: Buffer.byteLength(text, 'utf8'),
        truncated,
      },
    };
  }
  return { ...assemble(false), lean: assemble(true) };
}
