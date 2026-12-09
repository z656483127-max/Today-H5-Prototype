// Deliberate reviewed update only; CI never runs this command.
// 用法：node scripts/update-p5-manifest.cjs <人工审核过的用例总数（TAP「# tests」，含平台固有 skip；两平台一致）>
// allowedSkipFiles 是人工维护的平台固有 skip 白名单（run-p5 用）：刷新快照/用例数时原样保留，不自动清空，
// 免得一次清单刷新就把白名单悄悄抹掉（抹掉后所有平台 skip 会立刻报「白名单外 skip」）。
const fs = require('node:fs');
const path = require('node:path');
const { snapshot } = require('./p5-integrity.cjs');
const cases = Number(process.argv[2]);
if (!Number.isSafeInteger(cases) || cases < 1) throw Error('Supply reviewed case count');
const file = path.join(__dirname, 'p5-manifest.json');
let allowedSkipFiles = [];
try {
  const previous = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (Array.isArray(previous.allowedSkipFiles)) allowedSkipFiles = previous.allowedSkipFiles;
} catch { /* 首次生成：没有旧清单就空白名单（显式允许为空） */ }
fs.writeFileSync(file, JSON.stringify({ ...snapshot(), cases, allowedSkipFiles }, null, 2) + '\n');
