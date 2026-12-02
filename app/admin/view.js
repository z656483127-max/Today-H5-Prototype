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

export function adminShell({ title, username, body }) {
  return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
    + '<title>' + escapeHtml(title) + ' · 管理后台</title>\n'
    + '<link rel="stylesheet" href="/authn.css">\n'
    + '<style>\n'
    + '.admin-card { width: min(100%, 56rem); }\n'
    + '.admin-card h1 { margin: 0 0 0.25rem; font-size: 1.25rem; }\n'
    + '.admin-nav { display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; margin: 0.75rem 0 1rem; }\n'
    + '.admin-nav a { color: #1459a3; }\n'
    + '.admin-table { width: 100%; border-collapse: collapse; font-size: 0.875rem; }\n'
    + '.admin-table th, .admin-table td { padding: 0.5rem 0.4rem; border-bottom: 1px solid #dadee5; text-align: left; vertical-align: top; overflow-wrap: anywhere; }\n'
    + '.admin-table th { white-space: nowrap; }\n'
    + '.admin-row { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: end; margin-bottom: 1rem; }\n'
    + '.admin-row label { display: grid; gap: 0.25rem; font-size: 0.875rem; }\n'
    + '.admin-row input, .admin-row select { box-sizing: border-box; min-height: 2.5rem; padding: 0.4rem 0.6rem; font: inherit; color: inherit; background: transparent; border: 1px solid #9098a5; border-radius: 0.5rem; }\n'
    + '.admin-actions button { margin: 0 0.4rem 0.25rem 0; min-height: 2.25rem; padding: 0.3rem 0.6rem; }\n'
    + '.admin-muted { color: #5b6470; font-size: 0.875rem; }\n'
    + '.admin-card p[role="status"]:empty { display: none; }\n'
    + '@media (prefers-color-scheme: dark) {\n'
    + '  .admin-nav a { color: #a7cbfb; }\n'
    + '  .admin-table th, .admin-table td { border-bottom-color: #414855; }\n'
    + '  .admin-muted { color: #aab2bf; }\n'
    + '}\n'
    + '</style>\n</head>\n<body class="authn-login-page">\n<main class="authn-card admin-card">\n'
    + '<h1>' + escapeHtml(title) + '</h1>\n'
    + (username ? '<p class="admin-muted">当前管理员：' + escapeHtml(username) + '</p>\n' : '')
    + '<nav class="admin-nav"><a href="/admin">首页</a><a href="/admin/users">用户管理</a>'
    + '<a href="/admin/users/new">新建账号</a><a href="/admin/audit">审计日志</a></nav>\n'
    + body + '\n</main>\n</body>\n</html>';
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
          adminShell({ title: '未找到', username: '', body: '<p role="status">账号不存在。</p>' }),
          { status: 404, headers: ADMIN_PAGE_HEADERS },
        ),
      };
    }
    return {
      response: new Response(
        adminShell({ title: '没有权限', username: '', body: '<p role="status">需要管理员权限。</p>' }),
        { status: 403, headers: ADMIN_PAGE_HEADERS },
      ),
    };
  }
  return { admin };
}
