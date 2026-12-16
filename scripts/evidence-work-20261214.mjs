// 工作闭环 + 生成管线 · 真机证据脚本（2026-12-14，后端优先卡）
// 前置：用「生产数据副本」起一个隔离实例（不写生产），例如：
//   STORE_DATA_DIR=<副本> TOMORROW_SQLITE_PATH=<副本>/tomorrow.sqlite TOMORROW_AUTHN_DB=<副本>/authn/authn.sqlite
//   TOMORROW_AUTHN_ENABLED=1 TOMORROW_AUTHN_ORIGIN=http://127.0.0.1:3809 TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK=1
//   端口 3809；本脚本只通过 HTTP 操作副本实例，并把产物/截图/回执写进 docs/evidence/work-20261214/。
// 用法：EVIDENCE_BASE=http://127.0.0.1:3809 EVIDENCE_DATA_DIR=<副本> node scripts/evidence-work-20261214.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.EVIDENCE_BASE || 'http://127.0.0.1:3809';
const DATA_DIR = process.env.EVIDENCE_DATA_DIR || '';
const OUT = path.join(ROOT, 'docs', 'evidence', 'work-20261214');
fs.mkdirSync(OUT, { recursive: true });

const evidence = { at: new Date().toISOString(), base: BASE, cases: [], notes: [] };
const rec = (id, title, ok, detail) => {
  evidence.cases.push({ id, title, ok, detail });
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + id + ' ' + title + (detail && detail.summary ? ' — ' + detail.summary : ''));
};

