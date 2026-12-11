// 主页面 CSP（TCK 第二道防线）：script-src 不允许 'unsafe-eval'，卡片代码即使绕过静态闸门也无法把文本当代码执行；
// 同时页面自身不得依赖 eval / new Function / 字符串定时器（否则开了 CSP 会自伤）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import config, { PAGE_CSP } from '../../next.config.mjs';

test('主页面响应带 CSP：禁 eval、允许内联与 blob 模块、禁插件', async () => {
  const rules = await config.headers();
  const page = rules.find((r) => r.source === '/tomorrow.html');
  assert.ok(page, '/tomorrow.html 必须有 CSP 头');
  const csp = page.headers.find((h) => h.key === 'Content-Security-Policy').value;
  assert.equal(csp, PAGE_CSP);
  const script = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('script-src'));
  assert.doesNotMatch(script, /unsafe-eval/);
  assert.match(script, /'unsafe-inline'/);
  assert.match(script, /\bblob:/);
  assert.match(csp, /object-src 'none'/);
});

test('页面与宿主脚本不依赖 eval / new Function / 字符串定时器（CSP 下会失效）', () => {
  // E1 瘦身：原内联脚本块已搬到 public/tomorrow-*.js，扫描面跟着带上（口径不变）
  const files = ['public/tomorrow.html', 'public/card-v2-renderer.js', 'public/tomorrow-reactions.js', 'public/tck/today-tck.js', 'public/tck/host.mjs',
    'public/tomorrow-acceptance-fold.js', 'public/tomorrow-sidebar-order.js', 'public/tomorrow-live-widgets.js',
    // B 线拆分：原内联主脚本拆成 6 个模块，CSP 扫描面必须跟着带上（否则闸门覆盖悄悄变窄）
    'public/js/tomorrow-core.js', 'public/js/tomorrow-tasks.js', 'public/js/tomorrow-memory.js',
    'public/js/tomorrow-today.js', 'public/js/tomorrow-misc.js', 'public/js/tomorrow-chat.js'];
  for (const f of files) {
    const src = fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\beval\s*\(|new\s+Function\s*\(|set(?:Timeout|Interval)\s*\(\s*['"`]/, f);
  }
});
