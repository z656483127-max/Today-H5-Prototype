// 第六轮 P0-1 R3 真机证据（3821 副本 + 真实模型 + 三开关 + TOMORROW_CHAT_TASK_RULE=1）
import fs from 'node:fs';
const BASE = process.env.R6_BASE || 'http://127.0.0.1:3821';
const OUT = process.env.R6_R3_OUT || 'D:/r3tmp/r6-r3-real.json';
const DEMO_TASK = process.env.R6_DEMO_TASK || 'task-mxni1e6k-bjt1';
let COOKIE = '';
const login = async (u = 'beta05', p = (process.env.BETA05_PASSWORD || '')) => {
  const r = await fetch(BASE + '/api/tomorrow/authn/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, referer: BASE + '/login', 'x-requested-with': 'fetch' }, body: JSON.stringify({ username: u, password: p }) });
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || '']; const m = /tomorrow_session=([^;]+)/.exec(sc.join(';')); if (!m) throw new Error('login failed ' + r.status); COOKIE = 'tomorrow_session=' + m[1];
};
const H = (e = {}) => ({ cookie: COOKIE, origin: BASE, referer: BASE + '/tomorrow.html', 'x-requested-with': 'fetch', ...e });
const g = async (u) => { const r = await fetch(BASE + u, { headers: H(), cache: 'no-store' }); const t = await r.text(); let b = null; try { b = JSON.parse(t); } catch {} return { status: r.status, body: b, text: t }; };
const arts = async () => { const r = await g('/api/tomorrow/artifacts?limit=200'); const b = r.body || {}; const items = b.items || b.artifacts || []; return { status: r.status, items: Array.isArray(items) ? items : [] }; };
const parseSse = (raw) => { const events = []; for (const block of raw.split(/\n\n+/)) { const e = /^event:\s*(.+)$/m.exec(block); const d = /^data:\s*(.+)$/m.exec(block); if (!e) continue; let data = null; if (d) { try { data = JSON.parse(d[1]); } catch { data = d[1]; } } events.push({ event: e[1].trim(), data }); } return events; };
async function chat(text, conv, turnId) {
  const t0 = Date.now(); const r = await fetch(BASE + '/api/chat', { method: 'POST', headers: H({ 'content-type': 'application/json' }), body: JSON.stringify({ text, conversationId: conv, turnId }) });
  const raw = await r.text(); const events = parseSse(raw); let reply = '';
  for (const e of events) if (e.event === 'message.delta' && e.data && typeof e.data.delta === 'string') reply += e.data.delta;
  await new Promise((res) => setTimeout(res, 1800));
  return { status: r.status, ms: Date.now() - t0, events, reply: reply.replace(/\s+/g, ' ').trim() };
}
const slim = (a) => ({ hash: a.hash, kind: a.kind, template: a.template ?? null, title: a.title, filename: a.filename, downloadUrl: a.downloadUrl || null, previewUrl: a.previewUrl || null, origin: a.origin || null, docId: a.docId || null, docVersion: a.docVersion ?? null, taskId: a.taskId || null, projectId: a.projectId || null, taskLinkBasis: a.taskLinkBasis || null, projectLinkBasis: a.projectLinkBasis || null, sourcesCount: a.sourcesCount ?? (a.sources || []).length, storedSources: (a.sources || []).length, sourceSample: (a.sources || []).slice(0, 4).map((s) => ({ type: s.type, id: s.id, factId: s.factId || s.memoryId || null })), sectionRefs: (a.sections || []).flatMap((s) => Array.isArray(s.sourceRefs) ? s.sourceRefs : []).slice(0, 12), conversationId: a.conversationId || null, requestKey: a.requestKey || null, createdAt: a.createdAt || null });

await login();
const out = { at: new Date().toISOString(), base: BASE, demoTask: DEMO_TASK, steps: [] };
const art0 = await arts(); const ids0 = new Set(art0.items.map((a) => a.hash));
out.before = { artifacts: art0.items.length, artifactHashes: art0.items.map((a) => a.hash).slice(0, 6) };
const demo0 = await g('/api/tomorrow/tasks/' + encodeURIComponent(DEMO_TASK));
out.demoBefore = { status: demo0.status, title: demo0.body && demo0.body.task && (demo0.body.task.title || demo0.body.task.name), projectId: demo0.body && demo0.body.task && demo0.body.task.projectId || null, memoryRefs: demo0.body && demo0.body.task && (demo0.body.task.memoryRefs || []).length };
const stamp = Date.now().toString(36);
const afterOf = async () => { const a = await arts(); const fresh = a.items.filter((x) => !ids0.has(x.hash)); return { total: a.items.length, fresh: fresh.map(slim), all: a.items }; };

