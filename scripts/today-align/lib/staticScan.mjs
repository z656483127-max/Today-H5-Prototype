// Today-Align v1 · static surface scanner (public/**), allowlist-aware.
// 只读扫描 public 下 .js/.html 中的静态建议面：PROMPTS 数组、chips / today-quick / data-tmn-prompt、
// 起步项 v4Quick、TIPS、聊天输入框 placeholder。允许明示 allowlist（演示/示例/路由回归旧句）并输出原因；
// 被 allowlist 但仍在 UI 实际渲染的旧 PROMPTS 不豁免（requiresNotLive 生效，防蒙混）。
import fs from 'node:fs';
import path from 'node:path';
import { clip, P0, P1, loadAllowlist } from './common.mjs';

const EXCLUDED_DIRS = new Set(['assets', 'downloads', 'tck', 'qa', 'vendor', 'node_modules']);

function walkPublic(dir, out = [], base = dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (EXCLUDED_DIRS.has(e.name)) continue;
      walkPublic(p, out, base);
    } else if (e.isFile() && /\.(?:js|html?|mjs)$/i.test(e.name) && !/\.min\.js$/i.test(e.name)) {
      out.push({ rel: path.relative(base, p).replace(/\\/g, '/'), abs: p });
    }
  }
  return out;
}

export function gatherStaticFiles({ root, publicFiles = null } = {}) {
  if (publicFiles && typeof publicFiles === 'object' && Object.keys(publicFiles).length) {
    return { files: Object.entries(publicFiles).map(([rel, content]) => ({ rel: rel.replace(/\\/g, '/').replace(/^\/+/, ''), abs: null, content: String(content) })), mode: 'overlay', excluded: [] };
  }
  const pub = path.join(root, 'public');
  const list = fs.existsSync(pub) ? walkPublic(pub) : [];
  const files = list.map((f) => ({ rel: 'public/' + f.rel, abs: f.abs, content: fs.readFileSync(f.abs, 'utf8') }));
  return { files, mode: 'disk', excluded: [...EXCLUDED_DIRS] };
}

function lineOf(content, index) {
  let n = 1;
  for (let i = 0; i < index && i < content.length; i++) if (content.charCodeAt(i) === 10) n += 1;
  return n;
}

