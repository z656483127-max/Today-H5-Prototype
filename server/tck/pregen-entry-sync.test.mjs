// server/tck/pregen-entry-sync.test.mjs —— TCK 定时预生成在两个部署入口逐字一致：
// server.js（Docker / npm start）与 server-3803.js（演示部署入口）。只挂一个会导致另一种部署静默不预生成。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const START = '  // TCK 今日卡定时预生成（cc 2026-12-06）';
const END = "    console.log('[guardian] TCK 今日卡预生成已启用";
function block(file) {
  const src = fs.readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
  const a = src.indexOf(START); const b = src.indexOf(END);
  assert.ok(a > 0 && b > a, file + ' 缺少 TCK 预生成块');
  return src.slice(a, b);
}

test('TCK 预生成块：server.js 与 server-3803.js 逐字一致，且受 TCK_CARD + TCK_PREGEN 双开关保护', () => {
  const a = block('server.js'); const b = block('server-3803.js');
  assert.equal(a, b);
  assert.match(a, /process\.env\.TCK_CARD === '1' && process\.env\.TCK_PREGEN === '1'/);
  assert.match(a, /pregenBusy/);
});
