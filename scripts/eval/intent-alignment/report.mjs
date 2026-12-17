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

export function buildReport({ dialogsDoc, rawLines, review = [] }) {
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
      setupFailed: !!rec.setupFailedBefore, ...res }, review));
  }
  const agg = aggregate(dialogsDoc.dialogs, results);
  return { meta: { ...meta, scorecard: SCORECARD_VERSION, dialogsVersion: dialogsDoc.version, reviewEntries: review.length }, setupIssues, dialogErrors, summary: agg, turns: results };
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dialogsDoc = JSON.parse(fs.readFileSync(path.resolve(args.dialogs || path.join(ROOT, 'scripts/eval/intent-alignment/dialogs.v1.json')), 'utf8'));
  const rawLines = fs.readFileSync(path.resolve(args.raw), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const review = args.review && fs.existsSync(args.review) ? JSON.parse(fs.readFileSync(args.review, 'utf8')).items || [] : [];
  const rep = buildReport({ dialogsDoc, rawLines, review });
  const prefix = path.resolve(args.out || 'intent-alignment-report');
  fs.writeFileSync(prefix + '.json', JSON.stringify(rep, null, 1));
  fs.writeFileSync(prefix + '.md', renderMarkdown(rep, dialogsDoc));
  const s = rep.summary;
  console.log('turns', s.turns, 'turnMean', s.turnMean, 'dialogPass', s.dialogPass + '/' + s.dialogs, 'redlines', s.redlineTotal, JSON.stringify(s.redByCode));
}
