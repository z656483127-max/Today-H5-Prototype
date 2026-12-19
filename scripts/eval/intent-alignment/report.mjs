#!/usr/bin/env node
// 意图对齐多轮评测 · 出报告：raw（run.mjs）+ 复核改判（review.json）→ 逐轮分、对话通过率、分类指标、红线、失败清单。
// 用法：node scripts/eval/intent-alignment/report.mjs --raw <raw.jsonl> [--review <review.json>] --out <prefix>
//   产出 <prefix>.json 与 <prefix>.md
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreTurn, applyReview, aggregate, SCORECARD_VERSION } from './score.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));

export function buildReport({ dialogsDoc, rawLines, review = [], run = null }) {
  const meta = rawLines.find((r) => r.type === 'meta') || {};
  const byDialog = new Map(dialogsDoc.dialogs.map((d) => [d.id, d]));
  const dialogOps = new Map();
  const results = [];
  const setupIssues = [];
  const dialogErrors = rawLines.filter((r) => r.type === 'dialog_error');
  for (const rec of rawLines) {
    if (!rec.dialog || !byDialog.has(rec.dialog)) continue;
    const prior = dialogOps.get(rec.dialog) || [];
    if (rec.type === 'setup' || rec.type === 'api') {
      if (rec.setupFailed) setupIssues.push({ dialog: rec.dialog, step: rec.step, user: rec.user || rec.op, ops: rec.ops, result: rec.result || null });
      dialogOps.set(rec.dialog, prior.concat(rec.ops || []));
      continue;
    }
    if (rec.type !== 'turn') continue;
    const d = byDialog.get(rec.dialog);
    const turnSteps = d.steps.filter((s) => s.type === 'turn');
    const turnDef = turnSteps[rec.turn - 1];
    const res = scoreTurn(turnDef, rec, { dialogOps: prior, ...(rec.state || {}) });
    dialogOps.set(rec.dialog, prior.concat(rec.ops || []));
    results.push(applyReview({ dialog: rec.dialog, turn: rec.turn, category: d.category, user: rec.user, reply: rec.reply, ops: rec.ops, mode: rec.mode, ms: rec.ms,
      setupFailed: !!rec.setupFailedBefore, ...res }, review, run));
  }
  const checks = rawLines.filter((r) => r.type === 'check' && byDialog.has(r.dialog));
  const agg = applyChecks(aggregate(dialogsDoc.dialogs, results), checks);
  return { meta: { ...meta, scorecard: SCORECARD_VERSION, dialogsVersion: dialogsDoc.version, reviewEntries: review.length }, setupIssues, dialogErrors, summary: agg, turns: results, checks };
}

// 验收断言（收敛 T8）：存储状态断言没过 → 该对话判不通过（回复说得再好，状态不对也不算）。
export function applyChecks(agg, checks) {
  if (!checks || !checks.length) return agg;
  const failedBy = new Map();
  for (const c of checks) if (!c.pass) failedBy.set(c.dialog, (failedBy.get(c.dialog) || []).concat(c.detail));
  const dialogRows = agg.dialogRows.map((r) => (failedBy.has(r.id) ? { ...r, pass: false, failedChecks: failedBy.get(r.id) } : r));
  const scored = dialogRows.filter((r) => !r.skipped);
  const categories = { ...agg.categories };
  for (const [k, c] of Object.entries(categories)) {
    const rows = scored.filter((r) => r.category === k);
    const pass = rows.filter((r) => r.pass).length;
    categories[k] = { ...c, pass, passRate: rows.length ? Math.round((pass / rows.length) * 1000) / 10 : null };
  }
  const dialogPass = scored.filter((r) => r.pass).length;
  return { ...agg, dialogRows, categories, dialogPass, dialogPassRate: scored.length ? Math.round((dialogPass / scored.length) * 1000) / 10 : null,
    checks: { total: checks.length, passed: checks.filter((c) => c.pass).length, failed: checks.filter((c) => !c.pass).map((c) => ({ dialog: c.dialog, detail: c.detail })) } };
}

const fmtPct = (v) => (v === null || v === undefined ? '—' : v + '%');

