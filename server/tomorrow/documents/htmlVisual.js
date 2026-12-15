// 可视化 H5 生成器：把模型给出的标题 + Markdown 转成「像正式产品一样」的可视化页面
// 用户视角：在对话里说「帮我做个可视化页面 / 做个图表报告」，模型调 generate_visual_page →
// 这里生成零依赖 HTML（内联样式，深浅色自适应、入场动画）→ 写 public/downloads/ → 返回链接。
// 设计约束：
//   1. 不依赖任何 CDN/字体/图表库（内网也能打开）
//   2. 数据必须来自模型给的 markdown（不编内容）
//   3. 手机优先（窄屏单列，≥720px 多列）

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// 抽取 "**数字**" 或 "数字 " 型 KPI：行内形如 `- 45 项 | 记忆链验收` 或 `- **45** 项 记忆链验收`
function parseKpis(lines) {
  const out = [];
  for (const raw of lines) {
    const s = raw.trim();
    const m = s.match(/^[-*]\s*(?:\*\*)?([\d.,]+(?:\s*[%％]|\s*[^\s\d*|]{1,4})?)(?:\*\*)?\s*[|｜:：]\s*(.+)$/);
    if (!m) continue;
    const num = m[1].trim();
    const label = m[2].trim();
    if (!/^\d/.test(num) || label.length > 40) continue;
    out.push({ num, label });
    if (out.length >= 8) break;
  }
  return out;
}

// 抽表格：连续的 | a | b | 行
function parseTables(lines) {
  const tables = [];
  let i = 0;
  while (i < lines.length) {
    const s = lines[i].trim();
    if (/^\|.*\|$/.test(s) && !/^\|[\s:|-]+\|$/.test(s)) {
      const rows = [];
      let j = i;
      while (j < lines.length && /^\|.*\|$/.test(lines[j].trim())) {
        const t = lines[j].trim();
        if (!/^\|[\s:|-]+\|$/.test(t)) {
          rows.push(t.slice(1, -1).split('|').map((c) => c.trim()));
        }
        j++;
      }
      if (rows.length) tables.push(rows);
      i = j;
      continue;
    }
    i++;
  }
  return tables;
}

// 列表 → 卡片条目
function parseList(lines) {
  const items = [];
  for (const raw of lines) {
    const s = raw.trim();
    const m = s.match(/^(?:[-*+]|\d+[.)])\s+(.+)$/);
    if (m) items.push(m[1].trim());
  }
  return items;
}

function inline(t) {
  // 只处理 **加粗** 与 `代码`，避免 XSS：先 escape 再替换
  let s = esc(t);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  return s;
}

// Markdown → 区块（h1/h2/h3 / 段落 / 列表 / 表格 / 引用 / hr）
function parseBlocks(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let buf = [];
  const flushPara = () => {
    const text = buf.join('\n').trim();
    buf = [];
    if (text) blocks.push({ type: 'p', text });
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    if (!t) { flushPara(); i++; continue; }
    const h = t.match(/^(#{1,3})\s+(.+)$/);
    if (h) { flushPara(); blocks.push({ type: 'h', level: h[1].length, text: h[2].trim() }); i++; continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { flushPara(); blocks.push({ type: 'hr' }); i++; continue; }
    if (/^>\s?/.test(t)) { flushPara(); blocks.push({ type: 'quote', text: t.replace(/^>\s?/, '') }); i++; continue; }
    // 表格整块
    if (/^\|.*\|$/.test(t)) {
      flushPara();
      const rows = [];
      let j = i;
      while (j < lines.length && /^\|.*\|$/.test(lines[j].trim())) {
        const tt = lines[j].trim();
        if (!/^\|[\s:|-]+\|$/.test(tt)) rows.push(tt.slice(1, -1).split('|').map((c) => c.trim()));
        j++;
      }
      if (rows.length) blocks.push({ type: 'table', rows });
      i = j;
      continue;
    }
    // 列表整块
    if (/^(?:[-*+]|\d+[.)])\s+/.test(t)) {
      flushPara();
      const items = [];
      let j = i;
      while (j < lines.length && /^(?:[-*+]|\d+[.)])\s+/.test(lines[j].trim())) {
        items.push(lines[j].trim().replace(/^(?:[-*+]|\d+[.)])\s+/, ''));
        j++;
      }
      blocks.push({ type: 'list', items });
      i = j;
      continue;
    }
    buf.push(line);
    i++;
  }
  flushPara();
  return blocks;
}

