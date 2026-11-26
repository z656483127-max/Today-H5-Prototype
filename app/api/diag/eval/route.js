import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { buildBatch } from '@/server/pipeline/generate';

export const dynamic = 'force-dynamic';

const FIX = path.join(process.cwd(), 'server', 'fixtures');
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')); } catch { return null; } };

function stats(nums) {
  if (!nums.length) return { n: 0 };
  const sum = nums.reduce((a, b) => a + b, 0);
  const sorted = [...nums].sort((a, b) => a - b);
  return { n: nums.length, min: sorted[0], max: sorted[sorted.length - 1], avg: Math.round((sum / nums.length) * 10) / 10 };
}

// 真值：实测批次（A 级）
function truth() {
  const batches = read('batches.json')?.batches || [];
  const cards = batches.flatMap((b) => b.widgets || []);
  const perBatch = batches.map((b) => (b.widgets || []).length);
  const actionsPerCard = cards.map((w) => ((w.manifest?.slots?.actions?.defaultValue) || []).length);
  const summaryLens = cards.map((w) => (w.manifest?.summary || '').length).filter((x) => x > 0);
  const zeroAction = actionsPerCard.filter((x) => x === 0).length;
  const actionTypes = {};
  for (const w of cards) for (const a of (w.manifest?.slots?.actions?.defaultValue) || []) actionTypes[a.action] = (actionTypes[a.action] || 0) + 1;
  return {
    batches: batches.length, cards: cards.length,
    cardsPerBatch: stats(perBatch),
    actionCoverage: cards.length ? Math.round((actionsPerCard.filter((x) => x > 0).length / cards.length) * 100) : 0,
    zeroActionRatio: cards.length ? Math.round((zeroAction / cards.length) * 100) : 0,
    summaryLen: stats(summaryLens),
    actionTypes,
  };
}

// 当前生成器：确定性投影（B 级实现，A 级契约）
function generated(runs = 20) {
  const perBatch = [], cardCounts = [], summaryLens = [], actionsPerCard = [], names = [];
  for (let i = 0; i < runs; i++) {
    const b = buildBatch({ kind: 'morning_brief' });
    perBatch.push(b.widgets.length);
    for (const w of b.widgets) {
      cardCounts.push(1);
      summaryLens.push((w.manifest?.summary || '').length);
      actionsPerCard.push(((w.manifest?.slots?.actions?.defaultValue) || []).length);
      names.push(w.manifest?.name || '');
    }
  }
  const dup = names.length - new Set(names).size;
  return {
    runs,
    cardsPerBatch: stats(perBatch),
    actionCoverage: Math.round((actionsPerCard.filter((x) => x > 0).length / actionsPerCard.length) * 100),
    zeroActionRatio: Math.round((actionsPerCard.filter((x) => x === 0).length / actionsPerCard.length) * 100),
    summaryLen: stats(summaryLens),
    duplicateNameRatio: Math.round((dup / names.length) * 100),
  };
}

export async function GET() {
  const t = truth();
  const g = generated(20);
  const gaps = [];
  // 依据实测区间做偏差判定（不是拟合，是对照 A 级分布）
  if (!(g.cardsPerBatch.min >= 3 && g.cardsPerBatch.max <= 7)) gaps.push('cardsPerBatch 超出实测 3-7 区间');
  if (Math.abs(g.actionCoverage - t.actionCoverage) > 15) gaps.push('actionCoverage 偏差 >15pt（真值 ' + t.actionCoverage + '%）');
  if (Math.abs(g.zeroActionRatio - t.zeroActionRatio) > 15) gaps.push('零动作卡比例偏差 >15pt（真值 ' + t.zeroActionRatio + '%）');
  if (Math.abs(g.summaryLen.avg - t.summaryLen.avg) > 20) gaps.push('summary 平均长度偏差 >20 字（真值 ' + t.summaryLen.avg + '）');
  return NextResponse.json({ truth: t, generated: g, gaps, pass: gaps.length === 0 });
}
