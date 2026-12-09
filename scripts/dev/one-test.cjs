// 单跑一个/几个测试文件，环境与 p5 门禁一致（cc 开发经验，交接 DSH）：node scripts/dev/one-test.cjs <file.test.mjs> [...]
// 只打印通过/失败汇总与失败行；要看完整输出加 --full。
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..', '..');
const { environment } = require(path.join(root, 'scripts', 'p5-integrity.cjs'));
const full = process.argv.includes('--full');
const files = process.argv.slice(2).filter((a) => a !== '--full');
const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], { cwd: root, env: environment(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const out = r.stdout || '';
process.stdout.write(full ? out : out.split('\n').filter((l) => /^# (pass|fail)|^not ok|error:/.test(l)).join('\n') + '\n');
process.exitCode = r.status || 0;
