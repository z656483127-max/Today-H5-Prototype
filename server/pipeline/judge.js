// EVIDENCE: B -- 规则层。约束阈值来自 A 级真值分布（44 卡）：
//   每批 3-7 张（真值均值 4.4）；有动作卡 60-90%（真值 75%）；summary 56±20 字；批内名称唯一。
// 默认不参与主链路；仅当 FITTED_PIPELINE=1 时由 briefs/generate 使用。
import fs from 'node:fs';
import path from 'node:path';

const FIX = path.join(process.cwd(), 'server', 'fixtures');
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')); } catch { return null; } };

function rng(seed) {
  let s = ((seed || 1) ^ 0x9e3779b9) >>> 0;
  const next = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  // 预热：相邻 seed 的首个输出差异极小（LCG 线性），预热几次再返回
  for (let i = 0; i < 7; i++) next();
  return next;
}
function pick(r, arr) { return arr[Math.floor(r() * arr.length)]; }
function d2(n) { return String(n).padStart(2, '0'); }
function dateKey(d) { return d.getFullYear() + d2(d.getMonth() + 1) + d2(d.getDate()); }

// 来源池：真实采集数据（A 级）
function pool() {
  const tasks = (read('tasks.json')?.data || []).map((t) => ({
    kind: 'task', name: t.name, summary: ((t.outputFiles || [])[0]?.summary || t.description || '').replace(/\n+/g, ' '),
    fileUrl: (t.outputFiles || [])[0]?.url || null,
  }));
  const diaries = (read('diaries.json')?.data || []).map((d) => ({ kind: 'diary', name: d.title, summary: (d.diary || '').replace(/\n+/g, ' ') }));
  const mems = (read('memories-overview.json')?.data?.items || []).filter((m) => m.fullContent).map((m) => ({ kind: 'memory', name: '我对你的认识（记忆摘要）', summary: m.fullContent.replace(/\n+/g, ' ') }));
  return [...tasks, ...diaries, ...mems];
}

function actionCard(label, text) {
  return { id: 'card.next', label, variant: 'primary', color: 'sky', action: 'chat.composer.fill', payload: { text } };
}

// 规则 1：配额采样 3-7 张（seed 决定，分布对齐真值区间）
function quota(r) {
  const table = [3, 4, 4, 5, 5, 5, 6, 6, 7];
  return table[Math.floor(r() * table.length)];
}
// 规则 2：动作策略 ~25% 零动作（每 3 张第 3 张纯展示），覆盖率落在 60-90%
function hasAction(i) { return i % 3 !== 2; }
// 规则 4：summary 长度 40-70（均值≈55，对齐真值 56±20）
function trimSummary(s, r) {
  const t = (s || '').trim();
  const max = 40 + Math.floor(r() * 31);
  return t.length > max ? t.slice(0, max) + '…' : t;
}

export function buildJudgedBatch({ kind = 'morning_brief', now = new Date(), seed = 1 } = {}) {
  const r = rng(seed);
  const all = pool();
  if (!all.length) return null;
  const n = quota(r);
  // 去重（规则 3）+ 抽样（来源混合：相邻来源轮转）
  const used = new Set();
  const cards = [];
  let guard = 0;
  while (cards.length < n && guard++ < n * 20) {
    const item = pick(r, all);
    const key = item.kind + '::' + item.name;
    if (used.has(key)) continue;
    used.add(key);
    cards.push(item);
  }
  const run = 'judged' + (seed % 997);
  const batchId = dateKey(now) + '-' + (kind === 'evening_brief' ? 'evening' : 'morning') + '-brief';
  const base = { type: 'feed', sizes: ['fill-auto'], defaultSize: 'fill-auto', defaultState: {}, locale: { supported: ['zh-Hans'], default: 'zh-Hans' }, engines: { abi: 'v1' }, schemaVersion: 1, manifestVersion: 3, version: '0.1.0' };
  const widgets = cards.map((c, i) => {
    const acts = [];
    if (hasAction(i)) {
      if (c.fileUrl && r() > 0.6) acts.push({ id: 'card.open', label: '打开产物', variant: 'primary', color: 'sky', action: 'web.open', payload: { url: c.fileUrl } });
      else acts.push(actionCard(c.kind === 'task' ? '看下一步' : (c.kind === 'diary' ? '回顾一下' : '看看画像'), '帮我把「' + c.name + '」展开说说'));
    }
    return {
      id: 'judged_' + run + '_w' + i,
      order: i,
      manifest: { ...base, id: 'judged.' + batchId + '.' + run + '.card-' + String(i + 1).padStart(3, '0'), name: c.name, summary: trimSummary(c.summary, r), slots: { actions: { defaultValue: acts } } },
      bundle: { hash: 'judged_' + run + '_' + i, bytes: 0 },
    };
  });
  return { id: batchId + '-' + run, kind, pushedAt: now.toISOString(), isRead: false, isDebug: false, debugRunId: null, showInFeed: true, title: null, widgets };
}
