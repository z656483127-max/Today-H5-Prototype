#!/usr/bin/env node
// R7.1 V2 新增复核（只读产品）：
//   E1  Gate 环境开关快照/功能实测（FEED_BATCHES/CARD_SCHEMA_V2 等 vs runtime-switches；feed/batches 200 今日 1 张=带豆包）
//   D7  动态标签诚实（默认 AI 资讯不写“按你的指示筛的资讯”；响应/页面文案）
//   D8  全景无内部字段（atlas/patterns/risk-watch/layout/four-self 字符串值扫 pendingCount/threshold/createdAt/disposition/当前时间）；
//       照见 hot 有主题名、bundles/hot 无元词（被检索的记忆/并成一条）
//   D9  U2 复盘记忆新增计数=记忆列表；简单偏好不进重要发现；`。，` 标点清理
//   D1  coverage conditional 规则审查：跑 coverage-scan + 独立重算（fact.workRefs 只对工作引用事实；legacy 单列；ownerless/归档不计）
// 用法：
//   V2_BASE=http://127.0.0.1:3836 V2_LABEL=r71 V2_AUTHN_DB=D:\r3tmp\run7\r71-after-authn.sqlite V2_DATA_DIR=D:\r3tmp\run7\r71-after-data V2_CODE_DIR=C:\Users\Administrator\Desktop\Today-H5-Prototype node scripts/today-align/verify-v2-r71-extras.mjs
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CODE_DIR = path.resolve(process.env.V2_CODE_DIR || 'C:\\Users\\Administrator\\Desktop\\Today-H5-Prototype');
const BASE = String(process.env.V2_BASE || 'http://127.0.0.1:3836').replace(/\/+$/, '');
const BASE_URL = new URL(BASE);
const LABEL = String(process.env.V2_LABEL || 'r71').replace(/[^a-z0-9_-]/gi, '');
const AUTHN_DB = path.resolve(process.env.V2_AUTHN_DB || 'D:\\r3tmp\\run7\\r71-after-authn.sqlite');
const DATA_DIR = path.resolve(process.env.V2_DATA_DIR || 'D:\\r3tmp\\run7\\r71-after-data');
const COV_DATA_DIR = path.resolve(process.env.V2_COVERAGE_DATA_DIR || DATA_DIR); // D1 审查用干净最终 curated 基线（可只读指向 r71-final-data）
const OUT_DIR = path.resolve(ROOT, process.env.V2_OUT_DIR || 'docs/handover/today-align-walk/v2');
const EVID_DIR = path.join(OUT_DIR, LABEL);
const RUN_ID = 'r' + Date.now().toString(36) + randomBytes(2).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();

function assertSafe() {
  if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(BASE_URL.hostname)) throw new Error('V2_BASE 必须回环');
  if (['3803', '3804', '3805'].includes(BASE_URL.port || '80')) throw new Error('拒绝生产端口');
  const norm = (p) => path.resolve(p).toLowerCase();
  if (!norm(AUTHN_DB).startsWith(norm('D:\\r3tmp\\run7') + path.sep) || !/authn.*\.sqlite$/i.test(path.basename(AUTHN_DB))) throw new Error('V2_AUTHN_DB 必须是 D:\\r3tmp\\run7 副本');
  if (!norm(DATA_DIR).startsWith(norm('D:\\r3tmp\\run7') + path.sep)) throw new Error('V2_DATA_DIR 必须副本');
}

const out = { meta: { script: 'scripts/today-align/verify-v2-r71-extras.mjs', label: LABEL, runId: RUN_ID, at: nowIso(), base: BASE, dataDir: DATA_DIR, authnDb: AUTHN_DB, codeDir: CODE_DIR }, e1: null, d7: null, d8: null, d9: null, d1: null, checks: [], notes: [] };
const checks = [];
function check(id, ok, detail) { checks.push({ id, ok: ok === true, detail }); console.log((ok === true ? 'PASS ' : 'FAIL ') + id + (detail ? ' — ' + JSON.stringify(detail).slice(0, 260) : '')); }
function trunc(v, n = 800) { if (v == null) return v; if (typeof v === 'string') return v.length > n ? v.slice(0, n) + '…' : v; if (Array.isArray(v)) return v.slice(0, 10).map((x) => trunc(x, n)); if (typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = trunc(x, n); return o; } return v; }
function strings(v, outArr = [], depth = 0) { if (depth > 8 || v == null) return outArr; if (typeof v === 'string') { if (v) outArr.push(v); } else if (Array.isArray(v)) for (const x of v) strings(x, outArr, depth + 1); else if (typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (typeof x === 'string') outArr.push(x); else strings(x, outArr, depth + 1); } return outArr; }
function splitArr(v) { return Array.isArray(v) ? v : []; }

