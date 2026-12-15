/* 账号模式（/authenticated-muse）的页面装配层。
 *
 * 背景：public/tomorrow.html 的主脚本已按 6 个模块外置；而账号模式沿用既有安全模型
 * —— app/authenticated-muse/view.js 在“整页源码”上做字符串改写（换会话函数、按 owner
 * 前缀存储键、注入账号 UI）。为了不改这套安全模型，这里在服务端把 6 个脚本按文档顺序
 * 装回页面（等价于拆分前的单文件页面），再交给 renderAuthenticatedMuse 处理。
 *
 * 说明：只影响 /authenticated-muse 这一条账号注入路径；public/tomorrow.html 本身仍是
 * 结构 + <script src>。demo/匿名访问不经过这里。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const TOMORROW_SCRIPT_FILES = [
  'js/tomorrow-core.js',
  'js/tomorrow-tasks.js',
  'js/tomorrow-memory.js',
  'js/tomorrow-today.js',
  'js/tomorrow-misc.js',
  'js/tomorrow-chat.js',
];

/*
 * B2（2026-12-15）：public/tomorrow.html 的旧脚本已按组打包（TM_BUNDLE 标记），
 * 而 /authenticated-muse 的账号改写层仍依赖未压缩的原始脚本源码做字符串改写。
 * 这里在装配前把 bundle 标记还原为原始 <script src> 标签（不引入新 TM core），
 * 让 /authenticated-muse 保持原行为；主页面 /tomorrow.html 走新 bundle，互不影响。
 * 若未来移除该旧路由，可连同本函数一起删除。
 */
const LEGACY_GROUPS = {
  early: [
    './card-v2-renderer.js',
    './relation-label-ui.js',
    'tomorrow-reactions.js',
  ],
  main: [
    '/js/tomorrow-core.js',
    '/js/tomorrow-tasks.js',
    '/js/tomorrow-memory.js',
    '/js/tomorrow-today.js',
    '/js/tomorrow-misc.js',
    '/js/tomorrow-opening-hook.js',
    '/js/tomorrow-chat.js',
    '/tomorrow-acceptance-fold.js',
    '/tomorrow-sidebar-order.js',
    '/tomorrow-live-widgets.js',
  ],
  defer: [
    '/tomorrow-reflection.js',
    '/tomorrow-memory-delete.js',
    '/tomorrow-memory-anchors.js',
    '/tomorrow-notifications.js',
    '/tomorrow-export.js',
    '/tomorrow-agent-tasks.js',
    '/tomorrow-v4.js',
    '/suite-citations.js',
    '/review-card.js',
    '/tomorrow-inspiration.js',
    '/tomorrow-share.js',
    '/tomorrow-memory-quiz.js',
  ],
};

export function expandClassicBundles(html) {
  let out = String(html || '');
  out = out.replace(/[ \t]*<script\b[^>]*\bdata-tm-core\b[^>]*><\/script>[ \t]*\r?\n?/g, '');
  for (const [group, files] of Object.entries(LEGACY_GROUPS)) {
    const re = new RegExp('<!--\\s*TM_BUNDLE:' + group + ':BEGIN\\s*-->\\r?\\n?[\\s\\S]*?<!--\\s*TM_BUNDLE:' + group + ':END\\s*-->\\r?\\n?');
    if (!re.test(out)) continue;
    const tags = files.map((src) => '<script src="' + src + '"' + (group === 'defer' ? ' defer' : '') + '></script>').join('\n') + '\n';
    out = out.replace(re, tags);
  }
  return out;
}

/**
 * @param {string} html public/tomorrow.html 的源文本
 * @param {(rel: string) => string} [readScript] 读取 public/ 下相对路径的脚本
 * @returns {string} 内联脚本后的整页源码（供既有账号改写逻辑使用）
 */
export function assembleTomorrowPage(html, readScript) {
  const read = readScript || ((rel) => readFileSync(path.join(process.cwd(), 'public', rel), 'utf8'));
  let out = expandClassicBundles(html);
  for (const rel of TOMORROW_SCRIPT_FILES) {
    const tag = '<script src="/' + rel + '"></script>';
    const parts = out.split(tag);
    if (parts.length !== 2) {
      throw new Error('Expected exactly one ' + tag + ', found ' + (parts.length - 1));
    }
    // 用 split/join（不用 String#replace 的字符串替换）避免脚本里的 $& / $1 被当成替换模板。
    out = parts[0] + '<script>\n' + read(rel) + '\n</script>' + parts[1];
  }
  return out;
}
