// Before 基线：灵感/建议的相关性与空结果（任务卡 20261217-02 · 只读评测工具，不进 P5）。
// 每个场景的信号条目标注 valuable/junk；翻完所有批次，统计：个性化建议里 junk 占比、valuable 召回、无价值时是否用起步句凑数。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { suggestionsFromSignals } from '../../server/tomorrow/application/suggestions.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const spec = JSON.parse(fs.readFileSync(path.join(root, 'docs/plan/semantic-eval/suggestion-scenarios.json'), 'utf8'));
const NOW = Date.parse(spec.now);

function collect(signals) {
  const all = []; const seen = new Set(); let exclude = '';
  for (let i = 0; i < 15; i += 1) {
    const r = suggestionsFromSignals(signals, { now: NOW, limit: 5, exclude, refresh: i > 0 });
    for (const it of r.items) if (!seen.has(it.id)) { seen.add(it.id); all.push(it); }
    const next = r.batch.nextExclude.join(',');
    if (!r.batch.hasMore || next === exclude) break;
    exclude = next;
  }
  const first = suggestionsFromSignals(signals, { now: NOW, limit: 5 });
  return { all, first: first.items };
}

const out = [];
for (const sc of spec.scenarios) {
  const signals = { owner: 'eval-' + sc.id, now: NOW, businessDate: spec.businessDate, timezone: 'Asia/Shanghai', pendingHold: [], recentTopics: [], ...sc.signals };
  const { all, first } = collect(signals);
  const label = (it) => {
    const refs = (it.sourceRefs || []).map((r) => sc.labels[r.id]).filter(Boolean);
    if (it.starter) return 'starter';
    if (!refs.length) return 'unlabeled';
    return refs.includes('valuable') ? 'valuable' : 'junk';
  };
  const rows = all.map((it) => ({ text: it.text, template: it.template || null, label: label(it) }));
  const valuableIds = Object.entries(sc.labels).filter(([, v]) => v === 'valuable').map(([k]) => k);
  const hit = new Set(all.flatMap((it) => (it.sourceRefs || []).map((r) => r.id)).filter((id) => sc.labels[id] === 'valuable'));
  const personal = rows.filter((r) => r.label === 'valuable' || r.label === 'junk' || r.label === 'unlabeled');
  out.push({
    id: sc.id, note: sc.note,
    firstPage: first.map((it) => it.text),
    personalized: personal.length, junk: personal.filter((r) => r.label === 'junk').length,
    relevance: personal.length ? +(personal.filter((r) => r.label === 'valuable').length / personal.length).toFixed(3) : null,
    valuableRecall: valuableIds.length ? +(hit.size / valuableIds.length).toFixed(3) : null,
    starterFill: first.some((it) => it.starter),
    empty: first.length === 0,
    rows,
  });
}
const md = ['## Before（当前灵感规则）', '', '| 场景 | 个性化条数 | 其中 junk | relevance | valuable 召回 | 首屏用起步句凑数 | 首屏为空 |', '|---|---|---|---|---|---|---|'];
for (const r of out) md.push(`| ${r.id} | ${r.personalized} | ${r.junk} | ${r.relevance ?? '—'} | ${r.valuableRecall ?? '—'} | ${r.starterFill ? '是' : '否'} | ${r.empty ? '是' : '否'} |`);
md.push('');
for (const r of out) { md.push(`- ${r.id} 首屏：${r.firstPage.map((t) => '「' + t + '」').join(' ')}`); for (const x of r.rows.filter((x) => x.label === 'junk')) md.push(`  - junk：「${x.text}」（${x.template}）`); }
const args = process.argv.slice(2); const j = args.indexOf('--json'); if (j >= 0) fs.writeFileSync(args[j + 1], JSON.stringify(out, null, 1));
console.log(md.join('\n'));
