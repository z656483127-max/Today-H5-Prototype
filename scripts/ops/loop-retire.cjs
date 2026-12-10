#!/usr/bin/env node
// loop-retire.cjs —— 停用某条定时回路时，删掉 loop-heartbeats.json 里那一条（2026-12-11 交接 §9）。
//
// 为什么需要：开关（BRIEF_JOBS=0 / MANAGE_BYPASS=0 …）只让回路不再打点，台账里的旧记录还在，
//   /api/health?detail=1 会一直把这条报成 stale（超过节拍没打点），看起来像坏了。
// 做法：删掉台账里的那条，快照里变回 never（never 不告警）。幂等：本来就不在 = 成功、无需处理。
//
// 用法：
//   node scripts/ops/loop-retire.cjs <loop>            # 删除（已知回路：push_guardian/nightly_rebuild/brief_jobs/tck_pregen/routines/task_reaper/manage_recover）
//   node scripts/ops/loop-retire.cjs <loop> --dry-run  # 只看会删什么，不写
//   node scripts/ops/loop-retire.cjs <loop> --force    # 允许删台账里的自定义回路名
//   node scripts/ops/loop-retire.cjs --list            # 列出当前台账（含状态/多久没跑）
//   node scripts/ops/loop-retire.cjs <loop> --json     # stdout 只输出一行 JSON（脚本/PowerShell 用）
//
// 路径：LOOP_HEARTBEAT_PATH 优先；否则 STORE_DATA_DIR/loop-heartbeats.json；否则 cwd/data/loop-heartbeats.json。
//   （会先尝试读取仓库 .env / .env.local，与 server 同口径；已有进程 env 优先。）
// 注意：如果回路还开着（env 开关没关），下次打点会把它写回来——先关开关，再 retire。
'use strict';

const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
// 与 server.js / server-3803.js 同口径读环境（缺 @next/env 也不阻塞：用当前进程 env）
try {
  const originalLog = console.log;
  console.log = () => {};
  try { require('@next/env').loadEnvConfig(root); } finally { console.log = originalLog; }
} catch { /* 没有 @next/env 时按进程 env 运行 */ }

const loopWatch = require(path.join(root, 'server', 'tomorrow', 'loopWatch.cjs'));

const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
const names = argv.filter((a) => !a.startsWith('--'));
const allowed = new Set(['--json', '--dry-run', '--force', '--list', '--help', '-h']);
const unknown = [...flags].filter((f) => !allowed.has(f));
const json = flags.has('--json');

function usage(exitCode) {
  const text = [
    '用法：node scripts/ops/loop-retire.cjs <loop> [--dry-run] [--force] [--json]',
    '      node scripts/ops/loop-retire.cjs --list [--json]',
    '已知回路：' + Object.keys(loopWatch.LOOP_CADENCE).join(' / '),
  ].join('\n');
  if (json) console.log(JSON.stringify({ ok: false, error: 'usage', usage: text }));
  else console.error(text);
  process.exitCode = exitCode;
}

if (unknown.length > 0) {
  usage(2);
} else if (flags.has('--help') || flags.has('-h')) {
  usage(0);
} else if (flags.has('--list')) {
  const state = loopWatch.readLedger();
  const rows = Object.keys(state.loops)
    .map((name) => ({ name, ...loopWatch.loopHealth(name, state.loops[name]) }))
    .sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : String(a.status).localeCompare(String(b.status))));
  if (json) {
    console.log(JSON.stringify({ ok: true, heartbeat: loopWatch.heartbeatFile(), loops: rows }));
  } else {
    console.log('台账：' + loopWatch.heartbeatFile());
    if (rows.length === 0) console.log('（空：没有回路打过点）');
    for (const row of rows) {
      console.log('- ' + row.name + '  ' + row.status + (row.ageMin == null ? '' : '  ' + row.ageMin + ' 分钟前'));
    }
  }
} else if (names.length !== 1) {
  usage(2);
} else {
  const name = names[0];
  const result = loopWatch.retireLoop(name, { dryRun: flags.has('--dry-run'), force: flags.has('--force') });
  if (json) {
    console.log(JSON.stringify(result));
  } else if (!result.ok) {
    const hints = {
      'unknown-loop': '未知回路名（已登记的 7 条见 --help；自定义回路加 --force）',
      'invalid-name': '回路名只允许小写字母/数字/下划线（2~40 位）',
      'write-failed': '写台账失败（检查文件权限）',
    };
    console.error('失败：' + (hints[result.error] || result.error));
  } else if (!result.retired) {
    console.log(name + ' 不在台账里（无需处理）');
  } else {
    const remaining = result.remaining && result.remaining.length ? result.remaining.join(', ') : '（空）';
    console.log((result.dryRun ? '[dry-run] 将删除 ' : '已删除 ') + name + ' 的心跳；剩余：' + remaining);
  }
  process.exitCode = result.ok ? 0 : 1;
}
