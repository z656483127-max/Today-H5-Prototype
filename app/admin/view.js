import { authnEnabled } from '../../server/tomorrow/authn/index.js';
import { requireAdmin } from '../../server/tomorrow/application/admin.js';

export const ADMIN_PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'private, no-store',
  'Vary': 'Cookie',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "frame-ancestors 'none'; base-uri 'none'",
};

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

const ADMIN_CSS = `
:root { --line: #d8dee7; --muted: #5b6470; --brand: #1459a3; --bg: #f6f8fb; }
* { box-sizing: border-box; }
body.admin-body { margin: 0; font-family: system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif; background: var(--bg); color: #1c232c; min-height: 100vh; }
.admin-shell { max-width: 76rem; margin: 0 auto; padding: 0 1rem 2.5rem; }
.admin-topbar { display: flex; justify-content: space-between; align-items: center; gap: .75rem; padding: .8rem 0; border-bottom: 1px solid var(--line); margin-bottom: 1rem; flex-wrap: wrap; }
.admin-brand { display: flex; align-items: baseline; gap: .5rem; }
.admin-brand b { font-size: 1.05rem; }
.admin-brand span { color: var(--muted); font-size: .8rem; }
.admin-user { color: var(--muted); font-size: .875rem; display: flex; gap: .75rem; align-items: center; }
.admin-user a { color: var(--brand); }
.admin-nav { display: flex; gap: .3rem; flex-wrap: wrap; margin-bottom: 1.25rem; }
.admin-nav a { padding: .5rem .9rem; border-radius: .5rem; text-decoration: none; color: inherit; font-size: .9rem; border: 1px solid transparent; }
.admin-nav a:hover { background: #e9eef6; }
.admin-nav a.active { background: var(--brand); color: #fff; }
.admin-card { background: #fff; border: 1px solid var(--line); border-radius: .75rem; padding: 1.1rem 1.25rem; margin-bottom: 1rem; }
.admin-card h2 { margin: 0 0 .75rem; font-size: 1rem; }
.admin-card h1 { margin: 0 0 .25rem; font-size: 1.3rem; }
.table-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: .6rem; background: #fff; }
.admin-table { width: 100%; border-collapse: collapse; font-size: .875rem; min-width: 46rem; }
.admin-table th, .admin-table td { padding: .6rem .65rem; border-bottom: 1px solid var(--line); text-align: left; vertical-align: middle; overflow-wrap: anywhere; }
.admin-table th { white-space: nowrap; color: var(--muted); font-weight: 600; background: #f2f5f9; position: sticky; top: 0; }
.admin-table tbody tr:hover { background: #f7fafd; }
.admin-table tbody tr:last-child td { border-bottom: none; }
.empty-row td { text-align: center; color: var(--muted); padding: 1.5rem 0; }
.admin-row { display: flex; flex-wrap: wrap; gap: .6rem; align-items: end; margin-bottom: 1rem; }
.admin-row label { display: grid; gap: .3rem; font-size: .875rem; }
.admin-row input, .admin-row select { box-sizing: border-box; min-height: 2.5rem; padding: .4rem .6rem; font: inherit; color: inherit; background: #fff; border: 1px solid #9098a5; border-radius: .5rem; max-width: 100%; }
.admin-actions { display: flex; flex-wrap: wrap; gap: .35rem; }
button { font: inherit; cursor: pointer; min-height: 2.2rem; padding: .35rem .75rem; border-radius: .5rem; border: 1px solid #9098a5; background: #fff; color: inherit; }
button:hover { background: #eef2f7; }
button.primary { background: var(--brand); border-color: var(--brand); color: #fff; }
button.primary:hover { background: #104c86; }
button.danger { border-color: #c0392b; color: #c0392b; }
button.danger:hover { background: #fdecec; }
.badge { display: inline-block; padding: .18rem .55rem; border-radius: 999px; font-size: .72rem; line-height: 1.2; white-space: nowrap; }
.badge-admin { background: #e3edfa; color: #1459a3; }
.badge-user { background: #eceff4; color: #5b6470; }
.badge-active { background: #e2f5eb; color: #177a48; }
.badge-suspended { background: #fdecec; color: #c0392b; }
.badge-deleted { background: #eef0f3; color: #8a909a; text-decoration: line-through; }
.stat-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); gap: .8rem; margin-bottom: 1rem; }
.stat-card { background: #fff; border: 1px solid var(--line); border-radius: .7rem; padding: 1rem 1.1rem; }
.stat-card .k { color: var(--muted); font-size: .8rem; margin-bottom: .35rem; }
.stat-card .v { font-size: 1.7rem; font-weight: 650; }
.admin-muted { color: var(--muted); font-size: .875rem; }
p[role="status"]:empty { display: none; }
#confirm-bar { margin: .6rem 0; padding: .65rem .85rem; border: 1px solid #f1c40f; background: #fffdf3; border-radius: .6rem; }
#confirm-bar button { margin-left: .5rem; }
#confirm-bar #confirm-yes { background: var(--brand); border-color: var(--brand); color: #fff; }
ul.plain { list-style: none; padding: 0; margin: 0; display: grid; gap: .55rem; }
ul.plain a { color: var(--brand); text-decoration: none; }
@media (max-width: 720px) {
  .admin-shell { padding: 0 .6rem 2rem; }
  .admin-topbar { flex-direction: column; align-items: flex-start; gap: .4rem; }
  .admin-nav { flex-wrap: nowrap; overflow-x: auto; padding-bottom: .3rem; }
  .admin-nav a { white-space: nowrap; }
  .admin-card { padding: .9rem .8rem; }
  .admin-actions button { flex: 1 1 auto; }
}
@media (prefers-color-scheme: dark) {
  :root { --line: #3a4250; --muted: #aab2bf; --bg: #171b22; }
  body.admin-body { color: #e8ecf2; }
  .admin-card, .table-wrap, .stat-card { background: #1e242e; }
  .admin-table th { background: #242b37; }
  .admin-table tbody tr:hover { background: #252d3a; }
  .admin-row input, .admin-row select, button { background: #1e242e; color: inherit; }
  button:hover { background: #2b3442; }
  .admin-nav a:hover { background: #2b3442; }
  .admin-nav a.active { background: #3b82d6; }
  .badge-admin { background: #24364d; color: #a7cbfb; }
  .badge-user { background: #2a313c; color: #aab2bf; }
  .badge-active { background: #1f3a2c; color: #7fd6a8; }
  .badge-suspended { background: #462a2a; color: #f0a5a5; }
}
`;

