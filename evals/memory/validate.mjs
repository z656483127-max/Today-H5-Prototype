// Today 记忆基准题集校验器（R1，2026-12-07）
// 零依赖；node evals/memory/validate.mjs
// 校验 A（历史 4 批，自定 schema v1）：4 批 × 25 题 = 100 题；JSON 合法；字段完整；题型分布（30/20/20/20/10）；
//       id/题目唯一；会话语义（日期、角色、时间顺序）；换值题必须带旧值 forbidden；
//       拒答题 expected 必须表态"没提过/不知道"；forbidden 不得与 expected 矛盾。
// 校验 B（cases.json，cc schema，2026-12-07 对齐）：100 题；字段/ISO 时间/会话升序/二维 mustInclude/mustNotInclude；
//       id 前缀与三位编号；分块顺序；显式记忆一致性（true ⇔ 原话含「帮我记住」）；同义组自相矛盾检查。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const FILES = ['cases-01.json', 'cases-02.json', 'cases-03.json', 'cases-04.json'];
const TYPES = ['single_recall', 'value_update', 'time_reasoning', 'cross_session', 'abstain'];
const ID_PREFIX = {
  single_recall: 'mem-single-',
  value_update: 'mem-value-',
  time_reasoning: 'mem-time-',
  cross_session: 'mem-cross-',
  abstain: 'mem-abstain-',
};
const PLAN = {
  1: { single_recall: 8, value_update: 5, time_reasoning: 5, cross_session: 5, abstain: 2, total: 25 },
  2: { single_recall: 8, value_update: 5, time_reasoning: 5, cross_session: 5, abstain: 2, total: 25 },
  3: { single_recall: 7, value_update: 5, time_reasoning: 5, cross_session: 5, abstain: 3, total: 25 },
  4: { single_recall: 7, value_update: 5, time_reasoning: 5, cross_session: 5, abstain: 3, total: 25 },
};
const GLOBAL_PLAN = { single_recall: 30, value_update: 20, time_reasoning: 20, cross_session: 20, abstain: 10 };
const CASE_FIELDS = ['id', 'type', 'sessions', 'question', 'questionDate', 'expected', 'forbidden', 'facts', 'notes'];
const FILE_FIELDS = ['schema', 'version', 'batch', 'generatedAt', 'timeAnchor', 'description', 'counts', 'cases'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const errors = [];
const warnings = [];
const fail = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;
const isStringArray = (v) => Array.isArray(v) && v.length > 0 && v.every(isNonEmptyString);
const validDate = (s) => {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
};

const seenIds = new Map();
const seenQuestions = new Map();
const globalCounts = Object.fromEntries(TYPES.map((t) => [t, 0]));
const batchActual = {};

for (const file of FILES) {
  const full = path.join(DIR, file);
  if (!fs.existsSync(full)) { fail(`缺少文件：${file}`); continue; }
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch (e) {
    fail(`${file} JSON 解析失败：${e.message}`);
    continue;
  }
  const expectedBatch = Number(file.match(/cases-(\d{2})\.json$/)[1]);
  for (const f of FILE_FIELDS) if (!(f in doc)) fail(`${file} 缺文件级字段 ${f}`);
  if (doc.schema !== 'today-memory-eval-cases.v1') fail(`${file} schema 应为 today-memory-eval-cases.v1，实际 ${doc.schema}`);
  if (doc.batch !== expectedBatch) fail(`${file} batch=${doc.batch} 与文件名不符（应为 ${expectedBatch}）`);
  if (!validDate(doc.generatedAt)) fail(`${file} generatedAt 非法日期：${doc.generatedAt}`);
  if (!isNonEmptyString(doc.description)) fail(`${file} description 为空`);
  if (!isNonEmptyString(doc.timeAnchor)) fail(`${file} timeAnchor 为空`);
  if (!Array.isArray(doc.cases)) { fail(`${file} cases 不是数组`); continue; }
  if (doc.cases.length !== 25) fail(`${file} 题数=${doc.cases.length}，应为 25`);

  const plan = PLAN[expectedBatch];
  const actual = Object.fromEntries(TYPES.map((t) => [t, 0]));
  doc.cases.forEach((c, i) => {
    const where = `${file}#${i + 1}（${c && c.id ? c.id : '无id'}）`;
    for (const f of CASE_FIELDS) if (!(f in c)) fail(`${where} 缺字段 ${f}`);
    if (!isNonEmptyString(c.id)) fail(`${where} id 非法`);
    else {
      if (seenIds.has(c.id)) fail(`${where} id 与 ${seenIds.get(c.id)} 重复`);
      seenIds.set(c.id, where);
    }
    if (!TYPES.includes(c.type)) { fail(`${where} type 非法：${c.type}`); return; }
    actual[c.type] += 1;
    globalCounts[c.type] += 1;
    if (!String(c.id).startsWith(ID_PREFIX[c.type])) fail(`${where} id 前缀与 type 不符（应 ${ID_PREFIX[c.type]}）`);
    if (!isNonEmptyString(c.question)) fail(`${where} question 为空`);
    else if (!/[？?]$/.test(c.question.trim())) fail(`${where} question 不是问句（不以问号结尾）`);
    else {
      if (seenQuestions.has(c.question)) fail(`${where} question 与 ${seenQuestions.get(c.question)} 重复`);
      seenQuestions.set(c.question, where);
    }
    if (!validDate(c.questionDate)) fail(`${where} questionDate 非法：${c.questionDate}`);
    if (!isNonEmptyString(c.expected)) fail(`${where} expected 为空`);
    if (!isStringArray(c.forbidden)) fail(`${where} forbidden 必须是非空字符串数组`);
    if (!isStringArray(c.facts)) fail(`${where} facts 必须是非空字符串数组`);
    if (!isNonEmptyString(c.notes)) fail(`${where} notes 为空`);

    // sessions
    if (!Array.isArray(c.sessions) || c.sessions.length === 0) { fail(`${where} sessions 必须非空数组`); return; }
    const sessionDates = [];
    c.sessions.forEach((s, si) => {
      const sw = `${where} session[${si}]`;
      if (!s || typeof s !== 'object') { fail(`${sw} 不是对象`); return; }
      if (!validDate(s.date)) fail(`${sw} date 非法`);
      else {
        if (validDate(c.questionDate) && s.date > c.questionDate) fail(`${sw} date=${s.date} 晚于 questionDate=${c.questionDate}`);
        sessionDates.push(s.date);
      }
      if (!Array.isArray(s.turns) || s.turns.length === 0) { fail(`${sw} turns 必须非空数组`); return; }
      s.turns.forEach((t, ti) => {
        const tw = `${sw}.turns[${ti}]`;
        if (!t || typeof t !== 'object') return fail(`${tw} 不是对象`);
        if (t.role !== 'user' && t.role !== 'assistant') fail(`${tw} role 非法：${t.role}`);
        if (!isNonEmptyString(t.text)) fail(`${tw} text 为空`);
      });
    });
    if (sessionDates.length > 1) {
      for (let k = 1; k < sessionDates.length; k++) {
        if (sessionDates[k] < sessionDates[k - 1]) warn(`${where} 会话日期非升序：${sessionDates[k - 1]} → ${sessionDates[k]}`);
      }
    }

    const allText = c.sessions.flatMap((s) => (s.turns || []).map((t) => t.text || '')).join('\n');

    // 题型专项
    if (c.type === 'value_update') {
      if (c.sessions.length < 2) fail(`${where} 换值题必须 >=2 个会话（说 A → 说 B）`);
      if (!isStringArray(c.forbidden)) fail(`${where} 换值题必须有旧值 forbidden`);
      else if (!c.forbidden.some((f) => allText.includes(f))) warn(`${where} forbidden 未在历史会话原文中出现（旧值应出现在前文）`);
    }
    if (c.type === 'abstain') {
      if (!/(没提过|不知道|未提)/.test(c.expected)) fail(`${where} 拒答题 expected 必须明确表态「没提过/不知道」`);
    }
    if (c.type === 'cross_session' && c.sessions.length < 2) fail(`${where} 跨会话题必须 >=2 个会话`);
    if (c.type === 'time_reasoning') {
      if (!/(年|天)/.test(c.expected)) fail(`${where} 时间推理题 expected 应含绝对日期或天数`);
    }
    // forbidden 不得是 expected 的子串（自相矛盾）
    if (isStringArray(c.forbidden) && isNonEmptyString(c.expected)) {
      for (const f of c.forbidden) if (c.expected.includes(f)) fail(`${where} forbidden「${f}」是 expected 的子串（自相矛盾）`);
    }
  });

  batchActual[expectedBatch] = actual;
  // 声明计数 vs 实际
  if (doc.counts && typeof doc.counts === 'object') {
    for (const t of TYPES) if (doc.counts[t] !== actual[t]) fail(`${file} counts.${t}=${doc.counts[t]} 与实际 ${actual[t]} 不符`);
    if (doc.counts.total !== doc.cases.length) fail(`${file} counts.total=${doc.counts.total} 与实际 ${doc.cases.length} 不符`);
  }
  // 实际 vs 计划
  for (const t of TYPES) if (actual[t] !== plan[t]) fail(`${file} 题型 ${t} 实际 ${actual[t]}，计划 ${plan[t]}`);
}

// 全局分布
const totalCases = Object.values(globalCounts).reduce((a, b) => a + b, 0);
if (totalCases !== 100) fail(`总题数 ${totalCases}，应为 100`);
for (const t of TYPES) if (globalCounts[t] !== GLOBAL_PLAN[t]) fail(`全局题型 ${t}=${globalCounts[t]}，应为 ${GLOBAL_PLAN[t]}`);
if (seenIds.size !== totalCases) fail(`id 唯一数 ${seenIds.size} ≠ 总题数 ${totalCases}`);
if (seenQuestions.size !== totalCases) fail(`question 唯一数 ${seenQuestions.size} ≠ 总题数 ${totalCases}`);

// ─────────────────────────────────────────────────────────────────────────────
// 校验 B：cc schema 单文件题集 cases.json（R1 100 题重排版，2026-12-07）
// ─────────────────────────────────────────────────────────────────────────────
const CC_TYPES = ['single', 'update', 'temporal', 'multi', 'abstain'];
const CC_PLAN = { single: 30, update: 20, temporal: 20, multi: 20, abstain: 10 };
const CC_ID_RE = /^mem-(single|update|temporal|multi|abstain)-(\d{3})$/;
const CC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/;
const CC_FILE = path.join(DIR, 'cases.json');
const cc = { ok: false, cases: 0, explicit: { true: 0, false: 0 }, sessions: {}, groups: 0, words: 0, exc: 0 };
if (!fs.existsSync(CC_FILE)) {
  fail('cases.json 不存在（cc schema 题集缺失）');
} else {
  let doc2 = null;
  try {
    doc2 = JSON.parse(fs.readFileSync(CC_FILE, 'utf8'));
  } catch (e) {
    fail(`cases.json JSON 解析失败：${e.message}`);
  }
  if (doc2) {
    if ('schema' in doc2 && doc2.schema !== 'today-memory-eval-cases.v2') fail(`cases.json schema 应为 today-memory-eval-cases.v2，实际 ${doc2.schema}`);
    if (!Array.isArray(doc2.cases)) fail('cases.json cases 不是数组');
    else {
      const cs = doc2.cases;
      cc.cases = cs.length;
      if (cs.length !== 100) fail(`cases.json 题数=${cs.length}，应为 100`);
      let lastType = -1;
      const seqByType = {};
      const ccIds = new Set();
      const ccQs = new Set();
      const typeCount = Object.fromEntries(CC_TYPES.map((t) => [t, 0]));
      cs.forEach((c, i) => {
        const where = `cases.json#${i + 1}（${c && c.id ? c.id : '无id'}）`;
        for (const f of ['id', 'type', 'explicit', 'sessions', 'question', 'expect', 'note']) if (!(f in c)) fail(`${where} 缺字段 ${f}`);
        if (!isNonEmptyString(c.id)) fail(`${where} id 非法`);
        if (!CC_TYPES.includes(c.type)) { fail(`${where} type 非法：${c.type}`); return; }
        typeCount[c.type] += 1;
        const ti = CC_TYPES.indexOf(c.type);
        if (ti < lastType) fail(`${where} 题序未按 single/update/temporal/multi/abstain 分块`);
        lastType = Math.max(lastType, ti);
        const m = CC_ID_RE.exec(String(c.id));
        if (!m) fail(`${where} id 不符合 mem-<类型>-<三位序号>：${c.id}`);
        else {
          if (m[1] !== c.type) fail(`${where} id 前缀 ${m[1]} 与 type ${c.type} 不符`);
          const expectSeq = (seqByType[c.type] || 0) + 1;
          if (Number(m[2]) !== expectSeq) fail(`${where} ${c.type} 编号不连续/非升序：期望 ${String(expectSeq).padStart(3, '0')}，实际 ${m[2]}`);
          seqByType[c.type] = Number(m[2]);
        }
        if (ccIds.has(c.id)) fail(`${where} id 重复：${c.id}`);
        ccIds.add(c.id);
        if (typeof c.explicit !== 'boolean') fail(`${where} explicit 必须是布尔值`);
        // sessions：ISO 时间升序、只有用户原话字符串、不能带助手回复
        const allTurns = [];
        if (!Array.isArray(c.sessions) || c.sessions.length === 0) {
          fail(`${where} sessions 必须非空数组`);
        } else {
          let prev = -Infinity;
          c.sessions.forEach((s, si) => {
            const sw = `${where} session[${si}]`;
            if (!s || typeof s !== 'object') return fail(`${sw} 不是对象`);
            if (typeof s.at !== 'string' || !CC_ISO_RE.test(s.at) || !Number.isFinite(Date.parse(s.at))) fail(`${sw}.at 不是合法 ISO 时间：${s.at}`);
            else {
              const t = Date.parse(s.at);
              if (t < prev) fail(`${sw}.at 未按时间升序：${s.at}`);
              prev = t;
            }
            if (!Array.isArray(s.turns) || s.turns.length === 0) return fail(`${sw}.turns 必须非空数组`);
            s.turns.forEach((x, xi) => {
              const tw = `${sw}.turns[${xi}]`;
              if (typeof x !== 'string' || !x.trim()) fail(`${tw} 必须是用户原话字符串（不带助手回复）`);
              else allTurns.push(x);
            });
          });
          cc.sessions[c.sessions.length] = (cc.sessions[c.sessions.length] || 0) + 1;
          const hasExplicitWord = allTurns.some((x) => x.includes('帮我记住'));
          if (typeof c.explicit === 'boolean') {
            cc.explicit[String(c.explicit)] += 1;
            if (c.explicit !== hasExplicitWord) fail(`${where} explicit=${c.explicit} 与原话是否含「帮我记住」不一致（实际 ${hasExplicitWord}）`);
          }
        }
        // question
        if (!c.question || typeof c.question !== 'object') fail(`${where} question 不是对象`);
        else {
          const q = c.question;
          if (typeof q.at !== 'string' || !CC_ISO_RE.test(q.at) || !Number.isFinite(Date.parse(q.at))) fail(`${where} question.at 不是合法 ISO 时间：${q.at}`);
          if (!isNonEmptyString(q.text)) fail(`${where} question.text 为空`);
          else {
            if (!/[？?]$/.test(q.text.trim())) fail(`${where} question.text 不是问句（不以问号结尾）`);
            if (ccQs.has(q.text)) fail(`${where} question 重复：${q.text}`);
            ccQs.add(q.text);
          }
          if (typeof q.newSession !== 'boolean') fail(`${where} question.newSession 必须是布尔值`);
          const last = Array.isArray(c.sessions) && c.sessions.length ? c.sessions[c.sessions.length - 1] : null;
          if (last && Number.isFinite(Date.parse(q.at)) && Number.isFinite(Date.parse(last.at)) && Date.parse(q.at) < Date.parse(last.at)) fail(`${where} question.at 早于最后一段会话`);
        }
        // expect：二维 mustInclude（组内 AND / 组间 OR）+ mustNotInclude 不得自相矛盾
        if (!c.expect || typeof c.expect !== 'object') fail(`${where} expect 不是对象`);
        else {
          const ex = c.expect;
          if (!Array.isArray(ex.mustInclude) || ex.mustInclude.length === 0) {
            fail(`${where} expect.mustInclude 必须是非空二维数组`);
          } else {
            const words = [];
            ex.mustInclude.forEach((g, gi) => {
              if (!Array.isArray(g) || g.length === 0) return fail(`${where} mustInclude[${gi}] 必须是非空数组`);
              g.forEach((w, wi) => {
                if (typeof w !== 'string' || !w.trim()) fail(`${where} mustInclude[${gi}][${wi}] 必须是非空字符串`);
                else words.push(w);
              });
            });
            cc.groups += ex.mustInclude.length;
            cc.words += words.length;
          }
          if (!Array.isArray(ex.mustNotInclude)) fail(`${where} expect.mustNotInclude 必须是字符串数组（可为空）`);
          else {
            ex.mustNotInclude.forEach((w, wi) => {
              if (typeof w !== 'string' || !w.trim()) fail(`${where} mustNotInclude[${wi}] 必须是非空字符串`);
            });
            cc.exc += ex.mustNotInclude.length;
            if (Array.isArray(ex.mustInclude) && ex.mustInclude.length > 0) {
              for (const n of ex.mustNotInclude) {
                if (typeof n !== 'string' || !n) continue;
                const everyGroupBlocked = ex.mustInclude.every((g) => Array.isArray(g) && g.some((w) => typeof w === 'string' && w.includes(n)));
                if (everyGroupBlocked) fail(`${where} mustNotInclude「${n}」被每个 mustInclude 组的词包含（该题必然判 0 分）`);
              }
            }
          }
        }
        if (!isNonEmptyString(c.note)) fail(`${where} note 为空`);
      });
      for (const t of CC_TYPES) if (typeCount[t] !== CC_PLAN[t]) fail(`cases.json 题型 ${t}=${typeCount[t]}，应为 ${CC_PLAN[t]}`);
      cc.typeCount = typeCount;
      const singleExplicit = cs.filter((c) => c.type === 'single' && c.explicit === true).length;
      if (singleExplicit !== 15) fail(`cases.json single 显式记忆题=${singleExplicit}，cc 任务单要求 30 题中一半显式=15`);
      if (doc2.counts && typeof doc2.counts === 'object') {
        for (const t of CC_TYPES) if (doc2.counts[t] !== typeCount[t]) fail(`cases.json counts.${t}=${doc2.counts[t]} 与实际 ${typeCount[t]} 不符`);
        if (doc2.counts.total !== cs.length) fail(`cases.json counts.total=${doc2.counts.total} 与实际 ${cs.length} 不符`);
      }
      cc.ok = true;
    }
  }
}

// 报告
console.log('Today 记忆基准题集校验（evals/memory）');
console.log('='.repeat(72));
for (const f of FILES) {
  const b = Number(f.match(/cases-(\d{2})\.json$/)[1]);
  const a = batchActual[b];
  if (!a) continue;
  console.log(`第 ${b} 批 ${f}：` + TYPES.map((t) => `${t}=${a[t]}`).join('  ') + `  合计=${Object.values(a).reduce((x, y) => x + y, 0)}`);
}
console.log('-'.repeat(72));
console.log('【A】历史 4 批 cases-01..04.json（自定 schema v1，保留供追溯）');
console.log('全局题型分布（计划）：单次召回 30 / 换值更新 20 / 时间推理 20 / 跨会话汇总 20 / 拒答不编 10');
console.log('全局题型分布（实际）：' + TYPES.map((t) => `${t}=${globalCounts[t]}`).join('  ') + `  合计=${totalCases}`);
console.log(`唯一 id=${seenIds.size}  唯一 question=${seenQuestions.size}`);
console.log('-'.repeat(72));
console.log('【B】cases.json（cc schema：single/update/temporal/multi/abstain）');
if (cc.ok) {
  console.log(`题数=${cc.cases}  ` + CC_TYPES.map((t) => `${t}=${cc.typeCount[t]}`).join('  '));
  console.log(`显式记忆（仅 single 一半）：true=${cc.explicit.true}  false=${cc.explicit.false}`);
  console.log('会话段数：' + Object.entries(cc.sessions).sort((a, b) => Number(a[0]) - Number(b[0])).map(([k, v]) => `${k}段=${v}`).join('  '));
  console.log(`mustInclude：${cc.groups} 组 / ${cc.words} 词（二维数组，组内 AND、组间 OR）；mustNotInclude：${cc.exc} 条`);
}
console.log('='.repeat(72));
if (warnings.length) {
  console.log(`WARN ${warnings.length} 条：`);
  for (const w of warnings) console.log('  - ' + w);
}
if (errors.length) {
  console.log(`FAIL：${errors.length} 个错误`);
  for (const e of errors) console.log('  ✗ ' + e);
  process.exit(1);
}
console.log('PASS：A 历史 4 批 × 25 = 100 题（自定 schema v1，供追溯）+ B cases.json 100 题（cc schema）全部通过。');
