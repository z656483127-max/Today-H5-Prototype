#!/usr/bin/env node
// 会话索引离线回填（infoflow 审计「归属→存储」A3，agent-163 2026-12-09）。
// 背景：聊天正文写 messages.json（实测 244+ 会话），列表 convos.json 仅 5 行 → 换设备/清缓存后旧会话不可发现。
// 本脚本从 messages.json 派生会话摘要，幂等补进 convos.json（不覆盖人改标题、默认不剪无消息孤儿行）。
//
// 用法（默认 dry-run，只打印统计）：
//   node scripts/backfill-convos.cjs --data-dir <STORE_DATA_DIR> [--apply] [--prune-orphans]
//   node scripts/backfill-convos.cjs --messages <messages.json> --convos <convos.json> [--apply] [--prune-orphans]
// 说明：--apply 才写盘（tmp+fsync+rename 原子写）；可重复执行，第二次 added=0。写前建议先备份 convos.json。
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) throw Error(name + ' 需要参数值');
  return value;
};
if (args.includes('--help') || args.includes('-h')) {
  console.log('用法: node scripts/backfill-convos.cjs [--messages <path>] [--convos <path>] [--data-dir <dir>] [--apply] [--prune-orphans]');
  process.exit(0);
}
const dataDir = option('--data-dir');
const messages = option('--messages');
const convos = option('--convos');
const apply = args.includes('--apply');
const pruneOrphans = args.includes('--prune-orphans');
const env = { ...process.env };
if (dataDir) env.STORE_DATA_DIR = path.resolve(dataDir);
if (messages) env.TOMORROW_MESSAGES_PATH = path.resolve(messages);
if (convos) env.TOMORROW_CONVOS_PATH = path.resolve(convos);

(async () => {
  const moduleUrl = pathToFileURL(path.join(__dirname, '..', 'server', 'tomorrow', 'conversationsIndex.js')).href;
  const index = await import(moduleUrl);
  const result = index.backfillConvos({ env, apply, pruneOrphans });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
  else if (!apply) console.log('\n(dry-run：未写盘；确认无误后加 --apply)');
})().catch((error) => {
  console.error('backfill-convos failed:', String((error && error.message) || error));
  process.exitCode = 1;
});
