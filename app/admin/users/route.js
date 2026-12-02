import { ADMIN_PAGE_HEADERS, adminPageGuard, adminShell } from '../view.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const guard = adminPageGuard(request, '/admin/users');
  if (guard.response) return guard.response;
  const body = '<div class="admin-row">\n'
    + '<label>搜索<input id="search" type="search" placeholder="用户名或名称" autocomplete="off"></label>\n'
    + '<button id="search-btn" type="button">搜索</button>\n'
    + '</div>\n'
    + '<p role="status" id="status"></p>\n'
    + '<div id="confirm-bar" style="display:none;margin:.5rem 0;padding:.5rem .75rem;border:1px solid #c9d3e0;border-radius:8px;background:#f6f8fb;align-items:center;gap:.5rem;flex-wrap:wrap">'
    + '<span id="confirm-msg" style="flex:1 1 12rem"></span>'
    + '<button id="confirm-yes" type="button">确认</button>'
    + '<button id="confirm-no" type="button">取消</button>'
    + '</div>\n'
    + '<div class="table-wrap"><table class="admin-table"><thead><tr>'
    + '<th>用户名</th><th>名称</th><th>角色</th><th>状态</th><th>创建时间</th><th>最近登录</th><th>操作</th>'
    + '</tr></thead><tbody id="rows"></tbody></table></div>\n'
    + '<p class="admin-muted" id="total"></p>\n'
    + '<script>\n'
    + '(async () => {\n'
    + "  const status = document.getElementById('status');\n"
    + "  const rows = document.getElementById('rows');\n"
    + "  const total = document.getElementById('total');\n"
    + '  const fmtTime = (value) => value ? new Date(value).toLocaleString() : "—";\n'
    + '  /* 页面内确认（不依赖浏览器 confirm，避免被浏览器拦截） */\n'
    + '  const ask = (message) => new Promise((resolve) => {\n'
    + "    const bar = document.getElementById('confirm-bar');\n"
    + "    const msg = document.getElementById('confirm-msg');\n"
    + "    const yes = document.getElementById('confirm-yes');\n"
    + "    const no = document.getElementById('confirm-no');\n"
    + '    msg.textContent = message; bar.style.display = "flex";\n'
    + '    const done = (ok) => { bar.style.display = "none"; yes.onclick = null; no.onclick = null; resolve(ok); };\n'
    + '    yes.onclick = () => done(true); no.onclick = () => done(false);\n'
    + '  });\n'
    + '  const showError = async (res) => {\n'
    + '    let message = "请求失败，请稍后重试";\n'
    + '    try { const data = await res.json(); if (data.message) message = data.message; } catch (err) {}\n'
    + '    status.textContent = message;\n'
    + '  };\n'
    + '  const load = async () => {\n'
    + "    const search = document.getElementById('search').value.trim();\n"
    + "    const res = await fetch('/api/admin/users?search=' + encodeURIComponent(search) + '&pageSize=100', { credentials: 'same-origin' });\n"
    + "    if (res.status === 401 || res.status === 403) { location.href = '/login?next=/admin/users'; return; }\n"
    + '    if (!res.ok) { await showError(res); return; }\n'
    + '    const data = await res.json();\n'
    + '    status.textContent = "";\n'
    + "    total.textContent = '共 ' + data.total + ' 个账号';\n"
    + '    rows.replaceChildren();\n'
    + '    if (!data.users.length) { const tr = document.createElement("tr"); const td = document.createElement("td"); td.colSpan = 7; td.className = "empty-row"; td.textContent = "暂无账号"; tr.appendChild(td); rows.appendChild(tr); }\n'
    + '    for (const user of data.users) {\n'
    + '      const tr = document.createElement("tr");\n'
    + '      const roleBadge = document.createElement("span");\n'
    + '      roleBadge.className = "badge " + (user.role === "admin" ? "badge-admin" : "badge-user");\n'
    + '      roleBadge.textContent = user.role === "admin" ? "管理员" : "用户";\n'
    + '      const statusMeta = { active: ["badge-active", "正常"], suspended: ["badge-suspended", "已停用"], deleted: ["badge-deleted", "已删除"] };\n'
    + '      const st = statusMeta[user.status] || ["badge-user", user.status];\n'
    + '      const statusBadge = document.createElement("span");\n'
    + '      statusBadge.className = "badge " + st[0];\n'
    + '      statusBadge.textContent = st[1];\n'
    + '      const cells = [user.username, user.displayName || "—", roleBadge, statusBadge, fmtTime(user.createdAt), fmtTime(user.lastLoginAt)];\n'
    + '      for (const value of cells) { const td = document.createElement("td"); if (value instanceof Element) { td.appendChild(value); } else { td.textContent = value; } tr.appendChild(td); }\n'
    + '      const actions = document.createElement("td");\n'
    + '      actions.className = "admin-actions";\n'
    + '      const resetBtn = document.createElement("button");\n'
    + '      resetBtn.type = "button";\n'
    + '      resetBtn.textContent = "重置密码";\n'
    + '      resetBtn.addEventListener("click", async () => {\n'
    + '        if (!(await ask("为 " + user.username + " 生成随机新密码？生成后原会话失效。"))) return;\n'
    + '        const next = "Tp-" + Array.from(crypto.getRandomValues(new Uint8Array(8))).map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 10);\n'
    + "        const res2 = await fetch('/api/admin/users/' + encodeURIComponent(user.ownerId) + '/password', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ newPassword: next }) });\n"
    + '        if (!res2.ok) { await showError(res2); return; }\n'
    + '        status.textContent = "已重置 " + user.username + " 的密码，原会话已失效。";\n'
    + '        await load();\n'
    + '      });\n'
    + '      const toggleBtn = document.createElement("button");\n'
    + '      toggleBtn.type = "button";\n'
    + '      toggleBtn.textContent = user.status === "suspended" ? "恢复使用" : "停用";\n'
    + '      toggleBtn.addEventListener("click", async () => {\n'
    + '        const nextStatus = user.status === "suspended" ? "active" : "suspended";\n'
    + '        const verb = nextStatus === "suspended" ? "停用" : "恢复";\n'
    + '        if (!(await ask("确定要" + verb + "账号 " + user.username + " 吗？"))) return;\n'
    + "        const res2 = await fetch('/api/admin/users/' + encodeURIComponent(user.ownerId) + '/status', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: nextStatus }) });\n"
    + '        if (!res2.ok) { await showError(res2); return; }\n'
    + '        status.textContent = "已" + verb + "账号 " + user.username + "。";\n'
    + '        await load();\n'
    + '      });\n'
    + '      const deleteBtn = document.createElement("button");\n'
    + '      deleteBtn.type = "button";\n'
    + '      deleteBtn.className = "danger";\n'
    + '      deleteBtn.textContent = "删除";\n'
    + '      deleteBtn.addEventListener("click", async () => {\n'
    + '        if (!(await ask("确定要删除账号 " + user.username + " 吗？删除后该账号无法登录（数据保留可恢复）。"))) return;\n'
    + "        const res2 = await fetch('/api/admin/users/' + encodeURIComponent(user.ownerId), { method: 'DELETE', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } });\n"
    + '        if (!res2.ok) { await showError(res2); return; }\n'
    + '        status.textContent = "已删除账号 " + user.username + "。";\n'
    + '        await load();\n'
    + '      });\n'
    + '      actions.append(resetBtn, toggleBtn, deleteBtn);\n'
    + '      tr.appendChild(actions);\n'
    + '      rows.appendChild(tr);\n'
    + '    }\n'
    + '  };\n'
    + "  document.getElementById('search-btn').addEventListener('click', load);\n"
    + "  document.getElementById('search').addEventListener('keydown', (event) => { if (event.key === 'Enter') load(); });\n"
    + '  await load();\n'
    + '})();\n'
    + '</script>';
  return new Response(adminShell({ title: '用户管理', username: guard.admin.username, body, active: '/admin/users' }), { headers: ADMIN_PAGE_HEADERS });
}