// 1) 带任务上下文的聊天文档（原文含完整唯一任务标题）
{
  const text = '给任务「带豆包去洗澡」做一份照护清单';
  const conv = 'r6-r3-task-' + stamp; const turnId = 'r6-r3-doc-' + stamp;
  const r = await chat(text, conv, turnId);
  const a = await afterOf();
  const doc = a.fresh.find((x) => x.kind === 'document') || a.fresh[0] || null;
  out.taskDocument = { text, conversationId: conv, turnId, status: r.status, ms: r.ms, eventNames: [...new Set(r.events.map((e) => e.event))], toolEvents: r.events.filter((e) => e.event === 'tool.started' || e.event === 'tool.result').map((e) => ({ event: e.event, tool: e.data && e.data.tool, ok: e.data && e.data.ok })), reply: r.reply.slice(0, 260), artifactsTotal: a.total, fresh: a.fresh };
  out.taskDocument.entry = doc;
  if (doc && doc.taskId === DEMO_TASK) {
    const tw = await g('/api/tomorrow/tasks/' + encodeURIComponent(DEMO_TASK) + '/work');
    const tr = await g('/api/tomorrow/work/trace?taskId=' + encodeURIComponent(DEMO_TASK));
    const trA = await g('/api/tomorrow/work/trace?artifactId=' + encodeURIComponent(doc.hash));
    const al = await g('/api/tomorrow/artifacts?taskId=' + encodeURIComponent(DEMO_TASK));
    out.taskDocument.readback = {
      taskWorkStatus: tw.status, taskWorkArtifacts: (tw.body && tw.body.artifacts || []).map((x) => ({ hash: x.hash, title: x.title, kind: x.kind, sourceDetailsCount: x.sourceDetailsCount, sourceDetails: (x.sourceDetails || []).length, taskLinkBasis: x.taskLinkBasis || null })),
      taskWorkMemoryRefs: (tw.body && (tw.body.memoryRefs || []).length) || 0,
      traceStatus: tr.status, traceArtifacts: (tr.body && tr.body.artifacts || []).map((x) => ({ hash: x.hash, title: x.title, sources: x.sources && { stored: x.sources.stored, detailsStored: x.sources.detailsStored, detailsCount: x.sources.detailsCount } })),
      traceSourcesWithArtifact: (tr.body && tr.body.sources || []).filter((s) => (s.artifacts || []).some((h) => h === doc.hash || (h && h.hash) === doc.hash)).map((s) => ({ type: s.type, id: s.id, ref: s.ref || null, artifacts: s.artifacts })),
      traceSourcesTotal: (tr.body && (tr.body.sources || []).length) || 0,
      traceDocuments: (tr.body && tr.body.documents || []).filter((d) => doc.docId && d.docId === doc.docId).map((d) => ({ docId: d.docId, available: d.available, currentVersion: d.currentVersion })),
      traceByArtifact: { status: trA.status, scope: trA.body && trA.body.scope, taskId: trA.body && trA.body.taskId },
      artifactsByTask: { status: al.status, count: (al.body && al.body.items || []).length, hasDoc: (al.body && al.body.items || []).some((x) => x.hash === doc.hash) },
    };
    // anchors：取 doc 的 memory 来源 factId
    const sourceFactIds = doc.sourceSample.filter((s) => s.factId).map((s) => s.factId).slice(0, 3);
    out.taskDocument.anchors = [];
    for (const fid of sourceFactIds) {
      const an = await g('/api/tomorrow/memory/' + encodeURIComponent(fid) + '/anchors');
      out.taskDocument.anchors.push({ factId: fid, status: an.status, workRefs: ((an.body && an.body.anchors && an.body.anchors.workRefs) || []).map((w) => ({ kind: w.kind, id: w.id, via: w.via })) });
    }
    // download：owner 200 / 匿名 401 / 无 cookie
    const dl = await fetch(BASE + doc.downloadUrl.replace(/^https?:\/\/[^/]+/, ''), { headers: H() });
    out.taskDocument.download = { ownerStatus: dl.status, bytes: (await dl.arrayBuffer()).byteLength };
    const anon = await fetch(BASE + doc.downloadUrl.replace(/^https?:\/\/[^/]+/, ''), { headers: { origin: BASE } });
    out.taskDocument.download.anonStatus = anon.status;
  }
  console.log('TASK-DOC', r.status, r.ms + 'ms', 'events=' + out.taskDocument.eventNames.join(','), 'fresh=' + a.fresh.length, 'entry=' + JSON.stringify(doc && { kind: doc.kind, hash: doc.hash.slice(0, 10), docId: doc.docId, taskId: doc.taskId, basis: doc.taskLinkBasis, proj: doc.projectId, sources: doc.sourcesCount }));
}

