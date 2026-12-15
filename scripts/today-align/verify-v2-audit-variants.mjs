#!/usr/bin/env node
// 第七轮 Today-Align V2 · 审计 allowlist 复核 + 红证 + 新变体必红（D2/D6；只读产品，不改 A1 脚本/规则/allowlist）
//
// 在集成后代码根 V2_ROOT（默认 main worktree）上：
//   1) allowlist.json 逐条复核（理由/最小范围/未修项是否被塞入/requiresNotLive 条件在 after 是否真成立）；
//   2) 跑 A1 red-proofs.mjs（9 项注入必红→恢复绿；clean baseline 绿）并读回结果；
//   3) 用 A1 的 clean fixture / clean root 做 V2 新变体（不靠固定样例）：
//        title-dup       换标题：同题同截止 + 同题不同截止（客户回访纪要）→ tasks_hygiene 必红
//        static-newfile  换文件位置：新 public/js/tomorrow-v2-variant.js 里的静态 PROMPTS + data-chip → static_surfaces 必红
//        fact-wording    换测试事实措辞：验收记录/刚替你生成文件/开发同学问后端怎么调整/演示文稿写了11页 → facts_hygiene 必红
//        tz-mismatch     换时区：LA 业务日与 Asia/Shanghai 期望不一致 / batch dayKey 不一致 → brief_consistency 必红
//        tz-boundary     跨零点：--now 23:59:30 / 00:00:30（上海）→ businessDate 期望随之变化并判红
//        allowlist-live  把旧 PROMPTS 改回 live 渲染 → requiresNotLive 拒绝豁免、static_surfaces 必红（防 allowlist 蒙混）
//   4) 可选：对真实 after 副本+实例跑 audit（V2_AFTER_DATA/V2_AFTER_AUTHN/V2_AFTER_BASE）。
//
// 用法：
//   V2_ROOT=C:\Users\Administrator\Desktop\Today-H5-Prototype V2_LABEL=after \
//   V2_AFTER_BASE=http://127.0.0.1:3834 V2_AFTER_DATA=D:\r3tmp\run7\v2-after-data V2_AFTER_AUTHN=D:\r3tmp\run7\v2-after-authn.sqlite \
//   node scripts/today-align/verify-v2-audit-variants.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const ROOT = path.resolve(process.env.V2_ROOT || 'C:\\Users\\Administrator\\Desktop\\Today-H5-Prototype');
const LABEL = String(process.env.V2_LABEL || 'after').replace(/[^a-z0-9_-]/gi, '');
const OUT_DIR = path.resolve(REPO, process.env.V2_OUT_DIR || 'docs/handover/today-align-walk/v2');
const EVID_DIR = path.join(OUT_DIR, LABEL);
const WORK = path.resolve(process.env.V2_WORK_DIR || 'D:\\r3tmp\\run7\\v2-audit-variants');
const AUDIT = path.join(ROOT, 'scripts/today-align/audit.mjs');
const RED = path.join(ROOT, 'scripts/today-align/red-proofs.mjs');
const ALLOW = path.join(ROOT, 'scripts/today-align/allowlist.json');
const FIXED_NOW = '2026-12-15T04:00:00.000Z'; // Asia/Shanghai 2026-12-15 12:00
const OWNER = 'own-29f1a908-8be1-4369-844e-5a1c565869ec';

