// DSH R4 日常 100 句（evals/intent/daily-100.mjs）进门禁（cc 2026-12-07）：93 句有期望的全过才放行；7 句存疑不计（口径待用户拍板）。
// 判定口径与脚本一致：③ 取消改期 = chat 且 changeStatement；④ 办完了 = chat 且 doneStatement；其余 = 输入框路由等于期望。
import test from 'node:test';
import assert from 'node:assert/strict';
const D = await import('../../evals/intent/daily-100.mjs');
const { composerRoute, doneStatement, changeStatement } = await import('./intentRouter.js');

const groups = [['闲聊', D.DAILY100_CHAT], ['要办的事', D.DAILY100_PLAN], ['取消改期', D.DAILY100_CANCEL], ['办完了', D.DAILY100_DONE], ['提问', D.DAILY100_QUESTION], ['混合意图', D.DAILY100_MIXED]];
for (const [name, rows] of groups) {
  test('日常 100 句 · ' + name, () => {
    const bad = [];
    for (const [text, expected] of rows) {
      if (expected === null) continue;
      const route = composerRoute(text).route;
      const ok = name === '取消改期' ? route === 'chat' && changeStatement(text)
        : name === '办完了' ? route === 'chat' && doneStatement(text)
        : route === expected;
      if (!ok) bad.push(text + ' → ' + route);
    }
    assert.deepEqual(bad, []);
  });
}