function tableHtml(rows) {
  if (!rows.length) return '';
  const head = rows[0];
  const body = rows.slice(1);
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function listHtml(items, ordered) {
  if (!items.length) return '';
  // 每项形如 "名字：说明" 时做成双行卡片式
  const rich = items.every((it) => /[：:]/.test(it));
  if (rich) {
    return `<div class="items">${items.map((it) => {
      const idx = it.search(/[：:]/);
      const k = it.slice(0, idx).trim();
      const v = it.slice(idx + 1).trim();
      return `<div class="item"><div class="item-k">${inline(k)}</div><div class="item-v">${inline(v)}</div></div>`;
    }).join('')}</div>`;
  }
  const tag = ordered ? 'ol' : 'ul';
  return `<${tag} class="list">${items.map((it) => `<li>${inline(it)}</li>`).join('')}</${tag}>`;
}

/**
 * 生成可视化页面 HTML。
 * @param {{title?:string, markdown:string, subtitle?:string, theme?:'auto'|'light'|'dark', sourceNote?:string}} input
 * @returns {string} 完整 HTML 文档
 */
export function renderVisualHtml({ title = '可视化页面', markdown = '', subtitle = '', theme = 'auto', sourceNote = '' } = {}) {
  const blocks = parseBlocks(markdown);
  const allListLines = [];
  for (const b of blocks) if (b.type === 'list') allListLines.push(...b.items.map((x) => '- ' + x));
  const kpis = parseKpis(allListLines);
  const kpiSet = new Set(kpis.map((k) => k.label));

  // 渲染主体（跳过被抽成 KPI 的列表项）
  const bodyParts = [];
  const toc = [];
  for (const b of blocks) {
    if (b.type === 'h') {
      const id = 'sec-' + toc.length;
      if (b.level <= 2) toc.push({ id, text: b.text });
      bodyParts.push(`<h${b.level === 1 ? 2 : b.level}${b.level <= 2 ? ` id="${id}"` : ''}>${inline(b.text)}</h${b.level === 1 ? 2 : b.level}>`);
    } else if (b.type === 'p') {
      bodyParts.push(`<p>${inline(b.text)}</p>`);
    } else if (b.type === 'quote') {
      bodyParts.push(`<blockquote>${inline(b.text)}</blockquote>`);
    } else if (b.type === 'hr') {
      bodyParts.push('<hr>');
    } else if (b.type === 'table') {
      bodyParts.push(tableHtml(b.rows));
    } else if (b.type === 'list') {
      const rest = b.items.filter((it) => {
        const m = it.match(/^([\d.,]+(?:\s*[%％]|\s*[^\s\d*|]{1,4})?)\s*[|｜:：]\s*(.+)$/);
        if (!m) return true;
        return !kpiSet.has(m[2].trim());
      });
      if (rest.length) bodyParts.push(listHtml(rest, /^\d/.test(b.items[0] || '')));
    }
  }

  const kpiHtml = kpis.length
    ? `<div class="kpis">${kpis.map((k, idx) => `<div class="kpi k${idx % 4}"><div class="n">${esc(k.num)}</div><div class="l">${inline(k.label)}</div></div>`).join('')}</div>`
    : '';

  const themeAttr = theme === 'light' || theme === 'dark' ? ` data-theme="${theme}"` : '';

  return `<!doctype html>
<html lang="zh-CN"${themeAttr}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>${esc(title)}</title>
<style>
  :root{
    --ink-1:#16181d; --ink-2:#4a4f5a; --ink-3:#8a909c; --line:rgba(20,24,32,.08);
    --card:#fff; --bg:#f2f3f7; --brand:#0a7cff; --brand-ink:#0658c0;
    --ok:#1aa06d; --warn:#d98a00; --bad:#d64545;
    --radius:20px; --shadow:0 2px 6px rgba(16,20,28,.05),0 18px 40px -18px rgba(16,20,28,.18);
  }
  @media (prefers-color-scheme: dark){
    :root{ --ink-1:#eef1f6; --ink-2:#b6bcc8; --ink-3:#7d8595; --line:rgba(255,255,255,.09);
      --card:#1b1e24; --bg:#0f1116; --shadow:0 2px 6px rgba(0,0,0,.3),0 20px 44px -20px rgba(0,0,0,.6); }
  }
  html[data-theme="dark"]{ --ink-1:#eef1f6; --ink-2:#b6bcc8; --ink-3:#7d8595; --line:rgba(255,255,255,.09);
    --card:#1b1e24; --bg:#0f1116; --shadow:0 2px 6px rgba(0,0,0,.3),0 20px 44px -20px rgba(0,0,0,.6); }
  html[data-theme="light"]{ --ink-1:#16181d; --ink-2:#4a4f5a; --ink-3:#8a909c; --line:rgba(20,24,32,.08);
    --card:#fff; --bg:#f2f3f7; --shadow:0 2px 6px rgba(16,20,28,.05),0 18px 40px -18px rgba(16,20,28,.18); }
  *{box-sizing:border-box}
  html,body{margin:0;touch-action:manipulation;-webkit-text-size-adjust:100%;text-size-adjust:100%}
  body{
    background:var(--bg); color:var(--ink-1); min-height:100vh;
    font:15px/1.65 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
    padding:26px 16px 60px;
    background-image:radial-gradient(900px 480px at 10% -6%, rgba(10,124,255,.12), transparent 68%),
                     radial-gradient(700px 420px at 96% 2%, rgba(255,154,61,.13), transparent 66%);
  }
  .wrap{max-width:860px;margin:0 auto}
  header.top{display:flex;align-items:flex-start;gap:12px;margin-bottom:20px}
  .orb{width:42px;height:42px;border-radius:50%;flex:none;
    background:radial-gradient(circle at 34% 30%, #fff3d2 0%, #ffd27a 34%, #ff9a3d 68%, #e7761c 100%);
    box-shadow:0 8px 22px -8px rgba(255,140,40,.62), inset 0 -6px 12px rgba(180,90,10,.22);}
  h1{font-size:24px;letter-spacing:-.02em;margin:0;font-weight:750;line-height:1.25}
  .sub{color:var(--ink-3);font-size:12.5px;margin-top:4px}
  .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:12px;margin:0 0 16px}
  .kpi{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:15px 15px 13px;box-shadow:var(--shadow)}
  .kpi .n{font-size:26px;font-weight:780;letter-spacing:-.03em;line-height:1.1;color:var(--brand)}
  .kpi.k1 .n{color:var(--ok)} .kpi.k2 .n{color:var(--warn)} .kpi.k3 .n{color:var(--bad)}
  .kpi .l{font-size:12px;color:var(--ink-3);margin-top:6px;line-height:1.45}
  .card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);padding:20px;margin-bottom:14px}
  h2{font-size:16px;margin:0 0 10px;font-weight:720;letter-spacing:-.01em}
  h3{font-size:14.5px;margin:18px 0 8px;font-weight:680}
  h2:first-child,h3:first-child{margin-top:0}
  p{margin:8px 0;color:var(--ink-2)}
  b{color:var(--ink-1);font-weight:700}
  code{background:var(--line);padding:1px 6px;border-radius:6px;font-size:.92em}
  a{color:var(--brand);text-decoration:none}
  blockquote{margin:10px 0;padding:10px 14px;border-left:3px solid var(--brand);background:rgba(10,124,255,.06);border-radius:0 12px 12px 0;color:var(--ink-2)}
  hr{border:none;border-top:1px solid var(--line);margin:18px 0}
  .list{margin:8px 0;padding-left:22px;color:var(--ink-2)}
  .list li{margin:5px 0}
  .items{display:grid;gap:8px;margin:10px 0}
  .item{background:rgba(10,124,255,.05);border:1px solid var(--line);border-radius:12px;padding:10px 13px;display:flex;gap:10px;flex-wrap:wrap}
  .item-k{font-weight:680;color:var(--ink-1);min-width:76px}
  .item-v{color:var(--ink-2);flex:1;min-width:120px}
  .tbl-wrap{overflow-x:auto;margin:12px 0;border:1px solid var(--line);border-radius:14px}
  .tbl{border-collapse:collapse;width:100%;font-size:13.5px;min-width:420px}
  .tbl th{background:rgba(10,124,255,.06);color:var(--ink-1);font-weight:680;text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);white-space:nowrap}
  .tbl td{padding:9px 12px;border-bottom:1px solid var(--line);color:var(--ink-2);vertical-align:top}
  .tbl tbody tr:last-child td{border-bottom:none}
  .tbl tbody tr:nth-child(even) td{background:rgba(120,130,150,.035)}
  footer{margin-top:22px;text-align:center;color:var(--ink-3);font-size:11.5px}
  @media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
  @media (max-width:420px){ h1{font-size:21px} .card{padding:16px} }
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <span class="orb" aria-hidden="true"></span>
    <div>
      <h1>${esc(title)}</h1>
      <div class="sub">${esc(subtitle || 'Tomorrow 按你的话生成 · ' + new Date().toLocaleString('zh-CN', { hour12: false }))}</div>
    </div>
  </header>
  ${kpiHtml}
  <div class="card">
    ${bodyParts.join('\n')}
  </div>
 <footer>由 Tomorrow 生成 · ${esc(String(sourceNote || '数据来自你给的对话内容'))}</footer>
</div>
<script>
  // 入场：给卡片一个轻微浮入（无依赖、尊重 reduced-motion）
  (function(){
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var c = document.querySelector('.card'); if(!c) return;
    c.style.opacity = '0'; c.style.transform = 'translateY(6px)';
    requestAnimationFrame(function(){ c.style.transition = 'opacity .45s ease, transform .45s ease'; c.style.opacity='1'; c.style.transform='none'; });
  })();
</script>
</body>
</html>`;
}

/** 生成安全文件名（ASCII，避免 URL 编码问题） */
export function visualFileName(seed) {
  const s = String(seed || '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const stamp = new Date().toISOString().replace(/[-:T.]/g, '').slice(0, 14);
  const rnd = Math.random().toString(36).slice(2, 6);
  return `visual-${s ? s + '-' : ''}${stamp}-${rnd}.html`;
}

export default { renderVisualHtml, visualFileName };