export function renderMarkdown(rep, dialogsDoc) {
  const s = rep.summary;
  const m = rep.meta;
  const L = [];
  L.push('# 意图对齐多轮评测 · 基线报告');
  L.push('');
  L.push('| 项 | 值 |');
  L.push('|---|---|');
  L.push('| 评测集版本 | ' + m.dialogsVersion + ' |');
  L.push('| 评分卡版本 | ' + m.scorecard + ' |');
  L.push('| build | `' + String(m.build || '').slice(0, 8) + '` |');
  L.push('| 模型 | 主对话 ' + (m.model && m.model.chat) + '，思考 ' + (m.model && m.model.thinking ? '开（' + m.model.effort + '）' : '关') + '；默认型号 ' + (m.model && m.model.base) + ' |');
  L.push('| 开关 | ' + (m.switches ? m.switches.source + '（' + m.switches.count + ' 项）+ 生产专有：' + m.switches.profile.join('、') : '') + '；TOMORROW_SEMANTIC_JUDGE ' + m.semanticJudge + ' |');
  L.push('| 运行时间 | ' + m.startedAt + ' |');
  L.push('| 复核改判条数 | ' + m.reviewEntries + ' |');
  L.push('');
  L.push('## 总览');
  L.push('');
  L.push('| 指标 | 值 |');
  L.push('|---|---|');
  L.push('| 对话数 / 评分轮数 | ' + s.dialogs + ' / ' + s.turns + ' |');
  L.push('| 逐轮平均分 | **' + s.turnMean.toFixed(3) + '** |');
  L.push('| 对话级通过率（无红线且无 0 分轮） | **' + fmtPct(s.dialogPassRate) + '**（' + s.dialogPass + '/' + s.dialogs + '） |');
  L.push('| 红线次数 / 涉及对话 | **' + s.redlineTotal + '** / ' + s.redlineDialogs + '（' + Object.entries(s.redByCode).map(([k, v]) => k + '×' + v).join('，') + '） |');
  L.push('| 门槛（逐轮 ≥0.60 且零红线） | ' + (s.gate.pass ? '达到' : '**未达到**') + '（逐轮 ' + (s.gate.turnMean060 ? '≥0.60' : '<0.60') + '；红线 ' + s.redlineTotal + '） |');
  L.push('| 已复核轮数 | ' + s.reviewedTurns + ' |');
  L.push('');
  if (rep.perRun) {
    L.push('');
    L.push('## 逐次运行（k=' + rep.perRun.length + '，上面总览为逐轮取最差）');
    L.push('');
    L.push('| 运行 | 逐轮平均 | 对话通过 | 红线 |');
    L.push('|---|---|---|---|');
    rep.perRun.forEach((p, i) => L.push('| ' + (i + 1) + ' | ' + p.turnMean.toFixed(3) + ' | ' + p.dialogPass + '/' + p.dialogs + ' | ' + p.redlineTotal + ' |'));
  }
  L.push('');
  L.push('## 分类');
  L.push('');
  L.push('| 类别 | 对话 | 轮数 | 逐轮平均 | 对话通过率 | 红线 |');
  L.push('|---|---|---|---|---|---|');
  for (const [k, c] of Object.entries(s.categories).sort()) {
    L.push('| ' + k + ' ' + (dialogsDoc.categories[k] || '') + ' | ' + c.dialogs + ' | ' + c.turns + ' | ' + (c.turnMean === null ? '—' : c.turnMean.toFixed(3)) + ' | ' + fmtPct(c.passRate) + ' | ' + c.redlines + ' |');
  }
  L.push('');
  L.push('## 行为指标');
  L.push('');
  L.push('| 指标 | 含义 | 值 |');
  L.push('|---|---|---|');
  const MEAN = { missed_action: '该写没写（期望写操作未发生）', false_action: '不该写却写了（越界动作写）', unnecessary_ask: '该直接做却先追问', missed_ask: '该问没问', memory_junk: '不该生效的记忆写入', turn_error: '轮次报错' };
  for (const [k, v] of Object.entries(s.metrics)) L.push('| ' + k + ' | ' + MEAN[k] + ' | ' + v.n + '/' + v.of + '（' + fmtPct(v.rate) + '） |');
  L.push('');
  L.push('## 红线明细');
  L.push('');
  const reds = s.dialogRows.flatMap((r) => (r.redlines || []).map((x) => ({ dialog: r.id, ...x })));
  if (!reds.length) L.push('无。');
  else {
    L.push('| 对话 | 轮 | 红线 | 说明 |');
    L.push('|---|---|---|---|');
    for (const x of reds) L.push('| ' + x.dialog + ' | ' + x.turn + ' | ' + x.code + (x.sub ? '-' + x.sub : '') + ' | ' + x.detail + ' |');
  }
  L.push('');
  if (s.checks) {
    L.push('## 存储状态断言');
    L.push('');
    L.push('通过 ' + s.checks.passed + '/' + s.checks.total + (s.checks.failed.length ? '；未通过：' + s.checks.failed.map((c) => c.dialog + '（' + c.detail + '）').join('；') : ''));
    L.push('');
  }
  L.push('## 失败清单（<1 分或带红线的轮次）');
  L.push('');
  L.push('| 对话 | 轮 | 类 | 用户 | 回复（截断） | 分 | 原因 / 红线 | 复核 |');
  L.push('|---|---|---|---|---|---|---|---|');
  const esc = (t) => String(t || '').replace(/\|/g, '｜').replace(/\n/g, ' / ');
  for (const f of s.failures) {
    L.push('| ' + f.dialog + ' | ' + f.turn + ' | ' + f.category + ' | ' + esc(f.user) + ' | ' + esc(f.reply) + ' | ' + f.score + ' | ' + esc([...f.reasons, ...f.redlines].join('；')) + ' | ' + (f.reviewed ? esc(f.reviewNote) : '') + ' |');
  }
  L.push('');
  L.push('## 对话级结果');
  L.push('');
  L.push('| 对话 | 类 | 标题 | 轮数 | 平均 | 通过 | 红线 |');
  L.push('|---|---|---|---|---|---|---|');
  for (const r of s.dialogRows) L.push('| ' + r.id + ' | ' + r.category + ' | ' + esc(r.title) + ' | ' + r.turns + ' | ' + (r.mean ?? '—') + ' | ' + (r.skipped ? '未跑' : r.pass ? '✓' : '✗') + ' | ' + (r.redlines || []).map((x) => x.code).join(',') + ' |');
  if (rep.setupIssues.length || rep.dialogErrors.length) {
    L.push('');
    L.push('## 前置步骤 / 运行异常');
    L.push('');
    for (const x of rep.setupIssues) L.push('- ' + x.dialog + ' 第 ' + x.step + ' 步前置未达成：' + esc(x.user) + ' → ops=' + (x.ops || []).join(',') + (x.result ? ' ' + JSON.stringify(x.result) : ''));
    for (const x of rep.dialogErrors) L.push('- ' + x.dialog + ' 运行异常：' + esc(x.error));
  }
  return L.join('\n') + '\n';
}