function unescapeJs(s) {
  return String(s).replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

function isDemoLabeled(text) {
  return /演示|示例|样例|demo|DEMO/.test(String(text || ''));
}

export function scanStaticSurfaces({ root, publicFiles = null, allowlist = null } = {}) {
  const al = allowlist || loadAllowlist(root);
  const gathered = gatherStaticFiles({ root, publicFiles });
  const files = gathered.files;
  const violations = [];
  const exemptionsApplied = [];
  const exemptionsRejected = [];
  const candidates = []; // for routes domain
  const stats = { filesScanned: files.length, prompts: 0, chips: 0, todayQuick: 0, tips: 0, starters: 0, placeholders: 0, surfaces: {}, candidateCount: 0 };
  const push = (v) => violations.push(v);
  const addCandidate = (text, meta) => { candidates.push({ text, ...meta }); };

  for (const f of files) {
    const content = f.content;
    const rel = f.rel;
    const isProdSurface = /^public\/(?:tomorrow|js\/tomorrow)/.test(rel);

    // ---- 1) PROMPTS 数组 ----
    {
      const re = /(?:var|let|const)\s+PROMPTS\s*=\s*\[([\s\S]*?)\]\s*;/g;
      let m;
      while ((m = re.exec(content))) {
        const start = m.index;
        const body = m[1];
        const live = /PROMPTS\s*\.\s*(?:forEach|map)\b/.test(content) || /data-tmn-prompt/.test(content);
        const arrRe = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g;
        let am;
        while ((am = arrRe.exec(body))) {
          const text = unescapeJs(am[1] != null ? am[1] : am[2]);
          if (!text) continue;
          const at = start + am.index;
          const line = lineOf(content, at);
          const base = { rule: 'static_prompt', file: rel, line, text, surface: 'inspiration_prompts' };
          stats.prompts += 1;
          addCandidate(text, { kind: 'static', file: rel, line, surface: 'inspiration_prompts' });
          const alEntry = al.entries.find((e) => e.domain === 'static_surfaces' && (e.kind === 'route_regression_prompts' || e.kind === 'static_prompt') && (!e.file || e.file === rel || e.file === rel.replace(/^public\//, '')));
          if (isDemoLabeled(text)) {
            exemptionsApplied.push({ entryId: alEntry ? alEntry.id : 'auto-demo-label', file: rel, line, text, reason: alEntry ? alEntry.reason : '文案明示演示/示例' });
            continue;
          }
          if (alEntry && alEntry.requiresNotLive && !live) {
            exemptionsApplied.push({ entryId: alEntry.id, file: rel, line, text, reason: alEntry.reason });
            continue;
          }
          if (alEntry && alEntry.requiresNotLive && live) {
            exemptionsRejected.push({ entryId: alEntry.id, file: rel, line, text, why: 'allowlist 仅允许「旧 PROMPTS 仅作路由回归」；该文件仍在渲染（PROMPTS.forEach/data-tmn-prompt）→ 不豁免' });
          }
          push({
            id: `static_surfaces:static_prompt:${rel}:${line}:${text.slice(0, 18)}`,
            domain: 'static_surfaces', rule: 'static_prompt', severity: P0,
            title: `未豁免静态灵感预设「${clip(text, 30)}」`,
            message: `${rel}:${line} 的 PROMPTS 仍被渲染为灵感预设（${live ? 'live render' : '无 allowlist'}）；应由当前 signals 动态生成`,
            file: rel, line, text, evidence: { surface: 'inspiration_prompts', liveRender: live },
            suggestion: '改为 /api/tomorrow/suggestions 动态生成；旧 PROMPTS 仅在不再渲染后保留作路由回归（需 allowlist 明示）',
          });
        }
      }
    }

    // ---- 2) chips / today-quick / data-tmn-prompt ----
    {
      const re = /data-(chip|today-quick|tmn-prompt|v4-q)\s*=\s*"([^"]+)"/g;
      let m;
      while ((m = re.exec(content))) {
        const attr = m[1];
        const text = m[2];
        if (!text || !isProdSurface) continue;
        const line = lineOf(content, m.index);
        const surface = attr === 'today-quick' ? 'today_quick' : (attr === 'tmn-prompt' ? 'inspiration_prompts' : 'chat_chips');
        if (attr === 'tmn-prompt') continue; // 由 PROMPTS 数组统一报告；此处是渲染属性
        if (attr === 'v4-q') continue; // 由 v4Quick 块统一报告
        const rule = attr === 'today-quick' ? 'static_today_quick' : 'static_chip';
        if (attr === 'today-quick') stats.todayQuick += 1; else stats.chips += 1;
        addCandidate(text, { kind: 'static', file: rel, line, surface });
        if (isDemoLabeled(text)) {
          exemptionsApplied.push({ entryId: 'auto-demo-label', file: rel, line, text, reason: '文案明示演示/示例' });
          continue;
        }
        const alEntry = al.entries.find((e) => e.domain === 'static_surfaces' && e.kind === 'static_chip' && (!e.file || e.file === rel) && e.text === text);
        if (alEntry) { exemptionsApplied.push({ entryId: alEntry.id, file: rel, line, text, reason: alEntry.reason }); continue; }
        push({
          id: `static_surfaces:${rule}:${rel}:${line}:${text.slice(0, 18)}`,
          domain: 'static_surfaces', rule, severity: P0,
          title: `${attr === 'today-quick' ? 'Today 快捷' : '对话快捷 chip'}静态写死「${clip(text, 28)}」`,
          message: `${rel}:${line} ${attr}="${clip(text, 40)}" 为写死文案，未随当前 owner 数据生成`,
          file: rel, line, text, evidence: { attr, surface },
          suggestion: '改由同一 /api/tomorrow/suggestions（或 Today 快捷读口）按 signals 生成并带 sourceRefs；静态演示项需 allowlist 明示',
        });
      }
    }

    // ---- 2b) data-vizchip（第 4 颗 chip 用 data-vizchip="1"，无 data-chip 文案属性） ----
    {
      const re = /<button[^>]*\bdata-vizchip\s*=\s*"1"[^>]*>([^<]+)<\/button>/g;
      let m;
      while ((m = re.exec(content))) {
        const text = m[1].trim();
        if (!text || !isProdSurface) continue;
        const line = lineOf(content, m.index);
        stats.chips += 1;
        addCandidate(text, { kind: 'static', file: rel, line, surface: 'chat_chips' });
        if (isDemoLabeled(text)) { exemptionsApplied.push({ entryId: 'auto-demo-label', file: rel, line, text, reason: '文案明示演示/示例' }); continue; }
        push({
          id: `static_surfaces:static_chip:${rel}:${line}:${text.slice(0, 18)}`,
          domain: 'static_surfaces', rule: 'static_chip', severity: P0,
          title: `对话快捷 chip 静态写死「${clip(text, 28)}」`,
          message: `${rel}:${line} data-vizchip="1" 按钮「${clip(text, 40)}」为写死文案（固定第 4 颗 chip），未随当前 owner 数据生成`,
          file: rel, line, text, evidence: { attr: 'data-vizchip', surface: 'chat_chips' },
          suggestion: '第 4 颗可视化入口也由同一 suggestions/signals 动态生成并带 sourceRefs；静态演示项需 allowlist 明示',
        });
      }
    }

    // ---- 3) v4Quick 起步项（静态三件套） ----
    if (/v4Quick/.test(content) && /data-q\s*=/.test(content)) {
      const idx = content.indexOf("id = 'v4Quick'") >= 0 ? content.indexOf("id = 'v4Quick'") : content.indexOf('v4Quick');
      const block = content.slice(idx, idx + 1800);
      const bRe = /<b>([^<]+)<\/b>/g;
      let bm;
      while ((bm = bRe.exec(block))) {
        const text = bm[1].trim();
        if (!text) continue;
        const line = lineOf(content, idx + bm.index);
        stats.starters += 1;
        addCandidate(text, { kind: 'static', file: rel, line, surface: 'v4_quick_starter' });
        if (isDemoLabeled(text)) { exemptionsApplied.push({ entryId: 'auto-demo-label', file: rel, line, text, reason: '文案明示演示/示例' }); continue; }
        push({
          id: `static_surfaces:static_starter:${rel}:${line}:${text.slice(0, 18)}`,
          domain: 'static_surfaces', rule: 'static_starter', severity: P0,
          title: `空态起步项静态写死「${clip(text, 24)}」`,
          message: `${rel}:${line} #v4Quick 起步项「${clip(text, 40)}」不随当前数据生成（空态三件套）`,
          file: rel, line, text, evidence: { surface: 'v4_quick_starter', container: 'v4Quick' },
          suggestion: '空态起步由 suggestions/signals 生成；无数据时诚实空，不展示固定三件套',
        });
      }
    }

    // ---- 4) TIPS 情境引导（静态） ----
    {
      const re = /(?:var|let|const)\s+TIPS\s*=\s*\[([\s\S]*?)\]\s*;/g;
      let m;
      while ((m = re.exec(content))) {
        const live = /TIPS\.length|tipShow\(/.test(content);
        if (!live) continue;
        const body = m[1];
        const tRe = /text\s*:\s*'((?:[^'\\]|\\.)*)'/g;
        let tm;
        while ((tm = tRe.exec(body))) {
          const text = unescapeJs(tm[1]);
          const line = lineOf(content, m.index + tm.index);
          stats.tips += 1;
          if (isDemoLabeled(text)) { exemptionsApplied.push({ entryId: 'auto-demo-label', file: rel, line, text, reason: '文案明示演示/示例' }); continue; }
          push({
            id: `static_surfaces:static_tips:${rel}:${line}:${text.slice(0, 16)}`,
            domain: 'static_surfaces', rule: 'static_tips', severity: P0,
            title: `静态 TIPS 情境引导「${clip(text, 28)}」`,
            message: `${rel}:${line} TIPS 数组为写死引导，不随当前对话/数据生成`,
            file: rel, line, text, evidence: { surface: 'tips' },
            suggestion: 'TIPS 由当前 signals/对话上下文动态生成或移除；演示/示例项需 allowlist 明示',
          });
        }
      }
    }

    // ---- 5) composer placeholder（静态默认） ----
    {
      if (/tomorrow\.html?$/.test(rel)) {
        const re = /id="composerInput"[^>]*placeholder="([^"]+)"/g;
        let m;
        while ((m = re.exec(content))) {
          const text = m[1];
          if (!text.trim()) continue;
          const line = lineOf(content, m.index);
          stats.placeholders += 1;
          push({
            id: `static_surfaces:static_placeholder:${rel}:${line}`,
            domain: 'static_surfaces', rule: 'static_placeholder', severity: P1,
            title: `聊天输入框 placeholder 静态「${clip(text, 24)}」`,
            message: `${rel}:${line} #composerInput placeholder="${clip(text, 40)}" 为写死占位，不随场景/数据变化`,
            file: rel, line, text, evidence: { surface: 'composer_placeholder', kind: 'html_attr' },
            suggestion: '按当前 signals/场景动态设置（空数据时用诚实通用占位）；静态示例需 allowlist 明示',
          });
        }
      }
      if (/tomorrow-chat\.js$/.test(rel)) {
        const re = /composerInput\.placeholder\s*=\s*["']([^"'+]+)["']/g;
        let m;
        while ((m = re.exec(content))) {
          const text = m[1];
          if (!/(发消息给|问点什么|说点什么|给\s*Tomorrow)/.test(text)) continue; // 仅静态默认占位；语音/识别动态状态不算
          const line = lineOf(content, m.index);
          stats.placeholders += 1;
          push({
            id: `static_surfaces:static_placeholder:${rel}:${line}`,
            domain: 'static_surfaces', rule: 'static_placeholder', severity: P1,
            title: `聊天输入框 placeholder 静态「${clip(text, 24)}」`,
            message: `${rel}:${line} composerInput.placeholder = "${clip(text, 40)}" 写死`,
            file: rel, line, text, evidence: { surface: 'composer_placeholder', kind: 'js_assign' },
            suggestion: '按当前 signals/场景动态设置；静态示例需 allowlist 明示',
          });
        }
      }
    }
  }

  stats.surfaces = {
    prompts: stats.prompts, chips: stats.chips, todayQuick: stats.todayQuick, tips: stats.tips,
    starters: stats.starters, placeholders: stats.placeholders,
  };
  // 去重候选（routes 只按文案判一次，保留 occurrences）
  const map = new Map();
  for (const c of candidates) {
    if (!c.text) continue;
    const key = c.text;
    if (!map.has(key)) map.set(key, { text: c.text, occurrences: [], surfaces: [] });
    const cur = map.get(key);
    cur.occurrences.push({ file: c.file, line: c.line, surface: c.surface });
    if (!cur.surfaces.includes(c.surface)) cur.surfaces.push(c.surface);
  }
  const uniqueCandidates = [...map.values()];
  stats.candidateCount = uniqueCandidates.length;
  return {
    files: gathered.files.map((f) => f.rel), mode: gathered.mode, excludedDirs: gathered.excluded,
    violations, exemptionsApplied, exemptionsRejected, candidates: uniqueCandidates, stats,
    allowlist: { path: al.path, entries: al.entries, note: al.note },
    coverage: { mode: gathered.mode, complete: true },
  };
}
