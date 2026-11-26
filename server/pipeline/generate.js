// EVIDENCE: A —— 生成物字段全部来自实测 manifest 契约（schemaVersion 1 / manifestVersion 3 / abi v1）
// 说明：S2 只做「确定性投影」：把真实采集数据按 A 级 manifest 结构投影成卡片。
// 不含任何拟合逻辑（无打分、无 LLM、无推断阈值）。
import fs from 'node:fs';
import path from 'node:path';

const FIX = path.join(process.cwd(), 'server', 'fixtures');
const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')); } catch { return null; } };

function d2(n) { return String(n).padStart(2, '0'); }
function dateKey(d = new Date()) { return d.getFullYear() + d2(d.getMonth() + 1) + d2(d.getDate()); }

// 采集（A 级数据结构）：任务 / 日记 / 记忆摘要
function collect() {
  const tasks = read('tasks.json')?.data || [];
  const diaries = read('diaries.json')?.data || [];
  const mem = read('memories-overview.json')?.data?.items || [];
  return { tasks, diaries, mem };
}

function actionFor(kind, label, text) {
  return { id: 'card.next', label, variant: 'primary', color: 'sky', action: 'chat.composer.fill', payload: { text } };
}

// 投影：真实数据 → A 级 manifest 卡片
function project({ tasks, diaries, mem }, kindKey, limit = 6) {
  const cards = [];
  for (const t of tasks.slice(0, 3)) {
    const out = (t.outputFiles || [])[0];
    cards.push({
      name: t.name,
      summary: out?.summary ? out.summary.slice(0, 90) : (t.description || '').slice(0, 90) || '任务进度已同步',
      action: actionFor(kindKey, '看下一步', '帮我把「' + t.name + '」的下一步列出来'),
    });
  }
  for (const d of diaries.slice(0, 3)) {
    cards.push({
      name: d.title,
      summary: (d.diary || '').replace(/\n+/g, ' ').slice(0, 90),
      action: actionFor(kindKey, '回顾一下', '帮我回顾 ' + d.date + ' 的这件事：' + d.title),
    });
  }
  if (mem[0]?.fullContent) {
    cards.push({
      name: '我对你的认识（记忆摘要）',
      summary: mem[0].fullContent.replace(/\n+/g, ' ').slice(0, 90),
      action: actionFor(kindKey, '看看画像', '基于你现在的记忆摘要，用三句话总结你对我的认识'),
    });
  }
  return cards.slice(0, limit);
}

export function buildBatch({ kind = 'morning_brief', now = new Date() } = {}) {
  const run = Math.random().toString(36).slice(2, 8);
  const day = dateKey(now);
  const data = collect();
  const projected = project(data, kind, 6);
  if (projected.length < 3) projected.push({ name: '今天的重点', summary: '今天没有新的记录，先休息一下。', action: actionFor(kind, '聊聊今天', '今天我在做什么？') });
  const batchId = day + '-' + (kind === 'evening_brief' ? 'evening' : 'morning') + '-brief';
  const manifestBase = { type: 'feed', sizes: ['fill-auto'], defaultSize: 'fill-auto', defaultState: {}, locale: { supported: ['zh-Hans'], default: 'zh-Hans' }, engines: { abi: 'v1' }, schemaVersion: 1, manifestVersion: 3, version: '0.1.0' };
  const widgets = projected.map((c, i) => ({
    id: 'local_' + run + '_w' + i,
    order: i,
    manifest: { ...manifestBase, id: 'local.' + batchId + '.' + run + '.card-' + String(i + 1).padStart(3, '0'), name: c.name, summary: c.summary, slots: { actions: { defaultValue: [c.action] } } },
    bundle: { hash: 'local_' + run + '_' + i, bytes: 0 },
  }));
  return { id: batchId + '-' + run, kind, pushedAt: now.toISOString(), isRead: false, isDebug: false, debugRunId: null, showInFeed: true, title: null, widgets };
}
