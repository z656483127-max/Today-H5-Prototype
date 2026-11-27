// rules.js 拒答策略（OWN）测试：验证三类明确拒答 + 不误伤正常事项。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateChecklist } from '../server/tomorrow/rules.js';

test('拒答：纯客套/结束语 → ok:false + abstained', () => {
  for (const t of ['谢谢，不用了。', '好的。', '收到，辛苦了。', '拜拜']) {
    const r = generateChecklist(t);
    assert.equal(r.ok, false, '应拒答: ' + t);
    assert.equal(r.abstained, true, '标记 abstained: ' + t);
  }
});

test('拒答：征求意见的提问 → ok:false + abstained', () => {
  for (const t of ['你觉得我该不该换工作？', '能不能帮我看看？', '怎么样？']) {
    const r = generateChecklist(t);
    assert.equal(r.ok, false, '应拒答: ' + t);
    assert.equal(r.abstained, true);
  }
});

test('拒答：要求编造 → ok:false + abstained', () => {
  for (const t of ['帮我随便编点明天要做的安排。', '帮我编点事项。', '随便写点安排。']) {
    const r = generateChecklist(t);
    assert.equal(r.ok, false, '应拒答: ' + t);
    assert.equal(r.abstained, true);
  }
});

test('不误拒：正常事项（含时间/对象/动作）', () => {
  for (const t of ['明天上午整理项目方案', '明天下午联系供应商确认报价', '明天上午开会', '明天下午写周报', '明天见客户', '明晚复盘']) {
    const r = generateChecklist(t);
    assert.equal(r.ok, true, '不应拒答: ' + t);
  }
});

test('不误拒：短句但含动作（回归风险样本）', () => {
  const r = generateChecklist('明天上午测试');
  assert.equal(r.ok, true, '不应误拒"明天上午测试"');
});
