import test from 'node:test';
import assert from 'node:assert/strict';
import { detectVoice } from './application/voiceDetect.js';
const cases = [
  ['我不干了', '作为负责人，我应该先给客户个交代。', 'social'],
  ['我不干了', '烦死了！总是这样！', 'emotional'],
  ['我不干了', '我意识到我只是有点急。', 'aware'],
  ['我不干了', '我不知道这件事该怎么判断。', 'clear'],
  ['我是负责人，我应该给客户交代', '', 'social'],
  ['从不听我！', '', 'emotional'],
  ['我注意到我越来越急', '', 'aware'],
  ['我没看清考核标准', '', 'clear'],
];
for (const [text, context, expected] of cases) test(expected + ' is anchored in the current utterance or its framing ' + text, async () => {
  const output = await detectVoice({ text, context, llm: { run() { assert.fail('rule hit should skip provider'); } } });
  assert.equal(output.basis, 'rule');
  assert.equal(output.voices[0].voice, expected);
  assert.ok((text + context).includes(output.voices[0].evidence));
});
test('silence, invalid input and fabricated evidence remain distinct', async () => {
  assert.equal((await detectVoice({ text: '' })).code, 'invalid_input');
  assert.equal((await detectVoice({ text: '今天照常' })).code, 'voice.model_unavailable');
  const input = { text: '今天照常', llm: { async run() { return { ok:true, text: JSON.stringify({voices:[{ voice:'clear', confidence:0.9, evidence:'并不存在' }]}) }; } } };
  assert.equal((await detectVoice(input)).ok, false);
  input.llm.run = async () => ({ok:true,text:'{"voices":[{"voice":"clear","confidence":0.8,"evidence":"今天照常"}]}'});
  assert.equal((await detectVoice(input)).basis,'model');
});
