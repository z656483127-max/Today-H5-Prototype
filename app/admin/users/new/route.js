import { ADMIN_PAGE_HEADERS, adminPageGuard, adminShell } from '../../view.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const guard = adminPageGuard(request, '/admin/users/new');
  if (guard.response) return guard.response;
  const body = '<form id="create-form">\n'
    + '<label>用户名<input id="username" name="username" autocomplete="off" required></label>\n'
    + '<label>密码<input id="password" name="password" type="password" autocomplete="new-password" required> '
    + '<button id="generate" type="button">生成随机密码</button></label>\n'
    + '<label>名称（可选）<input id="display-name" name="displayName" autocomplete="off"></label>\n'
    + '<label>角色<select id="role" name="role"><option value="user">普通用户</option><option value="admin">管理员</option></select></label>\n'
    + '<button type="submit">创建账号</button>\n'
    + '</form>\n'
    + '<p role="status" id="status"></p>\n'
    + '<p id="result"></p>\n'
    + '<script>\n'
    + '(async () => {\n'
    + "  const status = document.getElementById('status');\n"
    + "  const result = document.getElementById('result');\n"
    + "  const password = document.getElementById('password');\n"
    + "  document.getElementById('generate').addEventListener('click', () => {\n"
    + '    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";\n'
    + '    const bytes = new Uint8Array(16);\n'
    + '    crypto.getRandomValues(bytes);\n'
    + '    let value = "";\n'
    + '    for (const byte of bytes) value += chars[byte % chars.length];\n'
    + '    password.value = value;\n'
    + '    password.type = "text";\n'
    + '  });\n'
    + "  document.getElementById('create-form').addEventListener('submit', async (event) => {\n"
    + '    event.preventDefault();\n'
    + '    status.textContent = "";\n'
    + '    result.replaceChildren();\n'
    + '    const body = {\n'
    + "      username: document.getElementById('username').value,\n"
    + '      password: password.value,\n'
    + "      displayName: document.getElementById('display-name').value,\n"
    + "      role: document.getElementById('role').value,\n"
    + '    };\n'
    + "    const res = await fetch('/api/admin/users', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: JSON.stringify(body) });\n"
    + "    if (res.status === 401 || res.status === 403) { location.href = '/login?next=/admin/users/new'; return; }\n"
    + '    const data = await res.json().catch(() => null);\n'
    + '    if (!res.ok || !data || !data.ok) { status.textContent = (data && data.message) || "创建失败，请稍后重试"; return; }\n'
    + '    status.textContent = "账号 " + data.username + " 已创建。";\n'
    + '    const link = document.createElement("a");\n'
    + '    link.href = "/admin/users";\n'
    + '    link.textContent = "返回用户列表";\n'
    + '    result.appendChild(link);\n'
    + '  });\n'
    + '})();\n'
    + '</script>';
  return new Response(adminShell({ title: '新建账号', username: guard.admin.username, body, active: '/admin/users/new' }), { headers: ADMIN_PAGE_HEADERS });
}