export function adminShell({ title, username, body, active = '' }) {
  const nav = [
    { href: '/admin', label: '首页' },
    { href: '/admin/users', label: '用户管理' },
    { href: '/admin/users/new', label: '新建账号' },
    { href: '/admin/audit', label: '审计日志' },
    { href: '/admin/metrics', label: '内测看数' },
  ]
    .map((item) => {
      const cls = item.href === active ? ' class="active"' : '';
      return '<a href="' + item.href + '"' + cls + '>' + item.label + '</a>';
    })
    .join('');

  return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>' + escapeHtml(title) + ' · 管理后台</title>\n'
    + '<style>\n' + ADMIN_CSS + '\n</style>\n'
    + '</head>\n<body class="admin-body">\n<div class="admin-shell">\n'
    + '<header class="admin-topbar">\n'
    + '<div class="admin-brand"><b>Tomorrow 管理后台</b><span>' + escapeHtml(title) + '</span></div>\n'
    + (username
      ? '<div class="admin-user"><span>管理员：' + escapeHtml(username) + '</span>'
        + '<a href="/api/tomorrow/authn/logout" data-logout>退出登录</a></div>\n'
      : '')
    + '</header>\n'
    + '<nav class="admin-nav">' + nav + '</nav>\n'
    + '<main>\n' + body + '\n</main>\n'
    + '</div>\n'
    + '<script>\n'
    + '/* 退出登录走 POST（JSON），带同源头 */\n'
    + 'document.addEventListener("click", function (event) {\n'
    + '  const link = event.target.closest && event.target.closest("a[data-logout]");\n'
    + '  if (!link) return;\n'
    + '  event.preventDefault();\n'
    + "  fetch('/api/tomorrow/authn/logout', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: '{}' })\n"
    + '    .then(function () { location.href = "/login?next=/admin"; })\n'
    + '    .catch(function () { location.href = "/login?next=/admin"; });\n'
    + '});\n'
    + '</script>\n'
    + '</body>\n</html>';
}

export function adminPageGuard(request, path) {
  if (!authnEnabled()) return { response: new Response(null, { status: 404, headers: ADMIN_PAGE_HEADERS }) };
  const admin = requireAdmin(request);
  if (!admin.ok) {
    if (admin.status === 401) {
      return {
        response: new Response(null, {
          status: 302,
          headers: { ...ADMIN_PAGE_HEADERS, Location: '/login?next=' + encodeURIComponent(path) },
        }),
      };
    }
    if (admin.code === 'admin.not_found') {
      return {
        response: new Response(
          adminShell({ title: '未找到', username: '', body: '<div class="admin-card"><p role="status">账号不存在。</p></div>' }),
          { status: 404, headers: ADMIN_PAGE_HEADERS },
        ),
      };
    }
    return {
      response: new Response(
        adminShell({ title: '没有权限', username: '', body: '<div class="admin-card"><p role="status">需要管理员权限。</p></div>' }),
        { status: 403, headers: ADMIN_PAGE_HEADERS },
      ),
    };
  }
  return { admin };
}
