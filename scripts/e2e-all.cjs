// 真机回放总入口（T4，cc 2026-12-07）：触发式自动跑——部署 / 合并 / 手动任一触发即跑，失败可再触发重跑。
// 用户口径：「自动跑，触发再跑」——不按夜间定时，按事件触发。
// 顺序跑三条脚本（都需要真模型、已起好的服务）：
//   keypath-e2e（关键路径）→ everyday-e2e（日常句分流）→ task-change-e2e（聊天改任务）
// 用法：node scripts/e2e-all.cjs [http://localhost:3803] [--trigger=deploy|merge|manual] [--only=keypath,everyday]
// 输出：data/e2e-reports/<时间>-<trigger>.json（每条脚本的退出码、耗时、PASS/FAIL 行）+ latest.json；
// 退出码：全部通过 0，有失败 1——部署脚本据此告警（start-all / sync-demo 部署成功后调用）。
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const BASE = process.argv.find((a) => /^https?:/.test(a)) || 'http://localhost:3530';
const arg = (k) => (process.argv.find((a) => a.startsWith('--' + k + '=')) || '').split('=')[1] || '';
const trigger = arg('trigger') || 'manual';
const only = arg('only') ? arg('only').split(',') : null;
const SUITES = [
  { name: 'keypath', file: 'keypath-e2e.cjs', timeoutMs: 15 * 60e3 },
  { name: 'everyday', file: 'everyday-e2e.cjs', timeoutMs: 25 * 60e3 },
  { name: 'task-change', file: 'task-change-e2e.cjs', timeoutMs: 10 * 60e3 },
].filter((s) => !only || only.includes(s.name));

// 预热：开发服务改完代码后首次请求要现编译，首个用例常因此超时（实测：改代码后的第一轮 keypath 必挂、第二轮必过）。
// 部署（生产构建）无此问题，预热只是不让编译时间冒充失败。
spawnSync(process.execPath, ['-e', `(async()=>{for(const u of ['/tomorrow.html','/api/tomorrow/health']){try{await fetch(${JSON.stringify(BASE)}+u)}catch{}}})()`], { timeout: 120e3 });
const started = new Date();
const results = [];
for (const s of SUITES) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(__dirname, s.file), BASE], { encoding: 'utf8', timeout: s.timeoutMs, env: { TZ: 'Asia/Shanghai', ...process.env } });
  const out = String(r.stdout || '') + String(r.stderr || '');
  // 失败行连同下一行（everyday 的回复原文缩进在下一行）一起留证据
  const all = out.split('\n');
  const lines = all.flatMap((l, i) => (/^(PASS|FAIL|✓|✗|合计)/.test(l.trim()) ? [l.slice(0, 240)].concat(/^✗/.test(l.trim()) && /^\s{2,}/.test(all[i + 1] || '') ? ['  ↳ ' + all[i + 1].trim().slice(0, 200)] : []) : []));
  // 脚本自己崩了（退出码 2 / 超时）：留 stderr 末尾几行作证据，别只剩一个 FAIL
  if (r.status !== 0 && r.status !== 1) lines.push(...String(r.stderr || r.error || '').split('\n').filter((l) => l.trim() && !/agent-proxy|:443|README|Warning|trace-warnings|Reparsing|eliminate/.test(l)).slice(0, 4).map((l) => '  ! ' + l.slice(0, 200)));
  const ok = r.status === 0 && !/合计 [1-9]\d* 个问题/.test(out);
  results.push({ suite: s.name, ok, exit: r.status, signal: r.signal || null, ms: Date.now() - t0, lines });
  console.log((ok ? 'PASS ' : 'FAIL ') + s.name + '  ' + Math.round((Date.now() - t0) / 1000) + 's  ' + (lines.filter((l) => /^(FAIL|✗)/.test(l.trim())).join(' | ') || (lines.at(-1) || '')));
}
const report = { trigger, base: BASE, startedAt: started.toISOString(), ok: results.every((r) => r.ok), results };
const dir = path.join(__dirname, '..', 'data', 'e2e-reports');
fs.mkdirSync(dir, { recursive: true });
const stamp = started.toISOString().replace(/[:.]/g, '-');
fs.writeFileSync(path.join(dir, stamp + '-' + trigger + '.json'), JSON.stringify(report, null, 2));
fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify(report, null, 2));
console.log('合计：' + results.filter((r) => r.ok).length + '/' + results.length + ' 套通过 · 报告 data/e2e-reports/latest.json');
process.exit(report.ok ? 0 : 1);
