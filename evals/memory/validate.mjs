// Today 记忆基准题集校验器（R1，2026-12-07）
// 零依赖；node evals/memory/validate.mjs
// 校验：4 批 × 25 题 = 100 题；JSON 合法；字段完整；题型分布（30/20/20/20/10）；
//       id/题目唯一；会话语义（日期、角色、时间顺序）；换值题必须带旧值 forbidden；
//       拒答题 expected 必须表态"没提过/不知道"；forbidden 不得与 expected 矛盾。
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
console.log('全局题型分布（计划）：单次召回 30 / 换值更新 20 / 时间推理 20 / 跨会话汇总 20 / 拒答不编 10');
console.log('全局题型分布（实际）：' + TYPES.map((t) => `${t}=${globalCounts[t]}`).join('  ') + `  合计=${totalCases}`);
console.log(`唯一 id=${seenIds.size}  唯一 question=${seenQuestions.size}`);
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
console.log('PASS：4 批 × 25 = 100 题，JSON 合法，字段完整，题型分布 30/20/20/20/10，id/题目唯一，会话与判分约束全部通过。');
