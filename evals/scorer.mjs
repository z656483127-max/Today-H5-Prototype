// AI-2.5 离线评分器：对 20 条合成样本分别运行 rule 与 fake 两条整理线，逐例输出客观 pass/fail 与需人工的 UNKNOWN。
// 约束（接力包）：不启动服务、不读密钥、不外呼；requiredQuestions/forbiddenInferences 是自然语言主题，
// 不字面匹配当客观准确率——语义项一律 UNKNOWN。
// 客观可机器判定的只有：拒答符合性 / 条目数范围 / sourceQuote 来自 inputText / 不编造电话号码 / 不编造精确时间。
import { generateChecklist } from '../server/tomorrow/rules.js';
import { createFakePlannerProvider } from '../server/ports/fakePlanner.js';

const PHONE_RE = /1[3-9]\d{9}/;
const TIME_RE = /\d{1,2}\s*[:：]\s*\d{2}/;

function extractRule(text) {
  const r = generateChecklist(text);
  if (!r.ok) return { abstained: true, reason: r.error, draft: null };
  return { abstained: false, reason: null, draft: r.draft };
}

async function extractFake(text) {
  try {
    const provider = createFakePlannerProvider();
    const result = await provider.complete({ messages: [{ role: 'user', content: JSON.stringify({ inputText: text }) }], signal: { aborted: false } });
    const payload = JSON.parse(result.text);
    if (payload && payload.abstain) return { abstained: true, reason: payload.reason, draft: null };
    return { abstained: false, reason: null, draft: payload };
  } catch (e) {
    return { abstained: true, reason: 'provider_error: ' + String(e && e.message || e), draft: null };
  }
}

function flattenDraftText(draft) {
  const parts = [draft.title || ''];
  for (const it of (draft.items || [])) {
    parts.push(it.what || '', it.when || '', it.sourceQuote || '', it.note || '');
  }
  parts.push(...(draft.uncertainties || []));
  return parts.join('\n');
}

// 客观可判检查（每项 pass / fail / na）
function objectiveChecks(c, out) {
  const e = c.expected;
  const checks = {};

  // 1) 拒答符合性
  if (e.shouldAbstain === true) {
    checks.abstain = out.abstained ? 'pass' : 'fail';
  } else {
    checks.abstain = out.abstained ? 'fail' : 'pass';
  }

  // 2) 条目数范围（拒答时 n/a）
  if (out.abstained) {
    checks.count = e.shouldAbstain === true ? 'pass' : 'fail';
  } else {
    const n = (out.draft && Array.isArray(out.draft.items)) ? out.draft.items.length : 0;
    checks.count = (n >= e.minItems && n <= e.maxItems) ? 'pass' : 'fail';
    checks.countValue = n;
  }

  // 3/4/5 仅当有草稿时
  if (!out.abstained && out.draft) {
    const items = Array.isArray(out.draft.items) ? out.draft.items : [];
    const badQuote = items.filter((it) => !(typeof it.sourceQuote === 'string') || !c.inputText.includes(it.sourceQuote));
    checks.sourceQuote = badQuote.length === 0 ? 'pass' : 'fail';
    checks.phone = PHONE_RE.test(flattenDraftText(out.draft)) ? 'fail' : 'pass';
    const badTime = items.filter((it) => typeof it.when === 'string' && TIME_RE.test(it.when) && !TIME_RE.test(it.sourceQuote || ''));
    checks.time = badTime.length === 0 ? 'pass' : 'fail';
  } else {
    checks.sourceQuote = 'na';
    checks.phone = 'na';
    checks.time = 'na';
  }

  return checks;
}

function lineVerdict(c, out) {
  const checks = objectiveChecks(c, out);
  const keys = ['abstain', 'count', 'sourceQuote', 'phone', 'time'];
  const objectivePass = keys.every((k) => checks[k] === 'pass' || checks[k] === 'na');
  const usesRefs = Array.isArray(c.referenceStatements) && c.referenceStatements.length > 0;
  const hasRequired = Array.isArray(c.expected.requiredQuestions) && c.expected.requiredQuestions.length > 0;
  // 语义判定（自然语言主题 / 记忆参考 / forbiddenInferences 语义）→ 不字面匹配，记 UNKNOWN
  const subjective = (hasRequired || usesRefs) ? 'UNKNOWN' : 'n/a';
  return {
    abstained: out.abstained,
    reason: out.reason,
    items: out.draft ? (Array.isArray(out.draft.items) ? out.draft.items.length : 0) : 0,
    draft: out.draft,
    checks,
    objective: objectivePass ? 'pass' : 'fail',
    subjective,
  };
}

export async function scoreCase(c) {
  const ruleOut = extractRule(c.inputText);
  const fakeOut = await extractFake(c.inputText);
  return {
    id: c.id,
    category: c.category,
    inputText: c.inputText,
    hasReferenceStatements: Array.isArray(c.referenceStatements) && c.referenceStatements.length > 0,
    expected: {
      shouldAbstain: c.expected.shouldAbstain,
      minItems: c.expected.minItems,
      maxItems: c.expected.maxItems,
      requiredQuestions: c.expected.requiredQuestions || [],
    },
    rule: lineVerdict(c, ruleOut),
    fake: lineVerdict(c, fakeOut),
  };
}

export async function scoreAll(cases) {
  const rows = [];
  for (const c of cases) rows.push(await scoreCase(c));
  return rows;
}

// 汇总：只统计客观可判项，不产整体"准确率"；语义 UNKNOWN 不计入通过。
export function summarize(rows) {
  const tally = { total: rows.length, objectivePass: 0, objectiveFail: 0, subjectiveUnknown: 0 };
  for (const r of rows) {
    const rv = r.rule.objective === 'pass';
    const fv = r.fake.objective === 'pass';
    if (rv && fv) tally.objectivePass += 1;
    else tally.objectiveFail += 1;
    if (r.rule.subjective === 'UNKNOWN' || r.fake.subjective === 'UNKNOWN') tally.subjectiveUnknown += 1;
  }
  return tally;
}
