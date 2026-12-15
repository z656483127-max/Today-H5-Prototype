import { ADMIN_PAGE_HEADERS, adminPageGuard, adminShell } from '../view.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const guard = adminPageGuard(request, '/admin/audit');
  if (guard.response) return guard.response;
  const body = '<div class="admin-row">\n'
    + '<label>操作<select id="action">'
    + '<option value="all">全部</option><option value="login">登录</option><option value="logout">退出登录</option>'
    + '<option value="create">新建账号</option><option value="reset">重置密码</option>'
    + '<option value="suspend">停用</option><option value="unsuspend">恢复使用</option>'
    + '<option value="delete">删除账号</option>'
    + '<option value="admin.config.update">修改配置</option>'
    + '</select></label>\n'
    + '<button id="filter-btn" type="button">筛选</button>\n'
    + '</div>\n'
    + '<p role="status" id="status"></p>\n'
    + '<div class="table-wrap"><table class="admin-table"><thead><tr>'
    + '<th>时间</th><th>操作人</th><th>操作</th><th>对象</th><th>详情</th><th>IP</th>'
    + '</tr></thead><tbody id="rows"></tbody></table></div>\n'
    + '<p class="admin-muted" id="total"></p>\n'
    + '<script>\n'
    + '(async () => {\n'
    + "  const status = document.getElementById('status');\n"
    + "  const rows = document.getElementById('rows');\n"
    + "  const total = document.getElementById('total');\n"
    + '  const load = async () => {\n'
    + "    const action = document.getElementById('action').value;\n"
    + "    const res = await fetch('/api/admin/audit?action=' + encodeURIComponent(action) + '&pageSize=100', { credentials: 'same-origin' });\n"
    + "    if (res.status === 401 || res.status === 403) { location.href = '/login?next=/admin/audit'; return; }\n"
    + '    if (!res.ok) {\n'
    + '      let message = "请求失败，请稍后重试";\n'
    + '      try { const data = await res.json(); if (data.message) message = data.message; } catch (err) {}\n'
    + '      status.textContent = message;\n'
    + '      return;\n'
    + '    }\n'
    + '    const data = await res.json();\n'
    + '    status.textContent = "";\n'
    + "    total.textContent = '共 ' + data.total + ' 条记录';\n"
    + '    rows.replaceChildren();\n'
    + '    for (const entry of data.entries) {\n'
    + '      const tr = document.createElement("tr");\n'
    + '      const cells = [new Date(entry.at).toLocaleString(), entry.actorOwnerId || "—", entry.action, entry.targetOwnerId || "—", entry.detail || "—", entry.ip || "—"];\n'
    + '      for (const value of cells) { const td = document.createElement("td"); td.textContent = value; tr.appendChild(td); }\n'
    + '      rows.appendChild(tr);\n'
    + '    }\n'
    + '  };\n'
    + "  document.getElementById('filter-btn').addEventListener('click', load);\n"
    + '  await load();\n'
    + '})();\n'
    + '</script>';
  return new Response(adminShell({ title: '审计日志', username: guard.admin.username, body, active: '/admin/audit' }), { headers: ADMIN_PAGE_HEADERS });
}
