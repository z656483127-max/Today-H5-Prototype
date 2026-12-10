#!/usr/bin/env node
// F10（2026-12-11）：每周失败样本回流提示。
// 只做三件事：
//   ① 调 scripts/eval/inbox.mjs 读候选箱（只读 eval-inbox.json / messages.json）；
//   ② 生成「草稿 JSON + Markdown 审阅单」到 --out-dir；
//   ③ 打印下一步（人工审 → 按 F10 周流程升版进评测集）。
// 明确不做：不写 cases.json / baseline.json / 任何评测集文件；不调模型；不改业务数据；不替人做判定。
// 用法：
//   STORE_DATA_DIR=<数据目录> node scripts/eval/weekly-inbox.mjs --out-dir <审阅包目录> [--week YYYY-MM-DD]
//   node scripts/eval/weekly-inbox.mjs --print-schedule
//   node scripts/eval/weekly-inbox.mjs --help
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const SCHEMA = 'tomorrow-eval-inbox-weekly.v1';
const WEEK_RE = /^\d{4}-\d{2}-\d{2}$/;

function argvValue(name) {
  const i = process.argv.indexOf(name);
  return i > 0 && i + 1 < process.argv.length && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : null;
}
function hasFlag(name) { return process.argv.includes(name); }
function localDate() {
  // 服务器统一 Asia/Shanghai；用 en-CA 拿到 YYYY-MM-DD，避免 UTC 跨日把周一跑成周日。
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function usage() {
  return [
    'F10 每周失败样本回流（只读候选箱，不自动改评测集）',
    '',
    '用法：',
    '  STORE_DATA_DIR=<数据目录> node scripts/eval/weekly-inbox.mjs --out-dir <审阅包目录> [--week YYYY-MM-DD] [--json] [--dry-run]',
    '  node scripts/eval/weekly-inbox.mjs --print-schedule [--out-dir <目录>]',
    '  node scripts/eval/weekly-inbox.mjs --help',
    '',
    '参数：',
    '  --out-dir <dir>   审阅包输出目录；默认 <home>/today-eval-inbox',
    '  --week <date>     文件名日期（默认今天，Asia/Shanghai，YYYY-MM-DD）',
    '  --json            只输出机器可读 JSON',
    '  --dry-run         只打印将写什么，不落盘',
    '  --print-schedule  打印 cron / Windows 计划任务提示，不读候选箱',
    '',
    '本脚本不会写 cases.json / baseline.json；人工审完按 docs/plan/F10-评测回流周流程-20261211.md 升版。',
  ].join('\n');
}
function outDirOf() { return path.resolve(argvValue('--out-dir') || process.env.TOMORROW_EVAL_INBOX_OUT_DIR || path.join(os.homedir(), 'today-eval-inbox')); }
function dataDirOf() { return path.resolve(process.env.STORE_DATA_DIR || path.join(ROOT, 'data')); }

function printSchedule() {
  const node = process.execPath;
  const data = dataDirOf();
  const out = path.join(outDirOf(), 'weekly');
  const log = path.join(outDirOf(), 'cron.log');
  const cron = `0 10 * * 1 cd ${ROOT} && STORE_DATA_DIR=${data} ${node} scripts/eval/weekly-inbox.mjs --out-dir ${out} >> ${log} 2>&1`;
  const schtasks = `schtasks /Create /TN "Today-EvalInbox-Weekly" /SC WEEKLY /D MON /ST 10:00 /F /TR "cmd /c cd /d ${ROOT} && set STORE_DATA_DIR=${data}&& \\"${node}\\" scripts\\eval\\weekly-inbox.mjs --out-dir ${out} >> ${log} 2>&1"`;
  console.log('# Linux cron（每周一 10:00，crontab -e 里加一行）');
  console.log(cron);
  console.log('');
  console.log('# Windows 计划任务（管理员 PowerShell；路径按本机替换后执行）');
  console.log(schtasks);
  console.log('');
  console.log('# 说明：只生成审阅包，不自动改评测集；流程见 docs/plan/F10-评测回流周流程-20261211.md');
}

function runInbox() {
  const res = spawnSync(process.execPath, [path.join(HERE, 'inbox.mjs')], {
    cwd: ROOT, env: process.env, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error('inbox.mjs 退出码 ' + res.status + '：' + String(res.stderr || res.stdout || '').slice(-800));
  let parsed;
  try { parsed = JSON.parse(res.stdout); } catch { throw new Error('inbox.mjs 输出不是 JSON：' + String(res.stdout || '').slice(0, 400)); }
  if (!parsed || parsed.object !== 'evalInboxDrafts' || !Array.isArray(parsed.drafts)) throw new Error('inbox.mjs 输出 schema 不符');
  return parsed;
}

function cell(value, max = 160) {
  return String(value == null ? '' : value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').slice(0, max);
}
function renderMarkdown({ week, dataDir, drafts, generatedAt }) {
  const lines = [];
  lines.push('# 失败样本回流审阅单 · ' + week);
  lines.push('');
  lines.push('> 自动生成，**只读候选箱**。这里不是评测集：本文件与草稿都不会自动改 `cases.json` / `baseline.json`；必须**人工审**完后按流程升版。');
  lines.push('> 流程：`docs/plan/F10-评测回流周流程-20261211.md`；评测集冻结规则：`scripts/eval/README.md` §7。');
  lines.push('');
  lines.push('- 数据目录（只读）：`' + dataDir + '`');
  lines.push('- 候选数：**' + drafts.length + '**');
  lines.push('- 生成时间：' + generatedAt);
  lines.push('- 审阅人：________　复核人：________　完成日期：________');
  lines.push('');
  lines.push('## 怎么审（每条 3 分钟）');
  lines.push('1. 看「用户原话 + 系统回复摘录」，判断这是**真缺口**、**期望过时**、**噪声**，还是**隐私**（隐私立即丢弃，不抄进任何文件）。');
  lines.push('2. 真缺口：先写期望（该用哪些工具 / 该不该更正 → `quality/checks.js` 的 id），再定它进 `scripts/eval/pending/cases-next.json`；**不许**跑完 runner 拿实际命中去填期望。');
  lines.push('3. 期望过时：不改 v1 期望；记到「升版讨论」栏，等下一版评测集一起改。');
  lines.push('4. 审完在下面勾选并签名；结论抄进本周周报。');
  lines.push('');
  lines.push('## 逐条审阅');
  lines.push('');
  if (!drafts.length) {
    lines.push('本周候选箱为空（没有新失败样本）。这是正常结果，不需要补样本。');
    lines.push('');
  }
  drafts.forEach((d, i) => {
    lines.push('### ' + (i + 1) + '. ' + cell(d.draftId, 40) + ' · `' + cell(d.kind, 80) + '` · ' + cell(d.at, 40));
    lines.push('');
    lines.push('- 用户原话：' + cell(d.request, 300));
    lines.push('- 系统回复（摘录）：' + (d.reply ? cell(d.reply, 500) : '（候选箱未保存回复，或按编号/时间没匹配到）'));
    lines.push('- 轮次 / 消息：`turnId=' + cell(d.turnId || '-', 80) + '`　`msgId=' + cell(d.msgId || '-', 80) + '`');
    if (Array.isArray(d.reasons) && d.reasons.length) lines.push('- 触发原因：' + d.reasons.map((r) => '`' + cell(r, 80) + '`').join('、'));
    lines.push('- 判定：☐ 真缺口（修守卫）　☐ 期望过时（升版讨论）　☐ 噪声（丢弃）　☐ 隐私（立即丢弃，不记录）');
    lines.push('- 期望工具：________　不该出现：________');
    lines.push('- 该不该更正：☐ 该　☐ 不该　检查 id：________');
    lines.push('- 备注：________');
    lines.push('');
  });
  lines.push('## 本周结论');
  lines.push('');
  lines.push('- 真缺口：____ 条 → 进 `scripts/eval/pending/cases-next.json`，开发修守卫/行为');
  lines.push('- 期望过时：____ 条 → 升版讨论，不改 v1');
  lines.push('- 噪声：____ 条（原因：________）');
  lines.push('- 隐私：____ 条（已丢弃，未抄录）');
  lines.push('- 是否达到升版条件（累计 ≥5 条真缺口 / 季度）：☐ 是　☐ 否');
  lines.push('');
  lines.push('> 提醒：进评测集的唯一路径是**升版**（新 `cases.vN.json` + 新基线），不是直接改 v1。详见 F10 周流程 §4。');
  return lines.join('\n') + '\n';
}

function main() {
  if (hasFlag('--help') || hasFlag('-h')) { console.log(usage()); return 0; }
  if (hasFlag('--print-schedule')) { printSchedule(); return 0; }

  const week = argvValue('--week') || localDate();
  if (!WEEK_RE.test(week)) throw new Error('--week 必须是 YYYY-MM-DD：' + week);
  const dataDir = dataDirOf();
  const outDir = outDirOf();
  const dryRun = hasFlag('--dry-run');
  const jsonOnly = hasFlag('--json');

  const inbox = runInbox();
  const generatedAt = new Date().toISOString();
  const drafts = inbox.drafts.map((d) => ({ ...d, reviewStatus: 'pending' }));
  const pack = {
    object: 'evalInboxWeekly', schema: SCHEMA, generatedAt, week,
    dataDir, count: drafts.length, drafts,
    policy: '只读候选箱；人工审后按 F10 周流程升版进评测集；本脚本不修改 cases.json / baseline.json',
  };
  const jsonPath = path.join(outDir, 'drafts-' + week + '.json');
  const mdPath = path.join(outDir, 'REVIEW-' + week + '.md');
  const markdown = renderMarkdown({ week, dataDir, drafts, generatedAt });

  if (!dryRun) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(jsonPath, JSON.stringify(pack, null, 2) + '\n');
    fs.writeFileSync(mdPath, markdown);
  }

  if (jsonOnly) {
    console.log(JSON.stringify({ ...pack, outputs: { drafts: jsonPath, review: mdPath }, dryRun }, null, 2));
    return 0;
  }
  const kinds = drafts.reduce((acc, d) => { acc[d.kind] = (acc[d.kind] || 0) + 1; return acc; }, {});
  console.log('F10 每周失败样本回流 · ' + week);
  console.log('候选 ' + drafts.length + ' 条' + (drafts.length ? '：' + Object.entries(kinds).map(([k, n]) => k + ' ' + n).join(' / ') : '（候选箱为空）'));
  console.log('数据目录（只读）：' + dataDir);
  console.log(dryRun ? '（dry-run，未落盘）' : '审阅包：' + jsonPath + ' / ' + mdPath);
  console.log('下一步：人工审（谁审 / 怎么进评测集见 docs/plan/F10-评测回流周流程-20261211.md）');
  console.log('本脚本未修改 cases.json / baseline.json。');
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error('F10 weekly-inbox 失败：' + (error && error.message ? error.message : String(error)));
  process.exitCode = 1;
}
