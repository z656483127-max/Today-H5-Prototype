// 审核②（2026-12-07）内测部署开关正确值回归：
//   · MANAGE_BYPASS=0：内部端点不暴露（管理队列恢复轮询/管理接口随之关）；
//   · ROUTINES_TICK=1 / TASK_REAPER_TICK=1：cc 决定内测显式开，不经 MANAGE_BYPASS=1 联动；
//   · TCK_DAILY_LIMIT=12：checklist 口径；
//   · TOMORROW_AGENT_TASKS=1：2026-12-08 DSH #14（AGENT-ROLES §9 后台任务上线；代码默认 0，部署清单显式开）；
//   · runtime-switches.ps1 内置兜底与唯一清单 runtime-switches.json 逐键一致（换机/清单缺失不回退）；
//   · 三条重启路径（start-all / sync-demo）都接同一清单，且脚本不内置弱固定 GUARDIAN_TOKEN。
// 口径文档：docs/plan/内测开关值-20261207.md；部署单 ⑥ / 附 C。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

// 内测口径的唯一开关值表（改值 = 改清单 + 本测试 + 文档，三处一起）
const EXPECTED = {
  TCK_CARD: '1',
  TCK_PREGEN: '1',
  QA_CARD_V2: '1',
  MANAGE_BYPASS: '0',
  ROUTINES_TICK: '1',
  TASK_REAPER_TICK: '1',
  TOMORROW_EXTRACT_MODEL: '1',
  TCK_DAILY_LIMIT: '12',
  TOMORROW_AGENT_TASKS: '1',
  TOMORROW_PROACTIVE_SHADOW: '1',
  TOMORROW_VERIFIER: '1',
};

test('唯一清单：MANAGE_BYPASS=0、例程/租约/后台任务独立开关=1、TCK_DAILY_LIMIT=12（11 键不多不少）', () => {
  const manifest = JSON.parse(read('scripts', 'ops', 'runtime-switches.json'));
  for (const [key, value] of Object.entries(EXPECTED)) {
    assert.equal(manifest.switches[key], value, key + ' 必须 = ' + value);
  }
  assert.deepEqual(Object.keys(manifest.switches).sort(), Object.keys(EXPECTED).sort(), '11 键清单不得增减（增减需同步文档/验证）');
});

test('runtime-switches.ps1 内置兜底值与 JSON 清单逐键一致（清单缺失时同口径）', () => {
  const source = read('scripts', 'ops', 'runtime-switches.ps1');
  const block = /\$script:RuntimeSwitchBuiltinDefaults = \[ordered\]@\{([\s\S]*?)\n\}/.exec(source);
  assert.ok(block, '内置兜底块必须存在');
  for (const [key, value] of Object.entries(EXPECTED)) {
    assert.match(block[1], new RegExp("'" + key + "'\\s*=\\s*'" + value + "'"), key + ' 兜底值必须与清单一致');
  }
});

test('部署脚本单源接入清单，且不再内置弱固定 GUARDIAN_TOKEN（强随机 ≥32 字符）', () => {
  for (const file of ['start-all.ps1', 'sync-demo.ps1']) {
    const source = read('scripts', 'ops', file);
    assert.match(source, /runtime-switches\.ps1/, file + ' 必须走唯一清单（dot-source runtime-switches.ps1）');
    // 只禁止"把样例弱值赋给 GUARDIAN_TOKEN"的代码（注释里作为反例提及不算内置）
    assert.doesNotMatch(source, /GUARDIAN_TOKEN\s*=\s*['"]fixture-guardian-secret['"]/, file + ' 不得内置 fixture-guardian-secret 弱固定 token');
    assert.match(source, /GUARDIAN_TOKEN/, file + ' 必须解析 GUARDIAN_TOKEN（内部端点鉴权）');
  }
  const startAll = read('scripts', 'ops', 'start-all.ps1');
  assert.match(startAll, /Read-FileGuardianToken/, 'start-all 需按 demo .env.local → 主仓 .env.local 顺序解析 token');
  assert.match(startAll, /\.Length -lt 32/, 'start-all 需拦截 <32 字符的弱 token');
  const syncDemo = read('scripts', 'ops', 'sync-demo.ps1');
  assert.match(syncDemo, /\$mainEnvFile = Join-Path \$SRC '\.env\.local'/, 'sync-demo 需在 demo 未配时回退主仓 .env.local');
  assert.match(syncDemo, /\.Length -lt 32/, 'sync-demo 需拦截 <32 字符的弱 token');
});
