import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { buildBatch } from '@/server/pipeline/generate';
import { buildJudgedBatch } from '@/server/pipeline/judge';

export const dynamic = 'force-dynamic';
const FIX = path.join(process.cwd(), 'server', 'fixtures');
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')); } catch { return null; } };

function stats(nums) {
  if (!nums.length) return { n: 0 };
  const s = [...nums].sort((a, b) => a - b);
  return { n: nums.length, min: s[0], max: s[s.length - 1], avg: Math.round((s.reduce((a, b) => a + b, 0) / s.length) * 10) / 10 };
}

function truth() {
  const batches = read('batches.json')?.batches || [];
  const cards = batches.flatMap((b) => (b.widgets || []));
  const perBatch = batches.map((b) => (b.widgets || []).length);
  const acts = cards.map((w) => ((w.manifest?.slots?.actions?.defaultValue) || []).length);
  return {
    batches: batches.length, cards: cards.length,
    cardsPerBatch: stats(perBatch),
    actionCoverage: Math.round((acts.filter((x) => x > 0).length / cards.length) * 100),
    zeroActionRatio: Math.round((acts.filter((x) => x === 0).length / cards.length) * 100),
    summaryLen: stats(cards.map((w) => (w.manifest?.summary || '').length).filter((x) => x > 0)),
  };
}

function generated(runs) {
  const judged = process.env.FITTED_PIPELINE === '1';
  const perBatch = [], summaryLens = [], actionsPerCard = [], actionTypes = {}, dupWithin = [];
  for (let i = 0; i < runs; i++) {
    const b = judged ? (buildJudgedBatch({ kind: 'morning_brief', seed: 1000 + i }) || buildBatch({ kind: 'morning_brief' })) : buildBatch({ kind: 'morning_brief' });
    perBatch.push(b.widgets.length);
    const names = new Set();
    let dup = 0;
    for (const w of b.widgets) {
      const acts = (w.manifest?.slots?.actions?.defaultValue) || [];
      actionsPerCard.push(acts.length);
      summaryLens.push((w.manifest?.summary || '').length);
      for (const a of acts) actionTypes[a.action] = (actionTypes[a.action] || 0) + 1;
      const nm = w.manifest?.name || '';
      if (names.has(nm)) dup++; else names.add(nm);
    }
    dupWithin.push(dup / Math.max(1, b.widgets.length));
  }
  const avgDupWithin = dupWithin.reduce((a, b) => a + b, 0) / dupWithin.length;
  return {
    mode: judged ? 'judged' : 'projection',
    runs,
    cardsPerBatch: stats(perBatch),
    batchSizes: [...new Set(perBatch)].sort((a, b) => a - b),
    actionCoverage: Math.round((actionsPerCard.filter((x) => x > 0).length / actionsPerCard.length) * 100),
    zeroActionRatio: Math.round((actionsPerCard.filter((x) => x === 0).length / actionsPerCard.length) * 100),
    summaryLen: stats(summaryLens),
    duplicateWithinBatch: Math.round(avgDupWithin * 100),
    actionTypes,
  };
}

// 4 项粗粒度约束（阈值宽，防过拟合）
function check(t, g) {
  const gaps = [];
  if (!(g.cardsPerBatch.min >= 3 && g.cardsPerBatch.max <= 7)) gaps.push('cardsPerBatch 超出 3-7');
  if (g.batchSizes.length < 2) gaps.push('cardsPerBatch 无浮动（应覆盖多个取值）');
  if (g.actionCoverage < 60 || g.actionCoverage > 90) gaps.push('有动作卡占比超出 60-90%（真值 ' + t.actionCoverage + '%）');
  if (g.summaryLen.avg < 36 || g.summaryLen.avg > 76) gaps.push('summary 均值超出 56±20（真值 ' + t.summaryLen.avg + '）');
  if (g.duplicateWithinBatch >= 30) gaps.push('批内名称重复率 >= 30%');
  if (!g.actionTypes['chat.composer.fill']) gaps.push('缺少 chat.composer.fill 动作');
  return gaps;
}

export async function GET() {
  const t = truth();
  const g = generated(20);
  const gaps = check(t, g);
  return NextResponse.json({ truth: t, generated: g, gaps, pass: gaps.length === 0, judged: process.env.FITTED_PIPELINE === '1' });
}
