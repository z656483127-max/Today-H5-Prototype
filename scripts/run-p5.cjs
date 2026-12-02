// Use argv directly to keep the full suite below Windows shell command limits.
const { spawnSync } = require('node:child_process');
const { p5TestFiles } = require('../package.json');
const result = spawnSync(process.execPath, ['--test', ...p5TestFiles], { stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