// 2) 独立对话（无任务上下文）
{
  const text = '帮我做一份年度总结文档';
  const conv = 'r6-r3-ind-' + stamp; const turnId = 'r6-r3-ind-' + stamp;
  const r = await chat(text, conv, turnId);
  const a = await afterOf();
  const fresh = a.fresh.filter((x) => x.title === '年度总结' || x.title === '年度总结文档' || x.title.includes('年度'));
  out.independent = { text, conversationId: conv, status: r.status, ms: r.ms, eventNames: [...new Set(r.events.map((e) => e.event))], reply: r.reply.slice(0, 220), artifactsTotal: a.total, fresh: a.fresh, entry: fresh[0] || a.fresh[a.fresh.length - 1] || null };
  if (out.independent.entry && out.independent.entry.taskId === null) {
    const tr = await g('/api/tomorrow/artifacts?taskId=' + encodeURIComponent(DEMO_TASK));
    out.independent.notUnderDemoTask = !((tr.body && tr.body.items || []).some((x) => x.hash === out.independent.entry.hash));
  }
  console.log('INDEP-DOC', r.status, r.ms + 'ms', 'fresh=' + a.fresh.length, 'entry=' + JSON.stringify(out.independent.entry && { title: out.independent.entry.title, taskId: out.independent.entry.taskId, projectId: out.independent.entry.projectId, sources: out.independent.entry.sourcesCount }));
}

// 3) 同任务同标题再生成（新 turn）：docId 去重（不新增条目）
{
  const before = (await arts()).items.length;
  const text = '给任务「带豆包去洗澡」做一份照护清单';
  const conv = 'r6-r3-task-' + stamp;
  const r = await chat(text, conv, 'r6-r3-doc-retry-' + stamp);
  await new Promise((res) => setTimeout(res, 1200));
  const after = await arts();
  out.retry = { text, turnId: 'r6-r3-doc-retry-' + stamp, status: r.status, ms: r.ms, eventNames: [...new Set(r.events.map((e) => e.event))], beforeCount: before, afterCount: after.items.length, sameCount: before === after.items.length, reply: r.reply.slice(0, 180) };
  console.log('RETRY', r.status, 'count', before + '->' + after.items.length, 'same=' + (before === after.items.length));
}

// 4) 可视化（带任务上下文；真实模型可能走事件/文档分支，如实记录）
{
  const before = (await arts()).items.length;
  const text = '把「带豆包去洗澡」这件事做成一个可视化页面';
  const conv = 'r6-r3-vis-' + stamp; const turnId = 'r6-r3-vis-' + stamp;
  const r = await chat(text, conv, turnId);
  const a = await afterOf();
  const vis = a.fresh.find((x) => x.kind === 'visual') || null;
  out.visual = { text, conversationId: conv, turnId, status: r.status, ms: r.ms, eventNames: [...new Set(r.events.map((e) => e.event))], toolEvents: r.events.filter((e) => e.event === 'tool.started' || e.event === 'tool.result').map((e) => ({ event: e.event, tool: e.data && e.data.tool, ok: e.data && e.data.ok })), reply: r.reply.slice(0, 240), beforeCount: before, afterTotal: a.total, fresh: a.fresh };
  console.log('VISUAL', r.status, 'fresh=' + a.fresh.length, 'kind=' + (vis && vis.kind), 'reply=' + r.reply.slice(0, 70));
}
const aEnd = await arts();
out.after = { artifacts: aEnd.items.length, artifactHashes: aEnd.items.map((x) => x.hash).slice(0, 8) };
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
console.log('WROTE ' + OUT);
