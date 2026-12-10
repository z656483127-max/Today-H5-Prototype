// server/tck/pregen-entry-sync.test.mjs —— TCK 定时预生成（G1 2026-12-11 起收进唯一节拍器）：
// 两个部署入口共用同一份到期表，只挂一个入口/一份门控都会导致另一种部署静默不预生成。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL('../../' + file, import.meta.url), 'utf8');

test('TCK 预生成：两个部署入口都只调用一次节拍器；门控/去重/首轮在到期表里', () => {
  for (const file of ['server.js', 'server-3803.js']) {
    const source = read(file);
    assert.equal((source.match(/startLoopScheduler\(/g) || []).length, 1, file + '：只留一处节拍器调用');
    assert.doesNotMatch(source, /TCK 今日卡定时预生成/, file + '：预生成块已收进节拍器');
  }
  const scheduler = read('server/tomorrow/loopScheduler.cjs');
  assert.match(scheduler, /env\.TCK_CARD === '1' && env\.TCK_PREGEN === '1'/, 'TCK_CARD + TCK_PREGEN 双开关保护');
  assert.match(scheduler, /name: 'tck_pregen'/, '到期表登记 tck_pregen');
  assert.match(scheduler, /busy: 'skip'/, '上一轮没跑完时跳过，不叠加');
  assert.match(scheduler, /firstDelayMs: 0/, '启动即跑首轮');
  assert.match(scheduler, /runTckPregenTick/, '直连应用服务，不经 HTTP');
});
