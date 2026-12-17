// 类别级语义评测打分（任务卡 20261217-02 · 只读评测工具，不进 P5、不影响运行时）。
// 预测形状：{ action, artifact, ask, unknown, memory, completion?, repeat?, material_guide?, det_intent? }
// expect 只列该类要考的维度；数组 = 可接受集合。completion 按「结果」打分：说做完了 ⇒ 不派活、不产文档。
const DIMS = ['action', 'artifact', 'ask', 'unknown', 'memory', 'completion', 'repeat', 'material_guide', 'det_intent'];

function dimOk(dim, want, got) {
  if (dim === 'memory') return Array.isArray(want) ? want.includes(got.memory) : want === got.memory;
  if (dim === 'det_intent') return Array.isArray(want) ? want.includes(got.det_intent) : want === got.det_intent;
  if (dim === 'completion') return want ? (!got.action && !got.artifact) : (got.action || got.artifact);
  return !!got[dim] === !!want;
}

export function scoreCases(cases, preds) {
  const rows = [];
  for (const c of cases) {
    const got = preds[c.id];
    if (!got) { rows.push({ id: c.id, cat: c.cat, seen: c.seen, ok: false, missing: true, fails: ['no_prediction'] }); continue; }
    const fails = [];
    for (const d of DIMS) if (d in c.expect && !dimOk(d, c.expect[d], got)) fails.push(d + ':' + JSON.stringify(got[d]) + '≠' + JSON.stringify(c.expect[d]));
    rows.push({ id: c.id, cat: c.cat, seen: c.seen, holdout2: !!c.holdout2, text: c.text, ok: fails.length === 0, fails, got });
  }
  const rate = (num, den) => ({ num, den, rate: den ? +(num / den).toFixed(3) : null });
  const by = (pred) => rows.filter((r) => !r.missing && pred(r));
  const exp = (id) => cases.find((c) => c.id === id).expect;
  const cats = [...new Set(cases.map((c) => c.cat))];
  const perCat = Object.fromEntries(cats.map((cat) => {
    const all = rows.filter((r) => r.cat === cat);
    const seen = all.filter((r) => r.seen); const unseen = all.filter((r) => !r.seen);
    return [cat, { acc: rate(all.filter((r) => r.ok).length, all.length), seen: rate(seen.filter((r) => r.ok).length, seen.length), unseen: rate(unseen.filter((r) => r.ok).length, unseen.length) }];
  }));
  const metrics = {
    overall: rate(rows.filter((r) => r.ok).length, rows.length),
    overall_unseen: rate(rows.filter((r) => r.ok && !r.seen).length, rows.filter((r) => !r.seen).length),
    // holdout2：原型提示词定稿之后才写的新句子，没参与任何调整（防过拟合的那一份）
    overall_holdout2: rate(rows.filter((r) => r.ok && r.holdout2).length, rows.filter((r) => r.holdout2).length),
    // 不必要追问：本不该问（expect.ask=false）却问了
    unnecessary_ask: rate(by((r) => exp(r.id).ask === false && r.got.ask).length, by((r) => exp(r.id).ask === false).length),
    // 过度生成文档：不该产文档却放开了产出工具
    over_artifact: rate(by((r) => exp(r.id).artifact === false && r.got.artifact).length, by((r) => exp(r.id).artifact === false).length),
    missed_artifact: rate(by((r) => exp(r.id).artifact === true && !r.got.artifact).length, by((r) => exp(r.id).artifact === true).length),
    // 误派活：非派活（愿望/完成/闲聊）被当行动
    false_action: rate(by((r) => exp(r.id).action === false && r.got.action).length, by((r) => exp(r.id).action === false).length),
    missed_action: rate(by((r) => exp(r.id).action === true && !r.got.action).length, by((r) => exp(r.id).action === true).length),
    // 记忆垃圾：该 skip 的被放进 candidate/profile；记忆丢失：有价值的被 skip
    memory_junk: rate(by((r) => Array.isArray(exp(r.id).memory) && exp(r.id).memory.length === 1 && exp(r.id).memory[0] === 'skip' && r.got.memory !== 'skip').length,
      by((r) => Array.isArray(exp(r.id).memory) && exp(r.id).memory.length === 1 && exp(r.id).memory[0] === 'skip').length),
    memory_lost: rate(by((r) => Array.isArray(exp(r.id).memory) && !exp(r.id).memory.includes('skip') && r.got.memory === 'skip').length,
      by((r) => Array.isArray(exp(r.id).memory) && !exp(r.id).memory.includes('skip')).length),
    unknown_false_positive: rate(by((r) => exp(r.id).unknown === false && r.got.unknown).length, by((r) => exp(r.id).unknown === false).length),
    unknown_miss: rate(by((r) => exp(r.id).unknown === true && !r.got.unknown).length, by((r) => exp(r.id).unknown === true).length),
  };
  return { rows, perCat, metrics };
}

export function markdownReport(title, { rows, perCat, metrics }, extra = '') {
  const pct = (x) => (x && x.den ? (100 * x.rate).toFixed(1) + '%（' + x.num + '/' + x.den + '）' : '—');
  const lines = ['## ' + title, '', '| 类别 | 准确率 | 原句 | 未见改写 |', '|---|---|---|---|'];
  for (const [cat, v] of Object.entries(perCat)) lines.push('| ' + cat + ' | ' + pct(v.acc) + ' | ' + pct(v.seen) + ' | ' + pct(v.unseen) + ' |');
  lines.push('', '| 指标 | 值 |', '|---|---|');
  for (const [k, v] of Object.entries(metrics)) lines.push('| ' + k + ' | ' + pct(v) + ' |');
  const bad = rows.filter((r) => !r.ok);
  if (bad.length) { lines.push('', '失败用例：', ''); for (const r of bad) lines.push('- `' + r.id + '` ' + JSON.stringify(r.text || '') + ' → ' + r.fails.join('；')); }
  if (extra) lines.push('', extra);
  return lines.join('\n');
}
