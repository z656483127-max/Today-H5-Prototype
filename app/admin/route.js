import { ADMIN_PAGE_HEADERS, adminPageGuard, adminShell, escapeHtml } from './view.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const guard = adminPageGuard(request, '/admin');
  if (guard.response) return guard.response;
  const body = '<div class="stat-grid">\n'
    + '<div class="stat-card"><div class="k">账号总数</div><div class="v" id="stat-users">…</div></div>\n'
    + '<div class="stat-card"><div class="k">审计日志</div><div class="v" id="stat-audit">…</div></div>\n'
    + '<div class="stat-card"><div class="k">管理员</div><div class="v" id="stat-admins">…</div></div>\n'
    + '<div class="stat-card"><div class="k">已停用</div><div class="v" id="stat-suspended">…</div></div>\n'
    + '</div>\n'
    + '<div class="admin-card"><h2>快捷操作</h2><ul class="plain">\n'
    + '<li><a href="/admin/users">用户管理</a> — 查看、停用、重置与删除账号</li>\n'
    + '<li><a href="/admin/users/new">新建账号</a> — 为内测用户开号</li>\n'
    + '<li><a href="/admin/audit">审计日志</a> — 登录与管理的操作记录</li>\n'
    + '<li><a href="/admin/ops">运行态</a> — 服务健康、回路/告警、存储对账与最近运行</li>\n'
    + '<li><a href="/admin/config">配置中心</a> — 6 个可热改参数与全部配置只读清单</li>\n'
    + '<li><a href="/admin/camera-check">摄像头采集验证</a></li>\n'
    + '</ul></div>\n'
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
    + "  await load('/api/admin/users?pageSize=1', 'stat-users');\n"
    + "  await load('/api/admin/audit?pageSize=1', 'stat-audit');\n"
    + "  const countBy = async (kind) => {\n"
    + '    try {\n'
    + "      const res = await fetch('/api/admin/users?pageSize=200', { credentials: 'same-origin' });\n"
    + '      const data = await res.json();\n'
    + '      if (!data.ok) return;\n'
    + '      const users = data.users || [];\n'
    + "      if (kind === 'admin') document.getElementById('stat-admins').textContent = users.filter((u) => u.role === 'admin').length;\n"
    + "      if (kind === 'suspended') document.getElementById('stat-suspended').textContent = users.filter((u) => u.status === 'suspended').length;\n"
    + '    } catch (err) {}\n'
    + '  };\n'
    + "  await countBy('admin');\n"
    + "  await countBy('suspended');\n"
    + '})();\n'
    + '</script>';
  return new Response(adminShell({ title: '管理后台', username: guard.admin.username, body, active: '/admin' }), { headers: ADMIN_PAGE_HEADERS });
}