const H = (w, extra = {}) => ({ cookie: w.cookie, 'x-tomorrow-owner': w.ownerId, origin: BASE, referer: BASE + '/tomorrow.html', 'x-requested-with': 'fetch', ...extra });
async function get(w, p) { try { const r = await fetch(BASE + p, { headers: H(w) }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* */ } return { status: r.status, json: j, text: t }; } catch (e) { return { status: 0, json: null, text: '', error: String(e && e.message || e) }; } }
async function post(w, p, b) { try { const r = await fetch(BASE + p, { method: 'POST', headers: H(w, { 'content-type': 'application/json' }), body: JSON.stringify(b) }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* */ } return { status: r.status, json: j, text: t }; } catch (e) { return { status: 0, json: null, text: '', error: String(e && e.message || e) }; } }
async function login(u, p) { const r = await fetch(BASE + '/api/tomorrow/authn/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, referer: BASE + '/user-login.html', 'x-requested-with': 'fetch' }, body: JSON.stringify({ username: u, password: p }) }); const t = await r.text(); const ck = r.headers.getSetCookie(); const m = /tomorrow_session=([^;]+)/.exec(ck.join('; ')); if (!m) throw new Error('login fail ' + r.status + ' ' + t.slice(0, 160)); const j = JSON.parse(t); return { username: u, password: p, cookie: 'tomorrow_session=' + m[1], ownerId: j.ownerId }; }
function dayKeyOf(ms, tz) { const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms)); const g = (t) => parts.find((p) => p.type === t).value; return g('year') + '-' + g('month') + '-' + g('day'); }

