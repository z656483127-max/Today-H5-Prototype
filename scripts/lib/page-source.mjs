/* 页面源码读取层（B 线拆分配套，2026-12-11）
 *
 * 背景：public/tomorrow.html 的内联脚本按 6 个模块外置到 public/js/tomorrow-*.js 后，
 * 静态测试不能再假设“页面 JS 只存在于 tomorrow.html 一个文件里”。
 *
 * 口径：
 *   tomorrowHtmlSource()  只读 public/tomorrow.html 本身（行数门 / DOM 结构门必须用它）
 *   tomorrowPageSource()  “整页源码” = HTML + CSS + 按文档顺序拼接的 6 个页面脚本；
 *                          脚本文件不存在时跳过（拆分前/渐进落地时同一份测试仍可跑）。
 *
 * 测试改动约定：只把“读 tomorrow.html 当页面 JS/CSS 源”的读取点换成这里；
 * 断言逐字保留，不放松、不删用例。行数门仍量 HTML 文件本身。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// 文档中的加载顺序：core → tasks → memory → today → misc → chat（chat 末尾含启动序列与 N6 画像页）
export const TOMORROW_SCRIPT_FILES = [
  'public/js/tomorrow-core.js',
  'public/js/tomorrow-tasks.js',
  'public/js/tomorrow-memory.js',
  'public/js/tomorrow-today.js',
  'public/js/tomorrow-misc.js',
  'public/js/tomorrow-chat.js',
];

export const TOMORROW_CSS_FILES = ['public/css/tomorrow.css'];

export function tomorrowHtmlSource() {
  return fs.readFileSync(path.join(ROOT, 'public/tomorrow.html'), 'utf8');
}

export function tomorrowPageSource(separator = '\n') {
  const parts = [tomorrowHtmlSource()];
  for (const rel of TOMORROW_CSS_FILES) {
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) throw new Error('page-source: missing ' + rel);
    parts.push(fs.readFileSync(file, 'utf8'));
  }
  for (const rel of TOMORROW_SCRIPT_FILES) {
    const file = path.join(ROOT, rel);
    // 拆分后这 6 个文件是页面的一部分：漏提交/改名必须立刻红，不能静默少读一段源码。
    if (!fs.existsSync(file)) throw new Error('page-source: missing ' + rel);
    parts.push(fs.readFileSync(file, 'utf8'));
  }
  return parts.join(separator);
}
