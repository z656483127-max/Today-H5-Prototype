import { ADMIN_PAGE_HEADERS, adminPageGuard, adminShell } from '../view.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// G3 ③：内测看数——按账号 × 业务日看 Today 九态 actOutcome 分布（数据来自 GET /api/admin/metrics，
// 仅当 TOMORROW_DELIVERY_OUTCOME_JOURNAL=1 时后端才返回 delivery 字段；开关关闭时页面显示「未启用」）。
const STATES = [
  ['push', '推送'], ['no_delivery', '不投'], ['deferred_dnd', '免打扰延后'], ['suppressed', '压制'],
  ['pending', '挂着'], ['quarantined', '隔离'], ['canceled', '取消'], ['not_run', '没跑'], ['unknown', '未知'],
];

export function GET(request) {
  const guard = adminPageGuard(request, '/admin/metrics');
  if (guard.response) return guard.response;
  const head = STATES.map(([, label]) => '<th>' + label + '</th>').join('');
  const body = '<div class="admin-row">\n'
    + '<label>起<input id="from" type="date"></label>\n'
    + '<label>止<input id="to" type="date"></label>\n'
    + '<label>账号<input id="owner" type="search" placeholder="ownerId（可空=全部）" autocomplete="off"></label>\n'
    + '<button id="load" type="button" class="primary">查看</button>\n'
    + '</div>\n'
    + '<p role="status" id="status"></p>\n'
    + '<div class="table-wrap"><table class="admin-table"><thead><tr>'
    + '<th>账号</th><th>业务日</th><th>总数</th>' + head + '<th>selected</th><th>pendingImportant</th><th>notImportant</th><th>abandoned</th>'
    + '</tr></thead><tbody id="rows"></tbody></table></div>\n'
    + '<p class="admin-muted" id="note"></p>\n'
    + '<script>\n'
    + '(async () => {\n'
    + "  const status = document.getElementById('status');\n"
    + "  const rows = document.getElementById('rows');\n"
    + "  const note = document.getElementById('note');\n"
    + "  const COLS = ['push','no_delivery','deferred_dnd','suppressed','pending','quarantined','canceled','not_run','unknown'];\n"
    + "  const pad = (n) => String(n).padStart(2, '0');\n"
    + '  const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };\n'
    + "  document.getElementById('from').value = day(-6);\n"
    + "  document.getElementById('to').value = day(0);\n"
    + '  const cell = (text) => { const td = document.createElement("td"); td.textContent = text; return td; };\n'
    + '  const load = async () => {\n'
    + "    const from = document.getElementById('from').value;\n"
    + "    const to = document.getElementById('to').value;\n"
    + "    const owner = document.getElementById('owner').value.trim();\n"
    + "    const url = '/api/admin/metrics?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to) + (owner ? '&owner=' + encodeURIComponent(owner) : '');\n"
    + '    const res = await fetch(url, { credentials: "same-origin" });\n'
    + '    if (res.status === 401 || res.status === 403) { location.href = "/login?next=/admin/metrics"; return; }\n'
    + '    const data = await res.json();\n'
    + '    if (!res.ok || !data.ok) { status.textContent = data.message || "读取失败"; return; }\n'
    + '    status.textContent = "";\n'
    + '    note.textContent = data.notes && data.notes.delivery ? data.notes.delivery : "";\n'
    + '    rows.replaceChildren();\n'
    + '    let shown = 0;\n'
    + '    for (const row of data.rows || []) {\n'
    + '      if (!row.delivery) continue;\n'
    + '      shown += 1;\n'
    + '      const tr = document.createElement("tr");\n'
    + '      tr.appendChild(cell(row.username || row.ownerId));\n'
    + '      tr.appendChild(cell(row.day));\n'
    + '      tr.appendChild(cell(String(row.delivery.total || 0)));\n'
    + '      for (const state of COLS) tr.appendChild(cell(String((row.delivery.byState || {})[state] || 0)));\n'
    + '      for (const key of ["selected","pending_important","not_important","abandoned"]) tr.appendChild(cell(String((row.delivery.bySelection || {})[key] || 0)));\n'
    + '      rows.appendChild(tr);\n'
    + '    }\n'
    + '    if (!shown) { const tr = document.createElement("tr"); const td = cell(data.notes && data.notes.delivery ? data.notes.delivery : "暂无投递结果（开关未启用或该区间没有写路径记录）"); td.colSpan = 3 + COLS.length + 4; td.className = "empty-row"; tr.appendChild(td); rows.appendChild(tr); }\n'
    + '  };\n'
    + "  document.getElementById('load').addEventListener('click', load);\n"
    + '  await load();\n'
    + '})();\n'
    + '</script>';
  return new Response(adminShell({ title: '内测看数 · 投递结果分布', username: guard.admin.username, body, active: '/admin/metrics' }),
    { headers: ADMIN_PAGE_HEADERS });
}
