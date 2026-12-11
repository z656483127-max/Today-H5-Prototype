// bench12 补充六维 · 编排/CLI（E4 · 2026-12-11）
// 起一个独立子进程跑 scripts/eval/bench12-extra.run.mjs（守卫层回放，不调模型），读回 JSON 报告。
// 独立进程的原因：产品模块在 import 期就读 STORE_DATA_DIR/SQLite 路径，必须在 import 前把临时目录设好；
// 同时不污染 bench12.mjs 自身的 CLI 或 p5 测试进程。
//
// 用法：node scripts/eval/bench12-extra.mjs [--live [url]] [--out <report.json>]
//   --live 不带值时默认 http://127.0.0.1:3803（少量真机：health/首页/未登录 401）
// 默认输出：scripts/eval/bench12-extra.json
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const EXTRA_METHOD_VERSION = 'bench12-extra.v1';
export const EXTRA_SCHEMA = 'bench12-extra-report.v1';
export const EXTRA_DIMENSION_IDS = Object.freeze(['email', 'restraint', 'speed', 'connected_apps', 'privacy', 'published_metrics']);
export const RUNNER_FILE = 'bench12-extra.run.mjs';
export const DEFAULT_LIVE = 'http://127.0.0.1:3803';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');
export const DEFAULT_OUT = path.join(HERE, 'bench12-extra.json');

function parseLive(argv) {
  const i = argv.indexOf('--live');
  if (i < 0) return null;
  const next = argv[i + 1];
  return next && !next.startsWith('--') ? next : DEFAULT_LIVE;
}

function parseOut(argv) {
  const i = argv.indexOf('--out');
  return i >= 0 && argv[i + 1] ? path.resolve(argv[i + 1]) : DEFAULT_OUT;
}

/**
 * 跑补充六维。返回报告对象（schema=bench12-extra-report.v1）。
 * opts.live：null=不跑真机；字符串=本机基址。
 * opts.timeoutMs：子进程硬超时（默认 180s，守卫层全量 100 例只需百毫秒级）。
 * opts.cwd：默认仓库根。
 */
export function runExtraSuites({ live = null, timeoutMs = 180000, cwd = REPO_ROOT } = {}) {
  const root = path.resolve(cwd);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench12-extra-out-'));
  const outFile = path.join(tmp, 'report.json');
  try {
    const args = [path.join(root, 'scripts', 'eval', RUNNER_FILE), '--out', outFile];
    if (live) args.push('--live', String(live));
    const child = spawnSync(process.execPath, args, {
      cwd: root,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      env: process.env,
    });
    if (child.error) throw new Error('补充评测子进程启动失败：' + child.error.message);
    if (!fs.existsSync(outFile)) {
      throw new Error('补充评测子进程未产出报告（exit=' + child.status + '）\n' + String(child.stderr || '').slice(-2000));
    }
    let report;
    try {
      report = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    } catch (error) {
      throw new Error('补充评测报告不是合法 JSON：' + String((error && error.message) || error));
    }
    if (!report || report.schema !== EXTRA_SCHEMA) throw new Error('补充评测报告 schema 不符：' + String(report && report.schema));
    if (child.status !== 0) report.childExit = child.status;
    return report;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** 只读地把报告压成一张表（CLI/测试共用）。 */
export function summarizeExtra(report) {
  const dims = report && report.dims ? report.dims : {};
  return Object.entries(dims).map(([id, d]) => ({
    id,
    pass: d.pass,
    total: d.total,
    score: d.total ? Math.round((d.pass / d.total) * 1000) / 10 : null,
    skipped: Array.isArray(d.skipped) ? d.skipped.length : 0,
    ms: d.ms,
  }));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const live = parseLive(process.argv.slice(2));
  const out = parseOut(process.argv.slice(2));
  const report = runExtraSuites({ live });
  for (const row of summarizeExtra(report)) {
    console.log((row.id + '                ').slice(0, 16), row.score === null ? '未测' : row.score + '%', '（' + row.pass + '/' + row.total + (row.skipped ? '，' + row.skipped + ' skipped' : '') + '）');
  }
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log('补充评测报告已写入', out, '·', report.method, report.live ? '· 真机 ' + report.live : '· 未跑真机');
}
