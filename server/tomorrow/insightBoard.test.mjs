// B2 #60 照见 12 格：结构/空态不编造/结局四态记账。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { GRID_TYPES, GRID_LAYERS, OUTCOMES, boardOf, recordOutcome, cellKey } = await import('./insightBoard.js');

test('B2 insightBoard：12 格结构（四类×三层，键唯一）', () => {
  const b = boardOf({ records: [] });
  assert.equal(b.grid.length, 12);
  const keys = b.grid.map((c) => c.key);
  assert.equal(new Set(keys).size, 12, '12 个键互不重复');
  for (const t of GRID_TYPES) for (const l of GRID_LAYERS) assert.ok(keys.includes(cellKey(t, l)));
  assert.equal(b.counts.cells, 12);
  assert.equal(b.counts.filled, 0);
});

test('B2 insightBoard：空态不编造——每格 empty:true 且 note=暂无记录（不编造）', () => {
  const b = boardOf({ records: [] });
  for (const c of b.grid) {
    assert.equal(c.empty, true);
    assert.equal(c.records.length, 0);
    assert.ok(c.note.includes('暂无记录') && c.note.includes('不编造'));
  }
});

test('B2 insightBoard：只装已发生记录；非法 type/layer 进 ignored 不编造进格', () => {
  const records = [
    { id: 'r1', type: '盲区', layer: '思考层', content: '你没质疑过假设A', source_quote: '原文1', created_at: 't1' },
    { id: 'r2', type: '苗头', layer: '规划层', content: '只差一步', source_quote: '原文2', created_at: 't2' },
    { id: 'bad', type: '评分', layer: '进度层', content: '编造内容', created_at: 't3' },
  ];
  const b = boardOf({ records });
  assert.equal(b.counts.filled, 2);
  assert.equal(b.counts.ignored, 1);
  assert.equal(b.ignored.length, 1);
  assert.equal(b.ignored[0].id, 'bad');
  const c1 = b.grid.find((c) => c.key === cellKey('盲区', '思考层'));
  assert.equal(c1.records.length, 1);
  assert.equal(c1.records[0].content, '你没质疑过假设A');
  assert.equal(c1.records[0].sourceQuote, '原文1', '每条可溯源');
});

test('B2 insightBoard：结局四态记账（对/不是/先放着/没反应），at 可注入', () => {
  const records = [{ id: 'r1', type: '盲区', layer: '思考层', content: 'x', created_at: 't1' }];
  const yes = recordOutcome({ records, recordId: 'r1', outcome: '对', at: '2026-11-28T00:00:00Z' });
  assert.equal(yes.ok, true);
  assert.equal(yes.record.outcome, '对');
  assert.equal(yes.record.outcomeAt, '2026-11-28T00:00:00Z');
  assert.ok(yes.record.note.includes('升级为事实'));
  const no = recordOutcome({ records, recordId: 'r1', outcome: '不是' });
  assert.equal(no.ok, true);
  assert.ok(no.record.note.includes('永久归档不再提'), '红线3：否认不再提');
  const park = recordOutcome({ records, recordId: 'r1', outcome: '先放着' });
  assert.ok(park.record.note.includes('不催'));
  const none = recordOutcome({ records, recordId: 'r1', outcome: '没反应' });
  assert.equal(none.record.outcome, '没反应');
  assert.equal(none.record.note, null);
});

test('B2 insightBoard：recordOutcome 失败分支（非法结局/记录不存在）', () => {
  const r = recordOutcome({ records: [], recordId: 'x', outcome: '赞' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'invalid_outcome');
  const nf = recordOutcome({ records: [{ id: 'a', type: '盲区', layer: '思考层', content: 'c' }], recordId: 'b', outcome: '对' });
  assert.equal(nf.ok, false);
  assert.equal(nf.code, 'not_found');
  assert.deepEqual(OUTCOMES, ['对', '不是', '先放着', '没反应']);
});