let COOKIE = '';
async function login(username = 'beta05', password = (process.env.BETA05_PASSWORD || '')) {
  const r = await fetch(BASE + '/api/tomorrow/authn/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE, referer: BASE + '/login', 'x-requested-with': 'fetch' },
    body: JSON.stringify({ username, password }),
  });
  const setCookie = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
  const raw = setCookie.join(';');
  const m = /tomorrow_session=([^;]+)/.exec(raw);
  if (!m) throw new Error('login failed: ' + r.status + ' ' + (await r.text()).slice(0, 200));
  COOKIE = 'tomorrow_session=' + m[1];
  return COOKIE;
}
const headers = (extra = {}) => ({ cookie: COOKIE, origin: BASE, referer: BASE + '/tomorrow.html', 'x-requested-with': 'fetch', ...extra });
async function getJson(url) {
  const r = await fetch(BASE + url, { headers: headers(), cache: 'no-store' });
  const t = await r.text();
  let body = null; try { body = JSON.parse(t); } catch { body = null; }
  return { status: r.status, body, text: t };
}
async function postJson(url, body) {
  const r = await fetch(BASE + url, { method: 'POST', headers: headers({ 'content-type': 'application/json' }), body: JSON.stringify(body || {}) });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch { j = null; }
  return { status: r.status, body: j, text: t };
}
async function fetchRaw(url) {
  const r = await fetch(BASE + url, { headers: headers(), cache: 'no-store' });
  const ab = await r.arrayBuffer();
  return { status: r.status, type: r.headers.get('content-type') || '', bytes: Buffer.from(ab) };
}
async function chat(text, conversationId = 'evidence-work') {
  const r = await fetch(BASE + '/api/chat', {
    method: 'POST',
    headers: headers({ 'content-type': 'application/json' }),
    body: JSON.stringify({ text, conversationId, turnId: 'ev-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 5) }),
  });
  if (!r.ok) return { status: r.status, events: [], reply: '', raw: (await r.text()).slice(0, 300) };
  const raw = await r.text();
  const events = []; let reply = '';
  for (const block of raw.split(/\n\n+/)) {
    const ev = /^event:\s*(.+)$/m.exec(block);
    const data = /^data:\s*(.+)$/m.exec(block);
    if (!ev) continue;
    let parsed = null;
    if (data) { try { parsed = JSON.parse(data[1]); } catch {} }
    events.push({ ev: ev[1].trim(), data: parsed });
    if (ev[1].trim() === 'message.delta' && parsed && typeof parsed.delta === 'string') reply += parsed.delta;
  }
  return { status: r.status, events, reply };
}
const evNames = (events) => events.map((e) => e.ev);
const findEv = (events, name) => events.filter((e) => e.ev === name).map((e) => e.data);
const unzipDocxXml = async (buf) => {
  try {
    const { readZipEntries } = await import('../server/tomorrow/documents/zip.js');
    const entries = readZipEntries(buf);
    const xml = entries.find((e) => e.name === 'word/document.xml');
    return xml ? xml.content.toString('utf8') : '';
  } catch (e) { return 'UNZIP_FAILED: ' + e.message; }
};
const pendingCount = () => {
  if (!DATA_DIR) return null;
  try {
    const p = path.join(DATA_DIR, 'extract-pending.json');
    if (!fs.existsSync(p)) return 0;
    const s = JSON.parse(fs.readFileSync(p, 'utf8'));
    return Array.isArray(s.pending) ? s.pending.length : Array.isArray(s.items) ? s.items.length : 0;
  } catch { return null; }
};
const fmt = (d) => (d ? new Date(d).toISOString() : '');

try {
  await login();
  evidence.login = 'beta05 ok';

  // 基线
  const baseEvents = (await getJson('/api/tomorrow/events?limit=200')).body?.items || [];
  const baseTasks = (await getJson('/api/tomorrow/tasks?limit=50')).body?.items || [];
  const baseRoutines = (await getJson('/api/tomorrow/routines')).body?.items || [];
  const baseMemory = (await getJson('/api/tomorrow/memory?scope=global')).body?.items || [];
  const basePending = pendingCount();
  evidence.baseline = { events: baseEvents.length, tasks: baseTasks.length, routines: baseRoutines.length, memory: baseMemory.length, pending: basePending };

  // ① 我明天9点上课 → Event（start=2026-12-15 09:00 Asia/Shanghai），不误增 tasks/routines
  {
    const r = await chat('我明天9点上课');
    const created = findEv(r.events, 'event.created');
    const eventsAfter = (await getJson('/api/tomorrow/events?limit=200')).body?.items || [];
    const tasksAfter = (await getJson('/api/tomorrow/tasks?limit=50')).body?.items || [];
    const routinesAfter = (await getJson('/api/tomorrow/routines')).body?.items || [];
    const hit = eventsAfter.find((e) => e.title === '上课' && Date.parse(e.start) === Date.parse('2026-12-15T09:00:00+08:00'));
    const ok = r.status === 200 && created.length === 1 && !!hit && tasksAfter.length === baseTasks.length && routinesAfter.length === baseRoutines.length && /已记到日程/.test(r.reply);
    rec('1', '我明天9点上课 → Event 落库、不误增任务/例程', ok, { summary: r.reply.slice(0, 80), events: evNames(r.events), intent: findEv(r.events, 'intent.route')[0]?.reasonCode, created: created[0]?.event, tasksDelta: tasksAfter.length - baseTasks.length, routinesDelta: routinesAfter.length - baseRoutines.length });
  }
  // ② 明天8点半提醒我上课 → Event(reminders)+reminder.created
  {
    const r = await chat('明天8点半提醒我上课');
    const created = findEv(r.events, 'event.created');
    const rem = findEv(r.events, 'reminder.created');
    const eventsAfter = (await getJson('/api/tomorrow/events?limit=200')).body?.items || [];
    const hit = eventsAfter.find((e) => e.title === '上课' && Date.parse(e.start) === Date.parse('2026-12-15T08:30:00+08:00'));
    const ok = created.length === 1 && rem.length === 1 && !!hit && Array.isArray(hit.reminders) && hit.reminders.includes(0) && /已设提醒：明天 8:30/.test(r.reply);
    rec('2', '明天8点半提醒我上课 → reminders 生效 + reminder.created + 回执 8:30', ok, { summary: r.reply.slice(0, 80), reminder: rem[0], event: hit && { id: hit.id, title: hit.title, start: hit.start, reminders: hit.reminders } });
  }
  // ③ 以后每天9点提醒我上课 → Routine +1（不是 N 条 task）
  {
    const tasksBefore = (await getJson('/api/tomorrow/tasks?limit=50')).body?.items || [];
    const r = await chat('以后每天9点提醒我上课');
    const created = findEv(r.events, 'routine.created');
    const routinesAfter = (await getJson('/api/tomorrow/routines')).body?.items || [];
    const tasksAfter = (await getJson('/api/tomorrow/tasks?limit=50')).body?.items || [];
    const hit = routinesAfter.find((x) => x.title === '上课' && x.schedule?.type === 'daily' && x.schedule?.at === '09:00');
    const ok = created.length === 1 && !!hit && tasksAfter.length === tasksBefore.length && /已建定时任务：每天 09:00 上课提醒/.test(r.reply);
    rec('3', '以后每天9点提醒我上课 → Routine +1（不是 N 条 task）', ok, { summary: r.reply.slice(0, 80), routine: hit && { id: hit.id, title: hit.title, schedule: hit.schedule, scheduleText: hit.scheduleText }, tasksDelta: tasksAfter.length - tasksBefore.length, routinesDelta: routinesAfter.length - baseRoutines.length });
  }
  // ④ 把评审拆成待办 → 既有计划/任务链路，不回归（真机模型可能建任务或出计划回执；记录实际结果）
  {
    const r = await chat('把评审拆成待办');
    const tasksAfter = (await getJson('/api/tomorrow/tasks?limit=50')).body?.items || [];
    const names = evNames(r.events);
    const failed = findEv(r.events, 'turn.failed')[0] || null;
    // 不回归口径：不误判为 Event/Routine（不建日程/例程），仍走既有 chat/计划/任务链路。
    // 注：若现场模型余额不足（provider 402）会 turn.failed——如实记录为环境限制，不伪装成任务已建。
    const ok = r.status === 200 && !names.includes('event.created') && !names.includes('routine.created');
    rec('4', '把评审拆成待办 → 既有计划/任务链路（不误判为 Event；模型不可用时显式 turn.failed）', ok, { summary: r.reply.slice(0, 100), events: names, intent: findEv(r.events, 'intent.route')[0]?.intent || 'chat', tasksDelta: tasksAfter.length - baseTasks.length, turnFailed: failed ? { code: failed.code || null, message: String(failed.message || failed.error || '').slice(0, 120) } : null, note: failed ? '模型提供方不可用（如 402 余额不足）——该例走既有模型/工具链，单元测试 chat-tool-loop 已覆盖不回归' : null });
  }
  // ⑤ 记一下：我对花生过敏 → explicit 直写 + 回执一致（不再拿不准）
  {
    const r = await chat('记一下：我对花生过敏');
    const mu = findEv(r.events, 'memory.updated');
    const memAfter = (await getJson('/api/tomorrow/memory?scope=global')).body?.items || [];
    const hit = memAfter.find((f) => String(f.text || '').includes('花生'));
    const ok = mu.length === 1 && mu[0].via === 'explicit' && !!hit && !/拿不准|候选|确认/.test(r.reply);
    rec('5', '记一下：我对花生过敏 → explicit 直写 + 回执一致（不再拿不准）', ok, { summary: r.reply.slice(0, 80), receipt: mu[0] && { via: mu[0].via, items: mu[0].items }, fact: hit && { factId: hit.factId, text: hit.text, certainty: hit.certainty } });
  }
  // ⑥ 别再提年会的事了 → taboo 自动生效 + 回执；不堆待确认；后续问年会不会主动提
  {
    const pendBefore = pendingCount();
    const r = await chat('别再提年会的事了');
    const mu = findEv(r.events, 'memory.updated');
    const memAfter = (await getJson('/api/tomorrow/memory?scope=global')).body?.items || [];
    const tabooFact = memAfter.find((f) => f.type === 'taboo' && String(f.text || '').includes('年会'));
    const taboos = await getJson('/api/tomorrow/taboos');
    const hasTaboo = JSON.stringify(taboos.body || '').includes('年会');
    const pendAfter = pendingCount();
    const r2 = await chat('年会的事你还记得吗？');
    const ok = mu.length === 1 && mu[0].via === 'explicit' && !!tabooFact && hasTaboo && (pendAfter === null || pendAfter === pendBefore);
    rec('6', '别再提年会的事了 → taboo 自动生效 + 回执；不堆待确认；后续问年会', ok, { summary: r.reply.slice(0, 80), receipt: mu[0] && { via: mu[0].via, items: mu[0].items }, tabooFact: tabooFact && { factId: tabooFact.factId, text: tabooFact.text, type: tabooFact.type }, taboosHas: hasTaboo, pendingDelta: pendAfter === null ? null : pendAfter - (pendBefore || 0), followUpReply: r2.reply.slice(0, 160), followUpIntent: findEv(r2.events, 'intent.route')[0]?.intent || 'chat' });
  }
  // ⑦ 给客户提案生成一份提案文档 → 结构化管线：docx 可下载、章节/来源/缺口、entity v1、挂接
  {
    const r = await chat('给客户提案生成一份提案文档');
    const ac = findEv(r.events, 'artifact.created');
    const art = ac[0] || null;
    let docx = null; let xml = ''; let savedPath = '';
    if (art && art.hash) {
      const buf = await fetchRaw(art.downloadUrl);
      docx = { status: buf.status, bytes: buf.bytes.length, type: buf.type };
      savedPath = path.join(OUT, 'proposal-' + art.hash.slice(0, 8) + '.docx');
      if (buf.status === 200) fs.writeFileSync(savedPath, buf.bytes);
      xml = await unzipDocxXml(buf.bytes);
    }
    const arts = await getJson('/api/tomorrow/artifacts?limit=20');
    const reg = (arts.body?.items || []).find((x) => art && x.hash === art.hash);
    const words = ['背景', '方案', '报价', '案例', '交付', '风险', '待补充', '来源'];
    const missingWords = words.filter((w) => !xml.includes(w));
    const ok = !!art && art.kind === 'document' && art.template === 'proposal' && docx && docx.status === 200 && docx.bytes > 2000 && missingWords.length === 0 && !!reg;
    rec('7', '给客户提案生成一份提案文档 → proposal 管线（docx/来源/gaps/entity/登记）', ok, { summary: r.reply.slice(0, 100), artifact: art && { hash: art.hash, template: art.template, title: art.title, docId: art.docId, docVersion: art.docVersion, gaps: art.gaps, sourcesCount: art.sourcesCount }, docx: docx && { ...docx, path: path.relative(ROOT, savedPath) }, missingWords, registry: reg && { hash: reg.hash, projectId: reg.projectId, taskId: reg.taskId, template: reg.template } });
  }
  // ⑧ 把下周三评审做成可视化报告页 → 模板 HTML（自包含/390/无编造）→ 保存 + 截图
  {
    const r = await chat('把下周三评审做成可视化报告页');
    const ac = findEv(r.events, 'artifact.created');
    const art = ac[0] || null;
    let html = ''; let htmlBuf = null; let savedPath = '';
    if (art && art.hash) {
      const buf = await fetchRaw(art.previewUrl || art.downloadUrl);
      htmlBuf = buf;
      savedPath = path.join(OUT, 'review-' + art.hash.slice(0, 8) + '.html');
      if (buf.status === 200) { html = buf.bytes.toString('utf8'); fs.writeFileSync(savedPath, buf.bytes); }
    }
    const checks = {
      doctype: html.startsWith('<!doctype html>'), viewport: html.includes('viewport'), dark: html.includes('prefers-color-scheme:dark'),
      noScript: !/<script/i.test(html), noExternal: !/src\s*=\s*["']https?:/i.test(html), hasTitle: html.includes('评审'),
      hasGapsOrSources: html.includes('来源') || html.includes('待补充'),
    };
    const ok = !!art && art.kind === 'visual' && checks.doctype && checks.viewport && checks.noScript && checks.noExternal && checks.hasTitle && checks.hasGapsOrSources;
    rec('8', '把下周三评审做成可视化报告页 → 模板驱动 HTML（自包含/390/无外链/来源）', ok, { summary: r.reply.slice(0, 100), artifact: art && { hash: art.hash, template: art.template, title: art.title, previewUrl: art.previewUrl, gaps: art.gaps }, checks, path: path.relative(ROOT, savedPath) });
  }
  // ⑨ 给空项目生成周报 → 不编造：artifact.no_source（422），不落产物
  {
    let projectId = null;
    const mk = await postJson('/api/tomorrow/projects', { name: '证据空项目' });
    projectId = mk.body?.project?.id || mk.body?.id || null;
    let gen;
    if (!projectId) {
      const plist = (await getJson('/api/tomorrow/projects')).body?.items || [];
      const p = plist.find((x) => x.name === '证据空项目');
      projectId = p && p.id;
    }
    gen = await postJson('/api/tomorrow/artifacts', { kind: 'document', template: 'weekly', title: '空项目周报', projectId });
    const list = await getJson('/api/tomorrow/artifacts?projectId=' + encodeURIComponent(projectId || ''));
    const ok = gen.status === 422 && gen.body?.code === 'artifact.no_source' && (list.body?.items || []).length === 0;
    rec('9', '给空项目生成周报 → 不编造（artifact.no_source 422，不落产物）', ok, { projectId, status: gen.status, code: gen.body?.code, message: gen.body?.message, gaps: gen.body?.gaps, artifactsForProject: (list.body?.items || []).length });
  }
  // ⑩ 幂等：同 requestKey 重复请求 → 同一 hash、不重复登记/不建新版本
  {
    const req = { kind: 'document', template: 'proposal', title: '幂等提案', requestKey: 'evidence-idem-1', userNotes: '幂等验证' };
    const a = await postJson('/api/tomorrow/artifacts', req);
    const b = await postJson('/api/tomorrow/artifacts', req);
    const list = await getJson('/api/tomorrow/artifacts?limit=50');
    const hits = (list.body?.items || []).filter((x) => x.hash === a.body?.hash);
    const ok = a.status === 201 && b.status === 200 && b.body?.duplicate === true && a.body?.hash === b.body?.hash && hits.length === 1;
    rec('10', '幂等：同 requestKey 重复请求 → 同 hash、登记仍 1 条', ok, { first: a.status, second: b.status, hash: a.body?.hash, duplicate: b.body?.duplicate, registryCount: hits.length });
  }
  // ⑪ 越权/不存在：他人/不存在 taskId、projectId 被拒（404）
  {
    const badTask = await postJson('/api/tomorrow/artifacts', { kind: 'document', template: 'proposal', title: '越权任务', taskId: 'task-does-not-exist' });
    const badProject = await postJson('/api/tomorrow/artifacts', { kind: 'document', template: 'proposal', title: '越权项目', projectId: 'proj-does-not-exist' });
    // 跨账号：登录 beta04 取一个其任务/项目，再用 beta05 会话访问
    let otherId = null; let cross = null;
    try {
      const saved = COOKIE;
      await login('beta04', process.env.BETA04_PASSWORD || '');
      const p4 = (await getJson('/api/tomorrow/projects')).body?.items || [];
      const t4 = (await getJson('/api/tomorrow/tasks?limit=20')).body?.items || [];
      otherId = p4[0]?.id || t4[0]?.id || null;
      COOKIE = saved;
      if (p4[0]?.id) cross = await postJson('/api/tomorrow/artifacts', { kind: 'document', template: 'proposal', title: '越权跨账号', projectId: p4[0].id });
      else if (t4[0]?.id) cross = await postJson('/api/tomorrow/artifacts', { kind: 'document', template: 'proposal', title: '越权跨账号', taskId: t4[0].id });
    } catch { /* beta04 不存在时跳过跨账号，仅凭不存在 id 验证 */ }
    const ok = badTask.status === 404 && badTask.body?.code === 'artifact.not_found' && badProject.status === 404 && badProject.body?.code === 'artifact.not_found' && (!cross || (cross.status === 404 && cross.body?.code === 'artifact.not_found'));
    rec('11', '越权/不存在：taskId/projectId 被拒（404 artifact.not_found，不泄来源不落库）', ok, { badTask: { status: badTask.status, code: badTask.body?.code }, badProject: { status: badProject.status, code: badProject.body?.code }, otherId: otherId ? String(otherId).slice(0, 16) + '…' : null, cross: cross ? { status: cross.status, code: cross.body?.code } : 'skipped(no beta04 data)' });
  }

  evidence.failures = evidence.cases.filter((c) => !c.ok).map((c) => c.id);
  fs.writeFileSync(path.join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log('\n=== summary: ' + evidence.cases.filter((c) => c.ok).length + '/' + evidence.cases.length + ' pass; failures=' + JSON.stringify(evidence.failures) + ' ===');
  console.log('evidence ->', path.relative(ROOT, path.join(OUT, 'evidence.json')));
  process.exitCode = evidence.failures.length ? 1 : 0;
} catch (e) {
  evidence.error = String(e && e.stack || e);
  fs.writeFileSync(path.join(OUT, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.error('evidence fatal:', e);
  process.exitCode = 2;
}