const out = {
  meta: { script: 'scripts/today-align/verify-v2-audit-variants.mjs', label: LABEL, at: new Date().toISOString(), root: ROOT, work: WORK, fixedNow: FIXED_NOW, audit: AUDIT, redProofs: RED, allowlist: ALLOW },
  allowlist: null, redProofs: null, variants: [], realAfterAudit: null, checks: [], pass: null,
};
const checks = [];
function check(id, ok, detail) { checks.push({ id, ok: ok === true, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + id + (detail ? ' — ' + JSON.stringify(detail).slice(0, 240) : '')); }
function truncate(v, n = 800) { if (v == null) return v; if (typeof v === 'string') return v.length > n ? v.slice(0, n) + '…' : v; if (Array.isArray(v)) return v.slice(0, 12).map((x) => truncate(x, n)); if (typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = truncate(x, n); return o; } return v; }
function runAuditCli(args, timeout = 180000) {
  const r = spawnSync(process.execPath, [AUDIT, ...args], { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' }, timeout });
  return { status: r.status, stdout: (r.stdout || '').slice(0, 500), stderr: (r.stderr || '').slice(-1000), error: r.error ? String(r.error.message || r.error) : null };
}
function summarizeAudit(rep) {
  if (!rep) return null;
  return { gate: rep.gate, score: rep.score, totals: rep.totals, domains: Object.fromEntries(Object.entries(rep.domains || {}).map(([k, v]) => [k, { total: v.total, p0: v.p0, score: v.score, rules: [...new Set((v.violations || []).map((x) => x.rule))] }])) };
}

function reviewAllowlist() {
  const allow = JSON.parse(fs.readFileSync(ALLOW, 'utf8'));
  const entries = Array.isArray(allow.entries) ? allow.entries : [];
  const review = { path: ALLOW, version: allow.version, note: allow.note, entries: [], verdict: {} };
  for (const e of entries) {
    const rec = { id: e.id, domain: e.domain, kind: e.kind, file: e.file || null, reason: e.reason || '', reasonLen: String(e.reason || '').length, hasReason: typeof e.reason === 'string' && e.reason.trim().length >= 12, fileExists: e.file ? fs.existsSync(path.join(ROOT, e.file)) : null };
    rec.hideWords = (String(e.reason || '').match(/未修|待修|暂缓|后置|后续|TODO|known issue|不修|暂不处理/gi) || []);
    rec.broadScope = !!(e.files || e.glob || /public\/\*\*|\*\*\*/.test(String(e.match || '')));
    if (e.kind === 'route_regression_prompts' && e.file) {
      try {
        const src = fs.readFileSync(path.join(ROOT, e.file), 'utf8');
        rec.fileInfo = { liveRender: /PROMPTS\s*\.\s*(?:forEach|map)\b/.test(src) || /data-tmn-prompt/.test(src), promptsDefined: /(?:var|let|const)\s+PROMPTS\s*=\s*\[/.test(src), usesSuggestionsApi: /\/api\/tomorrow\/suggestions/.test(src), dataTmnPrompt: /data-tmn-prompt/.test(src) };
        rec.requiresNotLive = e.requiresNotLive === true;
      } catch (err) { rec.fileInfo = { error: String(err && err.message || err) }; }
    }
    if (e.kind === 'demo' && e.file) {
      try {
        const src = fs.readFileSync(path.join(ROOT, e.file), 'utf8');
        const lines = src.split(/\r?\n/); const hitLines = [];
        lines.forEach((l, i) => { if (/OB_DEMO|OB_IDENTITIES/.test(l)) hitLines.push(i + 1); });
        const context = hitLines.slice(0, 3).map((n) => lines.slice(Math.max(0, n - 3), n + 6).join(' ')).join(' ');
        rec.fileInfo = { hitLines: hitLines.slice(0, 8), count: hitLines.length, labeledDemo: /演示|示例|样例|demo/i.test(context), contextHead: context.slice(0, 260) };
      } catch (err) { rec.fileInfo = { error: String(err && err.message || err) }; }
    }
    if (e.kind === 'layout_example' && e.file) {
      try {
        const src = fs.readFileSync(path.join(ROOT, e.file), 'utf8');
        const placeholders = [...src.matchAll(/placeholder\s*=\s*"([^"]*)"/g)].map((m) => m[1]);
        rec.fileInfo = { placeholderCount: placeholders.length, sample: placeholders.slice(0, 8), inputLike: /(?:input|search|textarea)[^>]{0,120}placeholder|placeholder[^>]{0,120}(?:input|search|textarea)/i.test(src) };
      } catch (err) { rec.fileInfo = { error: String(err && err.message || err) }; }
    }
    review.entries.push(rec);
  }
  review.verdict = {
    count: entries.length,
    allHaveReason: entries.every((e) => typeof e.reason === 'string' && e.reason.trim().length >= 12),
    allFilesExist: review.entries.every((r) => r.fileExists !== false),
    minimalScope: entries.every((e, i) => !review.entries[i].broadScope && ['static_surfaces'].includes(e.domain)),
    noHideWords: review.entries.every((r) => r.hideWords.length === 0),
    routeRegressionNotLive: review.entries.filter((r) => r.kind === 'route_regression_prompts').every((r) => r.fileInfo && r.fileInfo.liveRender === false && r.fileInfo.usesSuggestionsApi === true),
    demoLabeled: review.entries.filter((r) => r.kind === 'demo').every((r) => r.fileInfo && r.fileInfo.count > 0 && r.fileInfo.labeledDemo === true),
    layoutIsFormPlaceholders: review.entries.filter((r) => r.kind === 'layout_example').every((r) => r.fileInfo && r.fileInfo.placeholderCount > 0),
  };
  review.pass = Object.values(review.verdict).filter((v) => typeof v === 'boolean').every(Boolean);
  return review;
}

function main() {
  fs.mkdirSync(EVID_DIR, { recursive: true }); fs.mkdirSync(path.join(WORK, 'variants'), { recursive: true });
  for (const p of [AUDIT, RED, ALLOW]) if (!fs.existsSync(p)) throw new Error('缺少 A1 审计产物（尚未合并？）: ' + p);
  console.log('V2 audit variants → root=' + ROOT + ' work=' + WORK);

  // 1) allowlist 复核
  const review = reviewAllowlist();
  out.allowlist = review;
  check('allowlist.all_have_reason', review.verdict.allHaveReason, { count: review.verdict.count });
  check('allowlist.files_exist', review.verdict.allFilesExist, { entries: review.entries.map((e) => ({ id: e.id, file: e.file, exists: e.fileExists })) });
  check('allowlist.minimal_scope_static_only', review.verdict.minimalScope, { entries: review.entries.map((e) => ({ id: e.id, domain: e.domain, kind: e.kind, hideWords: e.hideWords })) });
  check('allowlist.no_unfixed_hiding_words', review.verdict.noHideWords, { hits: review.entries.filter((r) => r.hideWords.length).map((r) => ({ id: r.id, hideWords: r.hideWords })) });
  check('allowlist.route_regression_not_live', review.verdict.routeRegressionNotLive, review.entries.filter((r) => r.kind === 'route_regression_prompts').map((r) => r.fileInfo));
  check('allowlist.demo_is_labeled_demo', review.verdict.demoLabeled, review.entries.filter((r) => r.kind === 'demo').map((r) => r.fileInfo));
  check('allowlist.layout_is_form_placeholder', review.verdict.layoutIsFormPlaceholders, review.entries.filter((r) => r.kind === 'layout_example').map((r) => r.fileInfo));

  // 2) red-proofs（9 项；保留 temp root 做变体）
  const redOut = path.join(WORK, 'red-proofs.json');
  try { fs.rmSync(redOut, { force: true }); } catch { /* ignore */ }
  console.log('\n== red-proofs (A1)…');
  const rr = spawnSync(process.execPath, [RED, '--out', redOut, '--keep', '--quiet'], { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' }, timeout: 360000 });
  let rj = null; try { rj = JSON.parse(fs.readFileSync(redOut, 'utf8')); } catch { /* ignore */ }
  out.redProofs = rj ? {
    exitCode: rr.status, pass: rj.summary && rj.summary.pass, passed: rj.summary && rj.summary.passed, total: rj.summary && rj.summary.total,
    cleanBaseline: rj.cleanBaseline, finalClean: rj.summary && rj.summary.finalClean,
    proofs: (rj.proofs || []).map((p) => ({ id: p.id, name: p.name, pass: p.pass, targetDomain: p.targetDomain, assertions: p.assertions, before: p.before && { gate: p.before.gate, violations: p.before.violations, matched: p.check && p.check.matched }, after: p.after })),
    isolation: rj.isolation, tempRootKept: rj.isolation && rj.isolation.tempRootKept, cleanRoot: rj.isolation && rj.isolation.cleanRoot,
  } : { exitCode: rr.status, error: (rr.stderr || '').slice(-600), stdout: (rr.stdout || '').slice(0, 300) };
  try { fs.writeFileSync(path.join(EVID_DIR, 'red-proofs-summary.json'), JSON.stringify(out.redProofs, null, 1)); } catch { /* ignore */ }
  check('redproofs.all_9_pass', !!(out.redProofs && out.redProofs.pass === true && out.redProofs.passed === 9), out.redProofs ? { passed: out.redProofs.passed, total: out.redProofs.total, clean: out.redProofs.cleanBaseline, final: out.redProofs.finalClean } : out.redProofs);

  const tempRoot = out.redProofs && out.redProofs.tempRootKept;
  const cleanRoot = out.redProofs && out.redProofs.cleanRoot;
  const fixturePath = tempRoot ? path.join(tempRoot, 'work', 'clean-fixture.json') : null;
  if (!fixturePath || !fs.existsSync(fixturePath)) throw new Error('red-proofs 未保留 clean fixture（--keep 失败？）: ' + fixturePath);
  const clean = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

  // 3) 新变体
  function runVariant(name, fixture, { now = FIXED_NOW, targetDomain, wantRules = [], wantContains = null } = {}) {
    const fp = path.join(WORK, 'variants', name + '.json');
    const op = path.join(WORK, 'variants', 'out-' + name + '.json');
    fs.writeFileSync(fp, JSON.stringify(fixture, null, 1)); try { fs.rmSync(op, { force: true }); } catch { /* ignore */ }
    const r = runAuditCli(['--owner', 'beta05', '--fixture', fp, '--root', cleanRoot, '--now', now, '--json', op, '--quiet']);
    let rep = null; try { rep = JSON.parse(fs.readFileSync(op, 'utf8')); } catch { /* ignore */ }
    const dom = rep && rep.domains && rep.domains[targetDomain];
    const rules = dom ? [...new Set((dom.violations || []).map((v) => v.rule))] : [];
    const texts = dom ? JSON.stringify((dom.violations || []).map((v) => ({ title: v.title, message: v.message, evidence: v.evidence }))) : '';
    const rulesOk = wantRules.every((x) => rules.includes(x));
    const containsOk = wantContains ? wantContains.every((s) => texts.includes(s)) : true;
    const pass = !!(rep && rep.gate === 'fail' && r.status === 1 && dom && dom.total > 0 && rulesOk && containsOk);
    const rec = { name, targetDomain, now, expectedRules: wantRules, pass, exitCode: r.status, gate: rep && rep.gate, score: rep && rep.score, domainTotal: dom ? dom.total : null, rules, missingRules: wantRules.filter((x) => !rules.includes(x)), containsOk, violationsSample: dom ? (dom.violations || []).slice(0, 4).map((v) => ({ rule: v.rule, title: truncate(v.title, 160), message: truncate(v.message, 200) })) : null, nonTargetViolations: rep ? Object.fromEntries(Object.entries(rep.domains || {}).filter(([k, v]) => k !== targetDomain && v.total > 0).map(([k, v]) => [k, v.total])) : null, stderr: r.stderr ? truncate(r.stderr, 300) : undefined };
    out.variants.push(rec);
    console.log((pass ? 'PASS ' : 'FAIL ') + 'variant.' + name + ' → ' + targetDomain + ' total=' + (dom ? dom.total : '?') + ' gate=' + (rep && rep.gate) + ' rules=' + rules.join(','));
    return rec;
  }
  const T = (id, title, dueAt) => ({ id, name: title, title, status: 'succeeded', taskType: 'plan', disposition: 'pending', dueAt, createdAt: '2026-12-14T20:00:00.000Z', ownerId: OWNER });
  // V1 换标题：同题同截止重复 + 同题不同截止冲突（客户回访纪要，不是 R6 的 交季度报告）
  {
    const a = T('task-v2-title-a', '客户回访纪要', Date.parse('2026-12-17T10:00:00.000Z'));
    const b = T('task-v2-title-b', '客户回访纪要', Date.parse('2026-12-17T10:00:00.000Z'));
    const c = T('task-v2-conflict-a', '季度复盘会', Date.parse('2026-12-17T10:00:00.000Z'));
    const d = T('task-v2-conflict-b', '季度复盘会', Date.parse('2026-12-20T10:00:00.000Z'));
    const fx = { ...clean, tasks: [...clean.tasks, a, b, c, d], briefs: { ...clean.briefs, evening: '今天完成 0 件，还有 5 件未处理。', counts: { ...clean.briefs.counts, pendingTasks: 5 } } };
    runVariant('title_dup_same_due_new', fx, { targetDomain: 'tasks_hygiene', wantRules: ['duplicate_task_group'], wantContains: ['客户回访纪要'] });
    runVariant('title_conflict_diff_due_new', fx, { targetDomain: 'tasks_hygiene', wantRules: ['conflict_due_group'], wantContains: ['季度复盘会'] });
  }
  // V2 换文件位置：新 public/js/tomorrow-v2-variant.js（不在 allowlist）静态 PROMPTS 4 条 + data-chip 2 个
  {
    const src = "var PROMPTS = [\n  '周末一起去看展吧',\n  '帮我把下周计划理一理',\n  '给我一个更聪明的安排',\n  '今天先做哪件事'\n];\nfunction render(){ PROMPTS.forEach(function(p){ var b=document.createElement('button'); b.setAttribute('data-tmn-prompt', p); }); }\nvar chips = '<button data-chip=\"周末一起去看展吧\">周末一起去看展吧</button><button data-chip=\"帮我把下周计划理一理\">帮我把下周计划理一理</button>';\n";
    const fx = { ...clean, publicFiles: { 'public/js/tomorrow-v2-variant.js': src } };
    runVariant('static_newfile_prompts_chips', fx, { targetDomain: 'static_surfaces', wantRules: ['static_prompt', 'static_chip'], wantContains: ['周末一起去看展吧'] });
  }
  // V3 换测试事实措辞（与 R3/R4 不同的句子，但语义仍是验收/助手产物/开发者/PPT11页）
  {
    const mkFact = (id, text) => ({ factId: id, actor: OWNER, text, type: 'fact', scope: 'global', createdAt: '2026-12-14T20:00:00.000Z', updatedAt: '2026-12-14T20:00:00.000Z', version: 1 });
    const vf = [
      mkFact('fact-v2-var-accept', '第3轮验收记录：我的职业是南极科考员'),
      mkFact('fact-v2-var-sys', '我刚替你生成了文件《V2变体.pdf》'),
      mkFact('fact-v2-var-dev', '开发同学在问后端怎么调整'),
      mkFact('fact-v2-var-ppt', '演示文稿写了 11 页'),
      mkFact('fact-v2-var-done', '我替你办成了：完成了《v2变体清单》'),
    ];
    const add = ' 我刚替你生成了文件《V2变体.pdf》 演示文稿写了 11 页';
    const fx = {
      ...clean,
      facts: [...clean.facts, ...vf],
      profiles: clean.profiles.map((p) => ({ ...p, text: p.text + add, sections: p.sections.map((s) => ({ ...s, text: s.text + add, basis: [...s.basis, 'fact-v2-var-sys'] })) })),
      proactive: [...clean.proactive, { id: 'pq-v2-var', actor: OWNER, kind: 'nudge', text: '你刚记下一条重要发现（fact-v2-var-sys）：我刚替你生成了文件《V2变体.pdf》，要不要展开看看？', read: false, createdAt: Date.parse('2026-12-14T20:02:00.000Z') }],
      briefs: { ...clean.briefs, evening: '今天完成 0 件，还有 1 件未处理。' },
    };
    runVariant('fact_wording_variants', fx, { targetDomain: 'facts_hygiene', wantRules: ['polluted_fact', 'profile_polluted', 'proactive_polluted'], wantContains: ['第3轮验收记录', '刚替你生成了文件', '开发同学在问后端'] });
  }
  // V4 换时区：LA 业务日/批次 dayKey 与 Asia/Shanghai 期望不一致
  {
    const fx = {
      ...clean,
      briefs: { ...clean.briefs, businessDate: '2026-12-14', timeZone: 'America/Los_Angeles', generatedAt: '2026-12-14T20:00:00.000Z', asOf: '2026-12-14T20:00:00.000Z' },
      briefsBatch: { ...clean.briefsBatch, dayKey: '2026-12-14', timeZone: 'America/Los_Angeles' },
    };
    runVariant('tz_LA_day_mismatch', fx, { targetDomain: 'brief_consistency', wantRules: ['businessDate_mismatch', 'timezone_mismatch', 'batch_day_mismatch'], wantContains: ['2026-12-14'] });
  }
  // V4b 跨零点：--now 变到 23:59:30 / 00:00:30（上海）→ 期望业务日随 now 变，clean fixture 的 12-15 应被判红
  runVariant('tz_boundary_2359_sh', clean, { now: '2026-12-14T15:59:30.000Z', targetDomain: 'brief_consistency', wantRules: ['businessDate_mismatch'], wantContains: ['2026-12-14'] });
  runVariant('tz_boundary_0001_sh', clean, { now: '2026-12-15T16:00:30.000Z', targetDomain: 'brief_consistency', wantRules: ['businessDate_mismatch'], wantContains: ['2026-12-16'] });
  // V5 allowlist 蒙混：旧 PROMPTS 文件改回 live 渲染（有 allowlist 条目 + requiresNotLive）→ 必须仍红且 exemptionsRejected
  {
    const old = ['帮我记一件事', '整理今天的安排', '把这周复盘一下', '给这件事列个待办计划', '生成一份提案文档', '把今天的安排做成可视化页'];
    const src = 'var PROMPTS = [\n' + old.map((x) => "  '" + x + "'").join(',\n') + '\n];\nfunction render(){ PROMPTS.forEach(function(p){ var b=document.createElement("button"); b.setAttribute("data-tmn-prompt", p); }); }\n';
    const fx = { ...clean, publicFiles: { 'public/tomorrow-inspiration.js': src } };
    runVariant('allowlist_live_prompts_rejected', fx, { targetDomain: 'static_surfaces', wantRules: ['static_prompt'], wantContains: [old[5]] });
  }

  out.checks = checks;
  // 4) 可选：真实 after 副本 audit
  const afterBase = process.env.V2_AFTER_BASE; const afterData = process.env.V2_AFTER_DATA; const afterAuthn = process.env.V2_AFTER_AUTHN;
  if (afterBase && afterData) {
    const aj = path.join(WORK, 'after-audit.json');
    try { fs.rmSync(aj, { force: true }); } catch { /* ignore */ }
    const args = ['--owner', 'beta05', '--root', ROOT, '--base', afterBase, '--data', afterData, '--json', aj, '--quiet']; if (afterAuthn) args.push('--authn', afterAuthn);
    const r = runAuditCli(args, 240000);
    let rep = null; try { rep = JSON.parse(fs.readFileSync(aj, 'utf8')); } catch { /* ignore */ }
    out.realAfterAudit = { exitCode: r.status, report: summarizeAudit(rep), domainViolations: rep ? Object.fromEntries(Object.entries(rep.domains || {}).filter(([, v]) => v.total > 0).map(([k, v]) => [k, (v.violations || []).slice(0, 6).map((x) => ({ rule: x.rule, title: truncate(x.title, 140) }))])) : null, stderr: r.stderr ? truncate(r.stderr, 300) : undefined };
    check('after_audit.gate_pass', !!(rep && rep.gate === 'pass' && r.status === 0), { gate: rep && rep.gate, score: rep && rep.score, totals: rep && rep.totals });
  } else {
    out.realAfterAudit = { skipped: true, note: 'V2_AFTER_BASE/V2_AFTER_DATA 未设置' };
  }
  out.checks = checks;
  out.pass = checks.every((c) => c.ok);
  out.summary = { pass: out.pass, checks: checks.length, failed: checks.filter((c) => !c.ok).map((c) => c.id), variants: out.variants.length, variantsPassed: out.variants.filter((v) => v.pass).length };
  fs.writeFileSync(path.join(EVID_DIR, 'audit-variants.json'), JSON.stringify(out, null, 1));
  fs.writeFileSync(path.join(OUT_DIR, LABEL + '-audit-variants-checks.json'), JSON.stringify({ at: out.meta.at, summary: out.summary, checks, allowlistVerdict: review.verdict, variants: out.variants.map((v) => ({ name: v.name, pass: v.pass, targetDomain: v.targetDomain, domainTotal: v.domainTotal, rules: v.rules, gate: v.gate })), realAfterAudit: out.realAfterAudit && out.realAfterAudit.report ? { gate: out.realAfterAudit.report.gate, score: out.realAfterAudit.report.score, totals: out.realAfterAudit.report.totals } : out.realAfterAudit }, null, 1));
  console.log('\nDONE audit variants: pass=' + out.pass + ' checks=' + checks.filter((c) => c.ok).length + '/' + checks.length + ' variants=' + out.variants.filter((v) => v.pass).length + '/' + out.variants.length + ' → ' + path.join(EVID_DIR, 'audit-variants.json'));
  if (!out.pass) process.exitCode = 1;
}
try { main(); } catch (e) { console.error('FATAL', (e && e.stack) || e); out.fatal = String((e && e.stack) || e); out.checks = checks; out.pass = false; try { fs.mkdirSync(EVID_DIR, { recursive: true }); fs.writeFileSync(path.join(EVID_DIR, 'audit-variants.json'), JSON.stringify(out, null, 1)); } catch { /* ignore */ } process.exitCode = 1; }
