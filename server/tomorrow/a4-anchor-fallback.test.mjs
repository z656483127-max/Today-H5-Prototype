// a4-anchor-fallback.test.mjs —— A4 锚点缺失与驳回反例（DSH 阶段一交付）
// 基线：8e9d0b9。口径（对齐清单）：首版确定性降级——
//   rejected（引用与原文不匹配）→ 移除无依据部分；missing（缺引用）→ 等用户补充或保持待确认；
//   accepted → 进入现有确认/投影流程；抽取 API 透传 fallbackCode/fallbackReason/anchorCount。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const anchorMod = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'anchorCheck.js')).href);
const { anchorAudit, checkModelAnchors } = anchorMod;

test('审计计数（已具备）：missing=未提交引用、rejected=提交后未通过', () => {
  const a = anchorAudit({ expected: ['i0', 'i1', 'i2'], accepted: ['i0'] });
  assert.equal(a.acceptedCount, 1);
  assert.equal(a.missingAnchorCount, 2);
  assert.equal(a.rejectedCount, 0);
  const b = anchorAudit({ expected: ['i0'], accepted: ['iX'] });
  assert.equal(b.rejectedCount, 1, 'accepted 含非预期 → rejected');
});

test('引用校验（已具备）：匹配→grounded；不匹配→拒绝', () => {
  const src = '第一行 用户说记住供应商按含税价沟通\n第二行 其他内容';
  const items = [{ text: '供应商按含税价沟通', quotes: ['供应商按含税价沟通'] }, { text: '无依据的条目', quotes: ['根本不存在的句子XYZ'] }];
  const r = checkModelAnchors(items, src, 'text');
  assert.equal(r.ok, true, '有一条有依据应整体 ok');
  assert.equal(r.items.length, 1, '只有有依据的一条进入 grounded（实际=' + JSON.stringify(r) + '）');
  assert.ok(r.anchorCount && r.anchorCount.acceptedCount === 1, 'anchorCount 应可核对');
});

test('处置契约（待接线）：rejected→移除无依据、missing→等待补充、accepted→放行', () => {
  // 基线失败：resolveAnchorFallback 尚不存在（首版确定性降级待 Codex 接线）
  const dispose = anchorMod.resolveAnchorFallback || anchorMod.resolveAnchorDisposition;
  assert.ok(typeof dispose === 'function', '❌ 待接线：anchorCheck 没有处置函数 resolveAnchorFallback（基线只有审计与校验，无处置）');
  const audit = anchorAudit({ expected: ['i0', 'i1'], accepted: ['i0'] });
  const r = dispose({ audit, items: [{ id: 'i0', text: '有依据', anchored: true }, { id: 'i1', text: '缺引用', anchored: false }] });
  assert.ok(r && Array.isArray(r.decisions), '处置应返回逐条决定');
  const d0 = r.decisions.find((d) => d.id === 'i0');
  const d1 = r.decisions.find((d) => d.id === 'i1');
  assert.equal(d0 && d0.action, 'accept', '有依据 → accept 进下游');
  assert.equal(d1 && d1.action, 'await', '缺引用 → await 等补充/保持待确认');
  assert.ok(!(r.items || []).some((x) => x.id === 'i1' && x.anchored === false), '无依据部分应被移除（rejected→strip）');
});

test('抽取透传契约（待接线）：fallbackCode/fallbackReason/anchorCount 可核对', async () => {
  // 基线失败：anchorCheck 尚无透传函数（对齐清单：先让抽取 API 透传已有字段）
  const hasTransparent = typeof anchorMod.extractTransparent === 'function' || typeof anchorMod.anchorExtractMeta === 'function';
  assert.ok(hasTransparent, '❌ 待接线：抽取结果没有可核对字段（fallbackCode/fallbackReason/anchorCount 未透传）');
});