async function main() {
  assertSafe(); fs.mkdirSync(EVID_DIR, { recursive: true });
  const health = await fetch(BASE + '/api/health'); out.health = { status: health.status, snippet: (await health.text()).slice(0, 200) };
  const beta = await login('beta05', (process.env.BETA05_PASSWORD || ''));

  // ============ E1 env ============
  {
    const detail = await get(beta, '/api/health?detail=1');
    const dj = detail.json || {};
    const flags = dj.flags || {};
    let switches = {}; try { switches = JSON.parse(fs.readFileSync(path.join(CODE_DIR, 'scripts/ops/runtime-switches.json'), 'utf8')).switches || {}; } catch { /* ignore */ }
    const envScripts = fs.readdirSync(path.join(CODE_DIR, 'scripts/today-align')).filter((f) => /env|gate|switch|snapshot/i.test(f));
    const flat = {}; (function walk(v, pre, d) { if (!v || typeof v !== 'object' || d > 3) return; for (const [k, x] of Object.entries(v)) { if (x && typeof x === 'object' && !Array.isArray(x)) walk(x, pre + k + '.', d + 1); else if (typeof x === 'string' || typeof x === 'boolean' || typeof x === 'number') flat[pre + k] = x; } })(dj, '', 0);
    const want = { FEED_BATCHES: '1', CARD_SCHEMA_V2: '1', REAL_MODEL_ENABLED: '1', TOMORROW_MEMORY_AUTO_COMMIT: '1', TOMORROW_QUALITY_V1: '1', TOMORROW_CHAT_TOOL_LOOP: '1', TOMORROW_STORE_MESSAGES: 'dual', TOMORROW_STORE_USAGE: 'dual', TOMORROW_DELIVERY_OUTCOME_JOURNAL: '1', TOMORROW_EXTRACT_AUTO_APPLY: '1', TOMORROW_SIDE_MEMORY: '1', TOMORROW_CHAT_TASK_RULE: '1' };
    const normVal = (v) => (typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
    const observed = {};
    for (const k of Object.keys(want)) {
      // direct flags / flat keys / substring nested (envSnapshot etc.)
      let v = flags[k];
      if (v === undefined) v = flat[k];
      if (v === undefined) { const hit = Object.keys(flat).find((kk) => kk.endsWith('.' + k) || kk === k); if (hit) v = flat[hit]; }
      if (v === undefined) v = switches[k]; // fallback: runtime-switches 清单值（非实测）
      observed[k] = v === undefined ? null : normVal(v);
    }
    const missing = Object.keys(want).filter((k) => observed[k] === null);
    const matched = Object.keys(want).filter((k) => observed[k] !== null && observed[k] === want[k]);
    // 功能实测：feed/batches（E1 核心：FEED_BATCHES=1）→ 响应 {object:'feed-batches', batches:[{dayKey,label,items:[...]}]}
    const fb = await get(beta, '/api/tomorrow/feed/batches');
    const fbj = fb.json || {};
    const todaySH = dayKeyOf(Date.now(), 'Asia/Shanghai');
    const batches = splitArr(fbj.batches || []);
    const flatBatches = batches.length ? batches : [{ dayKey: fbj.dayKey, label: '', items: splitArr(fbj.items || []) }];
    const todayBatch = flatBatches.find((b) => b && b.dayKey === todaySH) || flatBatches[0] || null;
    const fbItems = (todayBatch && (todayBatch.items || todayBatch.cards)) || [];
    const first = fbItems[0] || null;
    const firstText = JSON.stringify(first || {});
    const feedR = await get(beta, '/api/tomorrow/feed');
    out.e1 = { healthDetailKeys: Object.keys(dj).slice(0, 30), flags, flatKeys: Object.keys(flat).slice(0, 40), want, observed, missing, matchedCount: matched.length, envScripts, runtimeSwitchesPresent: Object.keys(switches).length, feedBatches: { status: fb.status, dayKeys: flatBatches.map((b) => b && b.dayKey), todayBatchKey: todayBatch && todayBatch.dayKey, todayBatchLabel: todayBatch && todayBatch.label, count: fbItems.length, first: first ? { id: first.id || first.taskId || first.cardId || null, title: first.title || first.name || null, disposition: first.disposition || null } : null, matchesBag: /带豆包|task-mxni1e6k-bjt1/.test(firstText), firstTextHead: firstText.slice(0, 220), todaySH, code: fbj.code }, feed: { status: feedR.status, keys: feedR.json ? Object.keys(feedR.json).slice(0, 16) : [] } };
    const e1Ok = fb.status === 200 && fbItems.length >= 1 && /带豆包|task-mxni1e6k-bjt1/.test(firstText) && flags.FEED_BATCHES === true && flags.CARD_SCHEMA_V2 === true;
    out.e1.ok = e1Ok;
    check('e1.feed_batches_200_today_bag', e1Ok, { status: fb.status, todayBatchKey: todayBatch && todayBatch.dayKey, count: fbItems.length, first: out.e1.feedBatches.first });
    const envObservedOk = ['FEED_BATCHES', 'CARD_SCHEMA_V2'].every((k) => String(observed[k]) === want[k]);
    check('e1.key_flags_observed', envObservedOk, { flags, observed: { FEED_BATCHES: observed.FEED_BATCHES, CARD_SCHEMA_V2: observed.CARD_SCHEMA_V2 }, missing, matched: matched.length });
    out.notes.push('E1: 其它 env 键（' + missing.join(',') + '）无法从 /api/health?detail=1 观测；env 快照脚本=' + (envScripts.join(',') || '无') + '，以 A1/lead env-gate 输出为准');
  }

  // ============ D7 label ============
  {
    const xf = await get(beta, '/api/tomorrow/x9/feed');
    const fd = await get(beta, '/api/tomorrow/feed');
    const xj = xf.json || {}; const fj = fd.json || {};
    const xStrings = strings(xj); const fStrings = strings(fj);
    const respClaimX = xStrings.filter((s) => /按你的指示/.test(s)).slice(0, 4);
    const respClaimF = fStrings.filter((s) => /按你的指示/.test(s)).slice(0, 4);
    const pubFiles = ['public/js/tomorrow-chat.js', 'public/tomorrow.html', 'public/js/tomorrow-v4.js', 'public/js/tomorrow-today.js', 'public/js/tomorrow-misc.js'];
    const pubOcc = []; const honestOcc = [];
    for (const rel of pubFiles) {
      try {
        const src = fs.readFileSync(path.join(CODE_DIR, rel), 'utf8'); const lines = src.split(/\r?\n/);
        lines.forEach((l, i) => { if (/按你的指示/.test(l)) pubOcc.push({ file: rel, line: i + 1, text: l.trim().slice(0, 180) }); if (/AI 资讯|可在版块说明|当前主题|改主题/.test(l)) honestOcc.push({ file: rel, line: i + 1, text: l.trim().slice(0, 160) }); });
      } catch { /* */ }
    }
    const defaultAi = /AI|人工智能/i.test(String(xj.topic || '')) && String(xj.mode || '') === 'ai';
    const xh = xj.personalized; // 是否声称个性化
    out.d7 = { x9feed: { status: xf.status, prompt: trunc(xj.prompt, 120), topic: xj.topic, mode: xj.mode, personalized: xj.personalized, keywords: xj.keywords, postCount: (xj.posts || []).length, respClaim: respClaimX, labelFields: Object.fromEntries(Object.entries(xj).filter(([k]) => /label|note|desc|honest|topic|personalized|title/i.test(k))) }, feed: { status: fd.status, keys: Object.keys(fj), respClaim: respClaimF, personalized: fj.personalized, recipeStatus: fj.recipeStatus }, defaultAi, publicClaimOccurrences: pubOcc, honestLabelOccurrences: honestOcc.slice(0, 12) };
    const defaultClaimOcc = pubOcc.filter((o) => /按你的指示筛/.test(o.text) || /desc\s*:/.test(o.text) || /name\s*:\s*["']动态/.test(o.text));
    const honest = respClaimX.length === 0 && respClaimF.length === 0 && defaultClaimOcc.length === 0; // 默认 AI 资讯不得保留“按你的指示筛的资讯”菜单/desc 文案
    out.d7.defaultClaimOccurrences = defaultClaimOcc;
    out.d7.ok = honest;
    check('d7.default_ai_label_honest', honest, { defaultAi, x9personalized: xj.personalized, respClaim: [respClaimX.length, respClaimF.length], publicClaimOccurrences: pubOcc.length, defaultClaimOcc: defaultClaimOcc.length, sample: defaultClaimOcc.slice(0, 2) });
  }

  // ============ D8 atlas / hot / bundles ============
  {
    const eps = ['/api/tomorrow/atlas', '/api/tomorrow/patterns', '/api/tomorrow/risk-watch', '/api/tomorrow/layout', '/api/tomorrow/four-self'];
    const readings = {}; const leaks = [];
    // 人类可读文本（跳过 evidence/basis 机器字段）；内部字段泄漏看 statement/askUser/text/… 等文案
    const machineToken = /^(pendingCount|threshold|createdAt|disposition)$/;
    const humanInternalRe = /pendingCount|threshold|createdAt|disposition|当前时间|处置状态\s*[a-zA-Z_]+|创建于\s*\d{4}|阈值\s*\d/;
    // 页面实际渲染的是 muse/layers 等人类文案；warnings/evidence/patterns/counts/defaults 为机器字段（页面未直接渲染）
    const skipHumanKeys = /^(evidence|basis|basisJson|raw|debug|metrics|sourceFingerprints|warnings|counts|defaults|model|patterns|signals|diagnostics|confidence|confidencePolicy|advisoryPolicy|l4|modelReminders|modelMode|riskCounts|overflow)$/i;
    const humanStrings = (v, outArr = [], depth = 0) => { if (depth > 10 || v == null) return outArr; if (typeof v === 'string') { if (v) outArr.push(v); } else if (Array.isArray(v)) { for (const x of v) humanStrings(x, outArr, depth + 1); } else if (typeof v === 'object') { for (const [k, x] of Object.entries(v)) { if (skipHumanKeys.test(k)) continue; humanStrings(x, outArr, depth + 1); } } return outArr; };
    for (const p of eps) {
      const r = await get(beta, p); const ss = humanStrings(r.json || {});
      const hits = ss.filter((s) => !machineToken.test(s.trim()) && humanInternalRe.test(s)).slice(0, 8).map((s) => s.slice(0, 200));
      const allTok = [...new Set(strings(r.json || {}).filter((s) => /pendingCount|threshold|createdAt|disposition|当前时间/.test(s) && !machineToken.test(s.trim())))].slice(0, 8);
      readings[p] = { status: r.status, keys: r.json ? Object.keys(r.json).slice(0, 14) : [], humanStringCount: ss.length, internalLeaks: hits, tokenStringHits: allTok };
      for (const h of hits) leaks.push({ ep: p, text: h });
    }
    const hotR = await get(beta, '/api/tomorrow/insight/hot'); const hotJ = hotR.json || {};
    const hotItems = hotJ.items || [];
    const hotRows = hotItems.slice(0, 8).map((it) => ({ key: it.key, topic: it.topic || it.title || it.name || it.label || null, text: String(it.text || '').slice(0, 100), count: it.count }));
    // 主题名：有 topic 字段，或 text 里含「」/key，或 key 本身不是纯次数
    const hotHasTopic = hotItems.length > 0 && hotItems.every((it) => { const t = it.topic || it.title || it.name || it.label; const txt = String(it.text || ''); return (t && String(t).trim()) || (it.key && txt.includes(String(it.key))) || /「/.test(txt); });
    const metaWords = /被检索的记忆|并成一条|说法变过/;
    const hotMeta = strings(hotJ).filter((s) => metaWords.test(s)).slice(0, 4);
    const bun = await get(beta, '/api/tomorrow/insight/bundles'); const bj = bun.json || {};
    const bunMeta = strings(bj).filter((s) => metaWords.test(s)).slice(0, 4);
    const bunKeys = (bj.bundles || []).map((b) => b.key || b.topic);
    const hotSug = strings(bj).filter((s) => /并成一条|可以并|可以并成/.test(s));
    out.d8 = { readings, internalLeaks: leaks, hot: { status: hotR.status, count: hotItems.length, rows: hotRows, hasTopicName: hotHasTopic, metaHits: hotMeta }, bundles: { status: bun.status, count: (bj.bundles || []).length, keys: bunKeys, metaHits: bunMeta, suggestions: hotSug } };
    const d8ok = leaks.length === 0 && hotHasTopic && hotMeta.length === 0 && bunMeta.length === 0 && hotSug.length === 0;
    out.d8.ok = d8ok;
    check('d8.no_internal_fields_in_atlas', leaks.length === 0, { leaks: leaks.slice(0, 4), eps: Object.fromEntries(Object.entries(readings).map(([k, v]) => [k, v.internalLeaks.length])) });
    check('d8.insight_hot_topic_names_no_meta', hotHasTopic && hotMeta.length === 0 && bunMeta.length === 0 && hotSug.length === 0, { hotHasTopic, hotRows: hotRows.slice(0, 4), hotMeta, bunKeys, bunMeta, hotSug });
  }

  // ============ D9 U2 review count / preference not important / punctuation ============
  {
    const { provisionAccount } = await import(pathToFileURL(path.join(CODE_DIR, 'server/tomorrow/authn/index.js')).href);
    const E = { username: 'v2e-' + RUN_ID, password: 'V2e-' + randomBytes(12).toString('base64url') };
    const pr = await provisionAccount(E, { env: { TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: AUTHN_DB } }); if (!pr.ok) throw new Error('provision E failed: ' + JSON.stringify(pr));
    const e = await login(E.username, E.password);
    const prefs = [{ t: 'preference', text: '我喜欢喝热美式' }, { t: 'commitment', text: '明天下午要交季度方案给王总' }, { t: 'event', text: '我下周三要带豆包去宠物医院复查' }];
    const fk = [];
    for (const p of prefs) { const r = await post(e, '/api/tomorrow/memory', { text: p.text, scope: 'global', type: 'fact', source: 'v2-injection', subject: 'self', certainty: 'stated' }); fk.push({ text: p.text, status: r.status, factId: r.json && r.json.fact && r.json.fact.factId, factKind: r.json && r.json.fact && r.json.fact.factKind }); }
    const tick = await post(e, '/api/tomorrow/proactive/tick', {});
    await sleep(700);
    const inbox = await get(e, '/api/tomorrow/proactive/inbox'); const ij = inbox.json || {};
    const inboxTexts = (ij.items || []).map((x) => String(x.text || ''));
    const prefInInbox = inboxTexts.some((s) => /美式|咖啡|喝热/.test(s));
    const planInInbox = inboxTexts.some((s) => /季度方案|方案|产品评审|豆包/.test(s));
    const mem = await get(e, '/api/tomorrow/memory?scope=global');
    const memItems = (mem.json && (mem.json.items || mem.json.facts)) || [];
    const stats = await get(e, '/api/tomorrow/stats/weekly'); const sj = stats.json || {};
    // 递归找 memoryAdded / memoriesAdded
    let added = null; (function walk(v, pre, d) { if (added !== null || !v || typeof v !== 'object' || d > 5) return; for (const [k, x] of Object.entries(v)) { if (/^(memoryAdded|memoriesAdded|memoryAdd|memoryNew)$/i.test(k)) { added = { path: pre + k, value: typeof x === 'object' ? x : { count: x } }; return; } walk(x, pre + k + '.', d + 1); } })(sj, '', 0);
    const addedCount = added ? (typeof added.value.count === 'number' ? added.value.count : (typeof added.value.total === 'number' ? added.value.total : null)) : null;
    out.d9 = { account: { username: E.username, ownerId: e.ownerId }, facts: fk, tick: { status: tick.status, queued: tick.json && tick.json.queued }, inbox: { count: ij.count, items: (ij.items || []).map((x) => String(x.text || '').slice(0, 100)), prefInInbox, planInInbox }, memoryCount: memItems.length, memoryItems: memItems.map((x) => ({ text: String(x.text || '').slice(0, 40), factKind: x.factKind })), stats: { status: stats.status, memoryAdded: added, addedCount } };
    check('d9.preference_not_in_important', !prefInInbox, { prefInInbox, inbox: out.d9.inbox.items.slice(0, 4), planInInbox });
    check('d9.review_memory_added_matches_memory', addedCount !== null && addedCount === memItems.length, { addedCount, memoryCount: memItems.length, memoryAdded: added });
    // punctuation: 扫 E 的 proactive + beta 各读口
    const readEp = ['/api/tomorrow/briefs', '/api/tomorrow/tck/today', '/api/tomorrow/proactive/inbox', '/api/tomorrow/insight/hot', '/api/tomorrow/insights', '/api/tomorrow/insight/candidates', '/api/tomorrow/suggestions', '/api/tomorrow/x9/ideas', '/api/tomorrow/x9', '/api/tomorrow/notifications?limit=100'];
    const badPunc = [];
    for (const p of readEp) { const r = await get(beta, p); for (const s of strings(r.json || {})) { const m = s.match(/。，|，。|。、|，、/); if (m) badPunc.push({ ep: p, text: s.slice(0, 120) }); } }
    for (const s of [...inboxTexts, ...out.d9.inbox.items]) { if (/。，|，。|。、|，、/.test(s)) badPunc.push({ ep: 'E/proactive', text: String(s).slice(0, 120) }); }
    out.d9.badPunc = badPunc.slice(0, 8);
    check('d9.no_double_punctuation', badPunc.length === 0, { count: badPunc.length, sample: badPunc.slice(0, 4) });
  }

  // ============ D1 coverage conditional review ============
  {
    const covOut = path.join(EVID_DIR, 'coverage-r71.json'); const covMd = path.join(EVID_DIR, 'coverage-r71.md');
    const r = spawnSync(process.execPath, [path.join(CODE_DIR, 'scripts/today-align/coverage-scan.mjs'), '--data', COV_DATA_DIR, '--out', covOut, '--md', covMd], { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' }, timeout: 180000 });
    let rep = null; try { rep = JSON.parse(fs.readFileSync(covOut, 'utf8')); } catch { /* */ }
    const codeFiles = ['server/tomorrow/application/workOverview.js', 'scripts/today-align/coverage-scan.mjs'];
    const markers = {};
    for (const rel of codeFiles) { try { const src = fs.readFileSync(path.join(CODE_DIR, rel), 'utf8'); markers[rel] = { workRefs: (src.match(/workRefs/g) || []).length, legacy: (src.match(/legacy/g) || []).length, informational: (src.match(/informational|infoOnly|informationalOnly|gateRequired:\s*false/gi) || []).length, archived: (src.match(/archiv/gi) || []).length, workReferenced: (src.match(/workReferenced|referencedFacts|workRefFacts|workRefsRequired|requiredWorkRefs/gi) || []).length }; } catch { /* */ } }
    // 独立重算：facts 中被 task.memoryRefs / artifact sources / sections.sourceRefs / fact.taskId 引用的保留事实
    let independent = null;
    try {
      const mem = JSON.parse(fs.readFileSync(path.join(COV_DATA_DIR, 'memory.json'), 'utf8'));
      const wa = JSON.parse(fs.readFileSync(path.join(COV_DATA_DIR, 'work-artifacts.json'), 'utf8'));
      const facts = mem.facts || []; const factIds = new Set(facts.map((f) => f.factId));
      const archivedIds = new Set((mem.archive || []).map((a) => a.factId || a.id).filter(Boolean));
      const db = new DatabaseSync(path.join(COV_DATA_DIR, 'app.sqlite'), { readOnly: true });
      const tasks = db.prepare('select id, name, owner_id, disposition, result_json from tasks').all(); db.close();
      const taskRef = new Set(); let taskWithRefs = 0;
      const incomingByFact = new Map(); // factId -> Set(referrer id)
      const addIncoming = (fid, refId) => { if (!fid || !refId) return; let s = incomingByFact.get(fid); if (!s) { s = new Set(); incomingByFact.set(fid, s); } s.add(String(refId)); };
      for (const t of tasks) { try { const rr = t.result_json ? JSON.parse(t.result_json) : null; const refs = (rr && (rr.memoryRefs || rr.memoryLinks || [])) || []; if (refs.length) taskWithRefs++; for (const x of refs) { const id = typeof x === 'string' ? x : (x.factId || x.id); if (id && factIds.has(id)) { taskRef.add(id); addIncoming(id, t.id); } } } catch { /* */ } }
      const artRef = new Set();
      for (const a of (wa.items || [])) { const ah = a.hash || a.id; for (const s of (a.sources || [])) { if (/memory|fact/i.test(String(s.type || s.kind || ''))) { const id = s.factId || s.id; if (id && factIds.has(id)) { artRef.add(id); addIncoming(id, ah); } } } for (const sec of (a.sections || [])) for (const sr of (sec.sourceRefs || [])) if (typeof sr === 'string' && factIds.has(sr)) { artRef.add(sr); addIncoming(sr, ah); } }
      const taskIdFacts = facts.filter((f) => f.taskId).map((f) => f.factId);
      for (const f of facts) if (f.taskId) addIncoming(f.factId, f.taskId);
      const referencedAll = new Set([...taskRef, ...artRef, ...taskIdFacts]);
      const referencedRetained = [...referencedAll].filter((id) => !archivedIds.has(id));
      const retainedFacts = facts.filter((f) => !archivedIds.has(f.factId));
      const workRefIdOf = (r) => { if (typeof r === 'string') return r; if (r && typeof r === 'object') return String(r.id || r.taskId || r.artifactId || r.projectId || r.refId || ''); return ''; };
      const storedIdsOf = (f) => [...((f.anchors && Array.isArray(f.anchors.workRefs)) ? f.anchors.workRefs : []), ...(Array.isArray(f.workRefs) ? f.workRefs : [])].map(workRefIdOf).filter(Boolean);
      const workRefFacts = facts.filter((f) => storedIdsOf(f).length > 0);
      const workRefSet = new Set(workRefFacts.map((f) => f.factId));
      const notReferencedWithWorkRef = workRefFacts.filter((f) => !referencedAll.has(f.factId)).map((f) => ({ factId: f.factId, text: String(f.text || '').slice(0, 40) }));
      const referencedNoWorkRef = referencedRetained.filter((id) => !workRefSet.has(id));
      // 反向 workRefs 是否真的对应引用它的工作对象（防“有 workRef 就过”的错配/灌水）
      let matchedReferenced = 0; const mismatchSamples = [];
      for (const id of referencedRetained) {
        const f = facts.find((x) => x.factId === id); const inc = incomingByFact.get(id) || new Set(); const stored = storedIdsOf(f || {});
        if (stored.some((sid) => inc.has(sid))) matchedReferenced++; else if (stored.length) mismatchSamples.push({ factId: id, stored: stored.slice(0, 3), incoming: [...inc].slice(0, 3), text: String(f && f.text || '').slice(0, 36) });
      }
      independent = { factsTotal: facts.length, archivedFacts: archivedIds.size, retainedFacts: retainedFacts.length, tasks: tasks.length, taskWithRefs, taskRefFacts: taskRef.size, artRefFacts: artRef.size, taskIdFacts: taskIdFacts.length, referencedAll: referencedAll.size, referencedRetained: referencedRetained.length, workRefFacts: workRefFacts.length, notReferencedWithWorkRef: notReferencedWithWorkRef.slice(0, 8), referencedNoWorkRefCount: referencedNoWorkRef.length, referencedNoWorkRefSample: referencedNoWorkRef.slice(0, 8), workRefMismatchCount: mismatchSamples.length, workRefMismatchSample: mismatchSamples.slice(0, 5), matchedReferenced };
    } catch (e) { independent = { error: String(e && e.message || e) }; }
    const cov = rep && rep.coverage || {}; const gate = rep && rep.gate || {};
    const edges = (rep && rep.edges) || [];
    const reqEdges = edges.filter((x) => x.gateRequired !== false).map((x) => ({ domain: x.domain, edge: x.edge, total: x.total, covered: x.covered, coverage: x.coverage, gateRequired: x.gateRequired !== false, note: trunc(x.note || '', 100) }));
    const factWorkEdge = edges.find((x) => /workRef/i.test(String(x.edge || x.name || '')));
    out.d1 = { exitCode: r.status, gate: { pass: gate.pass === true, failing: gate.failing || [] }, coverage: cov, requiredEdges: reqEdges, failedEdges: reqEdges.filter((e) => e.covered !== e.total), factWorkEdge: factWorkEdge ? { edge: factWorkEdge.edge, total: factWorkEdge.total, covered: factWorkEdge.covered, gateRequired: factWorkEdge.gateRequired, note: trunc(factWorkEdge.note || '', 200) } : null, domainsSummary: rep ? Object.fromEntries(Object.entries(rep.domains || {}).map(([k, v]) => [k, { total: v.total, ownerOrphan: v.ownerOrphan, sourceOrphan: v.sourceOrphan, legacy: v.legacy, explicit: v.basis && v.basis.explicit, derived: v.basis && v.basis.derived }])) : null, gapsTop: rep && rep.gaps ? rep.gaps.top.slice(0, 6) : null, markers, independent, stderr: (r.stderr || '').slice(-300) };
    const covOk = !!(rep && gate.pass === true && cov.ownerOrphan === 0 && cov.sourceOrphan === 0 && cov.crossOwner === 0 && (cov.requiredEdgeCoverage === 1 || (cov.requiredEdgeCoverage != null && Number(cov.requiredEdgeCoverage) >= 1)));
    check('d1.coverage_gate_pass_zero_orphans_100pct', covOk, { gate: gate.pass, failing: gate.failing, ownerOrphan: cov.ownerOrphan, sourceOrphan: cov.sourceOrphan, crossOwner: cov.crossOwner, requiredEdgeCoverage: cov.requiredEdgeCoverage, requiredEdges: cov.requiredEdges, failedEdges: out.d1.failedEdges.slice(0, 4) });
    // 非放水：workRefs 只对工作引用事实；独立重算应与 edge total 接近；legacy 单列
    let nonLoophole = null;
    if (independent && !independent.error && factWorkEdge) {
      const edgeTotal = Number(factWorkEdge.total) || 0;
      const expRef = independent.referencedRetained;
      const notAll = !(edgeTotal >= independent.retainedFacts && independent.retainedFacts > expRef + 5);
      const coversRef = edgeTotal >= expRef - 2 && edgeTotal <= expRef + 5; // 允许条件略微不同（如含 ownerless/其他引用）但不应要求全部
      const noFabrication = independent.notReferencedWithWorkRef.length === 0 || (independent.workRefFacts > 0 && independent.notReferencedWithWorkRef.length <= Math.max(2, Math.round(independent.workRefFacts * 0.25)));
      const legacyListed = (Number((rep.domains && rep.domains.facts && rep.domains.facts.legacy) || 0) > 0) || Number(cov.legacy || 0) > 0;
      const referencedAllHaveWorkRef = independent.referencedNoWorkRefCount === 0;
      const noMismatch = independent.workRefMismatchCount === 0;
      nonLoophole = { edgeTotal, retainedFacts: independent.retainedFacts, referencedRetained: expRef, notAll, coversRef, noFabrication, legacyListed, workRefFacts: independent.workRefFacts, notReferencedWithWorkRef: independent.notReferencedWithWorkRef.length, referencedNoWorkRefCount: independent.referencedNoWorkRefCount, workRefMismatchCount: independent.workRefMismatchCount, matchedReferenced: independent.matchedReferenced, referencedAllHaveWorkRef, noMismatch };
    }
    out.d1.nonLoophole = nonLoophole;
    const nlOk = !!(nonLoophole && nonLoophole.coversRef && nonLoophole.noFabrication && nonLoophole.legacyListed && nonLoophole.referencedAllHaveWorkRef && nonLoophole.noMismatch);
    check('d1.conditional_not_a_loophole', nlOk, nonLoophole || { note: 'independent recount unavailable' });
  }

  out.checks = checks;
  out.pass = checks.every((c) => c.ok);
  fs.writeFileSync(path.join(EVID_DIR, 'extras.json'), JSON.stringify(out, null, 1));
  fs.writeFileSync(path.join(OUT_DIR, LABEL + '-extras-checks.json'), JSON.stringify({ at: nowIso(), pass: out.pass, checks, e1: { ok: out.e1 && out.e1.ok, feedBatches: out.e1 && out.e1.feedBatches, observed: out.e1 && out.e1.observed }, d7: out.d7 && { ok: out.d7.ok, x9: out.d7.x9feed && { topic: out.d7.x9feed.topic, mode: out.d7.x9feed.mode, personalized: out.d7.x9feed.personalized }, publicOcc: out.d7.publicClaimOccurrences && out.d7.publicClaimOccurrences.length }, d8: out.d8 && { ok: out.d8.ok, leaks: out.d8.internalLeaks, hotRows: out.d8.hot && out.d8.hot.rows }, d9: out.d9 && { prefInInbox: out.d9.inbox && out.d9.inbox.prefInInbox, addedCount: out.d9.stats && out.d9.stats.addedCount, memoryCount: out.d9.memoryCount, badPunc: out.d9.badPunc }, d1: out.d1 && { gate: out.d1.gate, coverage: out.d1.coverage, factWorkEdge: out.d1.factWorkEdge, independent: out.d1.independent, nonLoophole: out.d1.nonLoophole } }, null, 1));
  console.log('\nDONE R7.1 extras: pass=' + out.pass + ' checks=' + checks.filter((c) => c.ok).length + '/' + checks.length + ' → ' + path.join(EVID_DIR, 'extras.json'));
  if (!out.pass) process.exitCode = 1;
}
try { await main(); } catch (e) { console.error('FATAL', (e && e.stack) || e); out.fatal = String((e && e.stack) || e); out.checks = checks; out.pass = false; try { fs.mkdirSync(EVID_DIR, { recursive: true }); fs.writeFileSync(path.join(EVID_DIR, 'extras.json'), JSON.stringify(out, null, 1)); } catch { /* */ } process.exitCode = 1; }
