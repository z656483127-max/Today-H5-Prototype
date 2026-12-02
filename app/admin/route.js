import { ADMIN_PAGE_HEADERS, adminPageGuard, adminShell, escapeHtml } from './view.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const guard = adminPageGuard(request, '/admin');
  if (guard.response) return guard.response;
  const body = '<p class="admin-muted">欢迎回来，' + escapeHtml(guard.admin.username)
    + '。这里可以管理账号与查看审计日志。</p>\n'
    + '<ul>\n'
    + '<li><a href="/admin/users">用户管理</a> — 查看、停用与重置账号（共 <span id="user-count">…</span> 个账号）</li>\n'
    + '<li><a href="/admin/users/new">新建账号</a></li>\n'
    + '<li><a href="/admin/audit">审计日志</a>（共 <span id="audit-count">…</span> 条）</li>\n'
    + '</ul>\n'
    + '<script>\n'
    + '(async () => {\n'
    + "  const load = async (url, id) => {\n"
    + '    try {\n'
    + "      const res = await fetch(url, { credentials: 'same-origin' });\n"
    + "      if (res.status === 401 || res.status === 403) { location.href = '/login?next=/admin'; return; }\n"
    + '      const data = await res.json();\n'
    + '      if (data.ok) document.getElementById(id).textContent = data.total;\n'
    + '    } catch (err) { /* 数量加载失败时保留占位符 */ }\n'
    + '  };\n'
    + "  await load('/api/admin/users?pageSize=1', 'user-count');\n"
    + "  await load('/api/admin/audit?pageSize=1', 'audit-count');\n"
    + '})();\n'
    + '</script>';
  return new Response(adminShell({ title: '管理后台', username: guard.admin.username, body }), { headers: ADMIN_PAGE_HEADERS });
}
