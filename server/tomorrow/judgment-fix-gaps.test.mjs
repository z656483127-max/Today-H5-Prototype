// judgment-fix-gaps.test.mjs —— P2 修复 4：gapDetect standard 语气词前缀容忍（就|随便|大概）。
// 实测问题：“就简单弄弄”等语气词前缀的自然口径不勾销 standard（标签/自然补充两路都需要显式口径）。
// 修复：naturalFields.standard 加前缀（就|随便|大概，至多两连）与尾缀变体（就行/就可以/即可 + 吧/嘛/呗/呀）；
//       标签路（标准：X）里命中明确口径不再因 大概/就 前缀被记 tentative（answered）。
// 回归红线：原精确匹配不变；暂定/待定/问句仍 answered/pending。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenGaps, trackTaskGaps } from './application/gapDetect.js';

const start = '把客厅装一下吧';
const status = (result, slot) => result.gaps.find((row) => row.slot === slot);

// 自然补充路（trackTaskGaps 生产消费路径）：语气词前缀 + 尾缀变体都应勾销 standard。
for (const text of [
  '简单弄弄', '弄弄', '弄一下', '就简单弄弄', '随便弄弄就行', '能住就行', '就随便弄一下', // 原精确/既有口径
  '就简单弄弄就行', '随便弄一下就行', '大概弄弄就行', '就大概弄弄就行', '大概就弄弄', // 语气词前缀（含两连）
  '简单弄弄吧', '就简单弄弄吧', '随便弄弄就行吧', '能住就行吧', '就随便弄一下就行', // 尾缀变体
  '只要能住就行', '就能住就行', '大概能住就行', '随便能住就行', '能住就可以了', // 能…就行 变体
]) {
  test('自然口语标准勾销：' + text, () => {
    assert.equal(status(trackTaskGaps([start, text]), 'standard').state, 'satisfied', text);
  });
}

// 标签路（标准：X）：前缀容忍同样生效，且不破坏精确匹配。
for (const text of ['就简单弄弄', '随便弄弄就行', '能住就行', '大概弄弄就行', '大概能住就行', '简单弄弄']) {
  test('标准标签 + 语气词口径勾销：' + text, () => {
    const row = screenGaps({ text: '标准：' + text, context: start }).gaps.find((g) => g.slot === 'standard');
    assert.equal(row.missing, false, text);
    assert.equal(row.state, 'satisfied', text);
  });
}

test('模糊口径保持 answered：暂定/大概时间/问句不误判为明确标准', () => {
  for (const text of ['标准是暂定保留地板', '标准：大概月底', '标准：能住就行？', '标准：大概就弄弄？']) {
    const row = screenGaps({ text, context: start }).gaps.find((g) => g.slot === 'standard');
    assert.equal(row.state, 'answered', text);
    assert.equal(row.missing, true, text);
  }
});

test('待定与空标准仍 pending，精确匹配语义不破坏', () => {
  assert.equal(screenGaps({ text: '标准：待定', context: start }).gaps.find((g) => g.slot === 'standard').missing, true);
  assert.equal(screenGaps({ text: '标准：；执行人：小李', context: start }).gaps.find((g) => g.slot === 'standard').missing, true);
  const r = trackTaskGaps([start, '标准是暂定保留地板']);
  assert.equal(status(r, 'standard').state, 'answered');
  const pending = trackTaskGaps([start, '标准：待定']);
  assert.equal(status(pending, 'standard').state, 'pending');
});