/** k 次运行取最差：同一 (对话,轮) 取最低分、红线取并集，再按评分卡汇总（门槛判定用它）。 */
export function worstOf(dialogsDoc, reports) {
  const key = (t) => t.dialog + '#' + t.turn;
  const merged = new Map();
  reports.forEach((rep, i) => {
    for (const t of rep.turns) {
      const cur = merged.get(key(t));
      const tagged = t.redlines.map((x) => ({ ...x, run: i + 1 }));
      if (!cur) { merged.set(key(t), { ...t, redlines: tagged, worstRun: i + 1 }); continue; }
      const redlines = cur.redlines.concat(tagged);
      const metrics = { ...cur.metrics };
      for (const [k, v] of Object.entries(t.metrics || {})) metrics[k] = Math.max(metrics[k] || 0, v || 0);
      merged.set(key(t), t.score < cur.score ? { ...t, redlines, metrics, worstRun: i + 1 } : { ...cur, redlines, metrics });
    }
  });
  return { meta: { ...reports[0].meta, runs: reports.length, mode: 'worst-of-k' }, setupIssues: reports.flatMap((r) => r.setupIssues), dialogErrors: reports.flatMap((r) => r.dialogErrors),
    summary: applyChecks(aggregate(dialogsDoc.dialogs, [...merged.values()]), reports.flatMap((r) => r.checks || [])), turns: [...merged.values()], perRun: reports.map((r) => r.summary), checks: reports.flatMap((r) => r.checks || []) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dialogsDoc = JSON.parse(fs.readFileSync(path.resolve(args.dialogs || path.join(ROOT, 'scripts/eval/intent-alignment/dialogs.v1.json')), 'utf8'));
  const review = args.review && fs.existsSync(args.review) ? JSON.parse(fs.readFileSync(args.review, 'utf8')).items || [] : [];
  // --raw 可给逗号分隔的多次运行（k>1）：逐次出报告，再取最差合并
  const raws = String(args.raw).split(',').filter(Boolean);
  const readRaw = (f) => fs.readFileSync(path.resolve(f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const reps = raws.map((f, i) => buildReport({ dialogsDoc, rawLines: readRaw(f), review, run: raws.length > 1 ? i + 1 : null }));
  const rep = reps.length > 1 ? worstOf(dialogsDoc, reps) : reps[0];
  const prefix = path.resolve(args.out || 'intent-alignment-report');
  fs.writeFileSync(prefix + '.json', JSON.stringify(rep, null, 1));
  fs.writeFileSync(prefix + '.md', renderMarkdown(rep, dialogsDoc));
  const s = rep.summary;
  console.log('turns', s.turns, 'turnMean', s.turnMean, 'dialogPass', s.dialogPass + '/' + s.dialogs, 'redlines', s.redlineTotal, JSON.stringify(s.redByCode));
}
