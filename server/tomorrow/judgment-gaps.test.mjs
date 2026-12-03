import test from 'node:test';
import assert from 'node:assert/strict';
import { screenGaps, detectGaps } from './application/gapDetect.js';
const samples = [
 ['把客厅装一下吧', true, 6],
 ['项目推进一下', true, 6],
 ['你好，今天过得怎么样', false, 0],
 ['把客厅装一下吧，标准：照明布局下周定稿', true, 5],
 ['项目推进一下。需求方：产品部门；问题：客户无法填写；现状：已有初稿；标准：可以提交；顾虑：尽量少改；执行人：小李；验收人：小周', true, 0],
 ['项目推进一下，标准：待定', true, 6],
 ['帮我写一份项目交付计划', true, 6],
];
for (const [text,triggered,count] of samples) test(text, () => {
 const result=screenGaps({text});
 assert.equal(result.triggered,triggered);
 assert.equal(result.gaps.filter(g=>g.missing).length,count);
 assert.ok(result.questions.length<=3);
});
test('task-linked follow-up clears the confirmed fields and prioritizes acceptance', async () => {
 const input={text:'标准：少于二十页',context:'帮我做项目计划'};
 const result=await detectGaps({...input,llm:{async run(){throw Error('offline')}}});
 assert.equal(result.gaps.find(g=>g.slot==='standard').missing,false);
 assert.match(result.questions[0],/谁验收/);
 assert.equal(screenGaps({text:[]}).code,'invalid_input');
});

test('空标准与空验收人不会被当作已确认信息', () => {
  const result = screenGaps({ text: '项目推进一下。标准：；执行人：小李；验收人：？' });
  assert.equal(result.gaps.find(row => row.slot === 'standard').missing, true);
  assert.equal(result.gaps.find(row => row.slot === 'owner').missing, true);
});
