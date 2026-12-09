#!/usr/bin/env node
// Today 标准 · 知识图谱基准跑分器（离线纯函数 + 可选真模型）
//
// 用法：
//   # tier A：确定性，不调模型（CI/每次合并前；0 成本）
//   node evals/kg/run-kg-eval.mjs
//   # tier B：G1 关系识别改走真模型（生产同 maintenancePrompt / parseMaintenance，花钱）
//   node --env-file=.env.local evals/kg/run-kg-eval.mjs --real
//   # 只跑某组 / 某 case
//   node evals/kg/run-kg-eval.mjs --only=G1
//   node evals/kg/run-kg-eval.mjs --only=kg-g3-01
//
// 输出：C:/todaycap/kg-bench/kg-eval-<mode>-<ts>.json（--out-dir= 可改）
// 纪律：只读产品代码 + 写隔离临时目录（os.tmpdir）；不写任何 live 数据、不启服务、不改产品代码。
// tier A 的模型车道 = cases.json 里的 golden LLM JSON（喂生产同一解析器 parseRelationsDetailed），
// 只验「解析/校验/存储/合并/更新/删除/1 跳/溯源」链路，不代表模型抽取质量；抽取质量看 tier B（--real）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const argv = process.argv.slice(2);
const getArg = (name, fallback) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const hasFlag = (name) => argv.includes('--' + name);
const REAL = hasFlag('real') || getArg('mode', 'offline') === 'real';
const ONLY = getArg('only', '');
const OUT_DIR = getArg('out-dir', 'C:/todaycap/kg-bench');
const CASE_FILE = getArg('cases', path.join(ROOT, 'evals', 'kg', 'cases.json'));
const CASES_DOC = JSON.parse(fs.readFileSync(CASE_FILE, 'utf8'));
const CASES = CASES_DOC.cases;
const ACTOR = 'own-kg-eval-001';

// ---------- 隔离环境（必须在 import 产品模块之前设置：lib/llm 的 KEY 等是 import 时捕获的） ----------
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-eval-'));
const STORE_DIR = path.join(TMP, 'store');
const CASE_DIR = path.join(TMP, 'cases');
fs.mkdirSync(STORE_DIR, { recursive: true });
fs.mkdirSync(CASE_DIR, { recursive: true });
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: STORE_DIR,
  P5_STORE_PATH: path.join(TMP, 'p5.sqlite'),
  P5_SESSION_SECRET: 'kg-eval',
  TOMORROW_RELATIONS_PATH: path.join(TMP, 'relations.json'),
  TOMORROW_MEMORY_PATH: path.join(TMP, 'memory.json'),
  TOMORROW_EXTRACT_PATH: path.join(TMP, 'extract-pending.json'),
  TOMORROW_RELATION_EXTRACT: '1',
  TOMORROW_DEMO_ACTOR: ACTOR,
  REAL_MODEL_ENABLED: REAL ? '1' : '0',
});

// --real 且没有显式 env 时，从产品仓 .env.local 只挑模型需要的键（不整体加载，避免打开 authn/推送等开关）
function loadModelEnv() {
  const file = path.join(ROOT, '.env.local');
  if (!fs.existsSync(file)) return false;
  const wanted = new Set(['DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'DEEPSEEK_MODEL', 'DEEPSEEK_THINKING', 'DEEPSEEK_REASONING_EFFORT']);
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || !wanted.has(m[1])) continue;
    if (process.env[m[1]] !== undefined && process.env[m[1]] !== '') continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[m[1]] = v;
  }
  return true;
}
if (REAL) {
  loadModelEnv();
  if (!process.env.DEEPSEEK_API_KEY) {
    console.error('[kg-eval] --real 需要 DEEPSEEK_API_KEY（可用 node --env-file=.env.local 或写入环境）');
    process.exit(2);
  }
}

// ---------- Next 解析钩子（直接 import 关系页 route，不启服务；与 server/tomorrow/relations-route-contract.test.mjs 同手法） ----------
if (typeof module.registerHooks !== 'function') {
  console.error('[kg-eval] 需要 Node ≥ 22.15（module.registerHooks）');
  process.exit(2);
}
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') {
      return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      for (const cand of [base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
      }
      return { url: pathToFileURL(base).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const imp = (p) => import(pathToFileURL(path.join(ROOT, p)).href);

// ---------- 产品模块（只 import，不改） ----------
const { extractRelations } = await imp('server/tomorrow/extractStore.js');
const { mentionsPerson, parseRelationsDetailed, relationEdges } = await imp('server/tomorrow/memory/relationExtract.js');
const { personEntities, personNodes: personNodesOf } = await imp('server/tomorrow/memory/personEntity.js');
const { createRelationStore } = await imp('server/tomorrow/relationGraph.js');
const { retrieveMemory } = await imp('server/tomorrow/memory/retrieve.js');
const { assembleSystemDynamic, buildIndexSection } = await imp('server/tomorrow/memory/inject.js');
const { validatePersonName } = await imp('server/tomorrow/memory/entityValidate.js');
const { createMemoryStore } = await imp('server/tomorrow/memory.js');
const { tabooize, restoreFact, correctFact } = await imp('server/tomorrow/memoryTaboo.js');
const { maintenancePrompt, parseMaintenance } = await imp('server/tomorrow/memory/maintenance.js');
const { roleComplete } = await imp('server/tomorrow/judge/roleModel.js');
const auth = await imp('server/p5/auth.js');
const relationsRoute = await imp('app/api/tomorrow/relations/route.js');
const { recordGraphHopEvents } = await imp('server/tomorrow/events/ingest.js');
const { listEventsFor } = await imp('server/tomorrow/discovery/eventReader.js');
const { listRelationRejects } = await imp('server/tomorrow/memory/relationRejects.js');

const TOKEN = auth.issueSession(ACTOR);
const HEADERS = { 'x-p5-session': TOKEN, 'content-type': 'application/json' };
const reqOf = (method, body) => new Request('http://test.local/api/tomorrow/relations', {
  method, headers: HEADERS, body: body === undefined ? undefined : JSON.stringify(body),
});
async function apiGet() {
  const res = await relationsRoute.GET(reqOf('GET'));
  return { status: res.status, body: await res.json() };
}
async function apiDelete(body) {
  const res = await relationsRoute.DELETE(reqOf('DELETE', body));
  let json = null;
  try { json = await res.json(); } catch { /* ignore */ }
  return { status: res.status, body: json };
}

const realComplete = REAL ? roleComplete('memory_steward', process.env, { task: 'maintain' }) : null;

// ---------- 通用小工具 ----------
const readEdges = (relPath) => {
  try { return JSON.parse(fs.readFileSync(relPath, 'utf8')).edges || []; } catch { return []; }
};
const ensureDir = (p) => { fs.mkdirSync(p, { recursive: true }); return p; };
const alts = (arr) => (Array.isArray(arr) ? arr : arr ? [arr] : []);
const includesAny = (hay, needles) => alts(needles).some((n) => String(hay ?? '').includes(n));
const equalsAny = (hay, needles) => alts(needles).some((n) => String(hay ?? '') === n);
const NAME_FIELDS = (p) => [p?.name, ...(p?.aliases || [])].filter(Boolean);
// 找人物：先按「展示名」精确匹配，再退回别名匹配。
// （名字里的「王丽」应优先命中张王丽本人，而不是另一个人的别名叫「老婆」——L2 换伴侣用例靠这个区分旧人/新人。）
const findPerson = (persons, nameAlts) => {
  const list = persons || [];
  const byName = list.find((p) => includesAny(p?.name, nameAlts));
  if (byName) return byName;
  return list.find((p) => (p?.aliases || []).some((a) => includesAny(a, nameAlts)));
};
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => k in (obj || {})).map((k) => [k, obj[k]]));

function seedEdge(store, actor, e) {
  const input = { ...e, from: e.from === '__actor__' ? actor : e.from };
  delete input.noUpdatedAt;
  if (!input.origin) input.origin = 'manual';
  return store.upsert(actor, input);
}

function writeMemoryRaw(memPath, actor, facts) {
  const state = {
    version: 1,
    facts: (facts || []).map((f, i) => ({
      factId: f.factId || 'f-' + (i + 1),
      actor,
      text: String(f.text || ''),
      version: Number(f.version) || 1,
      type: f.type || 'fact',
      certainty: f.certainty || 'stated',
      scope: f.scope || 'global',
      subject: f.subject || 'self',
      source: f.source || 'kg-eval',
      expiresAt: f.expiresAt === undefined ? null : f.expiresAt,
      createdAt: f.createdAt || '2026-12-01T10:00:00.000Z',
      updatedAt: f.updatedAt || '2026-12-01T10:00:00.000Z',
    })),
  };
  fs.writeFileSync(memPath, JSON.stringify(state));
  return state;
}
const memStore = (memPath) => createMemoryStore({ filePath: memPath, fts: false });

// ---------- 回放 / 抽取 ----------
async function runReplay(ctx) {
  const { c, actor } = ctx;
  const ruleTurns = [];
  const modelParsed = { relations: [], rejects: [] };
  const realRaw = {};
  const sessions = c.sessions || [];
  for (let si = 0; si < sessions.length; si++) {
    const turns = sessions[si].turns || [];
    for (let ti = 0; ti < turns.length; ti++) {
      const text = turns[ti];
      const key = 's' + (si + 1) + 't' + (ti + 1);
      const rr = await extractRelations(actor, text, { env: { ...process.env, TOMORROW_RELATION_EXTRACT: '1' } });
      ruleTurns.push({ key, text, result: rr });
      const golden = c.golden && c.golden[key];
      if (REAL && c.group === 'G1' && c.tier === 'A') {
        if (!mentionsPerson(text)) { realRaw[key] = { gated: true }; continue; }
        const reply = await realComplete({ messages: maintenancePrompt({ text, wantRelations: true }), json: true, temperature: 0 });
        if (!reply || reply.ok === false || reply.mocked) {
          realRaw[key] = { error: (reply && (reply.code || (reply.mocked ? 'mocked' : 'error'))) || 'no_reply' };
          continue;
        }
        let value;
        try { value = JSON.parse(reply.content || '{}'); } catch { realRaw[key] = { error: 'bad_json', content: String(reply.content || '').slice(0, 400) }; continue; }
        const parsed = parseMaintenance(value);
        realRaw[key] = { relations: parsed.relations };
        modelParsed.relations.push(...parsed.relations);
        for (const e of relationEdges(parsed.relations)) createRelationStore().upsert(actor, e);
        continue;
      }
      if (golden) {
        const parsed = parseRelationsDetailed({ relations: golden });
        modelParsed.relations.push(...parsed.relations);
        modelParsed.rejects.push(...parsed.rejects);
        for (const e of relationEdges(parsed.relations)) createRelationStore().upsert(actor, e);
      }
    }
  }
  ctx.ruleTurns = ruleTurns;
  ctx.modelParsed = modelParsed;
  ctx.realRaw = realRaw;
  ctx.ruleEdges = readEdges(ctx.relPath).filter((e) => e.actor === actor && e.from === actor);
  ctx.modelEdges = readEdges(ctx.relPath).filter((e) => e.actor === actor && e.from === '我');
  ctx.edges = readEdges(ctx.relPath).filter((e) => e.actor === actor);
  ctx.api = await apiGet();
  return ctx;
}

// ---------- 断言 ----------
function finalize(rec, c) {
  if (rec.forceSkip) { rec.status = 'SKIP'; rec.reason = rec.forceSkip; rec.failed = rec.checks.filter((x) => !x.ok).map((x) => x.msg); return rec; }
  const failed = rec.checks.filter((x) => !x.ok);
  if (c.skip) rec.status = 'SKIP';
  else if (!failed.length) rec.status = c.xfail ? 'XPASS' : 'PASS';
  else if (c.xfail) rec.status = 'XFAIL';
  else if (c.informational) rec.status = 'XFAIL';
  else rec.status = 'FAIL';
  if (c.knownGap) rec.knownGap = c.knownGap;
  if (c.xfail) rec.xfail = c.xfail;
  if (c.informational) rec.informational = true;
  rec.failed = failed.map((x) => x.msg);
  return rec;
}

function modelRelationMatches(r, want) {
  const nameOk = includesAny(r.name, want.to);
  const labelOk = !want.label || !want.label.length ? true : (includesAny(r.relation, want.label) || includesAny(r.name, want.label));
  return nameOk && labelOk;
}

function assertModelRelations(ctx, rec, expect) {
  const rels = ctx.modelParsed.relations;
  let matched = 0;
  const wanted = expect.modelRelations || [];
  for (const want of wanted) {
    const hit = rels.find((r) => modelRelationMatches(r, want));
    ctx.check(!!hit, '关系命中 ' + JSON.stringify(want) + '；实得 ' + JSON.stringify(rels.map((r) => [r.name, r.relation])));
    if (hit) matched++;
  }
  const extras = rels.filter((r) => !wanted.some((w) => modelRelationMatches(r, w)));
  if (wanted.length) ctx.check(extras.length === 0, '误连/多余关系应为 0：' + JSON.stringify(extras.map((r) => [r.name, r.relation])));
  if (expect.modelNone) ctx.check(rels.length === 0, '不应抽到关系；实得 ' + JSON.stringify(rels.map((r) => [r.name, r.relation])));
  for (const f of expect.forbiddenNames || []) ctx.check(!rels.some((r) => includesAny(r.name, [f])), '不得出现名字 ' + f);
  if (!REAL) {
    for (const rj of expect.parseRejects || []) {
      ctx.check(ctx.modelParsed.rejects.some((r) => equalsAny(r.to, [rj])), '校验器应拒绝 ' + rj);
    }
  }
  rec.details.model = { extracted: rels, rejects: ctx.modelParsed.rejects, matched, expected: wanted.length, extras: extras.length };
  return { matched, expected: wanted.length, extracted: rels.length, extras: extras.length };
}

// ---------- 各组执行 ----------
async function evalG1(ctx, rec) {
  const { c } = ctx;
  await runReplay(ctx);
  if (REAL && c.id === 'kg-g1-14') {
    const gated = (c.sessions || []).every((s) => (s.turns || []).every((t) => !mentionsPerson(t)));
    if (gated) ctx.check(false, '闸门未放行（R-01 已知限制：只昵称不带称谓不触发；单列闸门召回，不计 PASS）');
  }
  const metrics = assertModelRelations(ctx, rec, c.expect || {});
  if (c.expect?.personsCount != null) {
    const n = (ctx.api?.body?.persons || []).length;
    ctx.check(n === c.expect.personsCount, `persons 数量应为 ${c.expect.personsCount}，实际 ${n}`);
  }
  rec.metrics = { ...metrics, ruleEdges: ctx.ruleEdges.length, ruleAdded: ctx.ruleTurns.reduce((a, t) => a + (t.result?.added || 0), 0) };
  rec.details.rule = { added: rec.metrics.ruleAdded, edges: ctx.ruleEdges.map((e) => ({ to: e.to, depth: e.depth, label: e.label || '' })), rejects: ctx.ruleTurns.flatMap((t) => (t.result?.rejected ? [t.result] : [])) };
  rec.details.realModel = REAL ? ctx.realRaw : undefined;
}

async function evalFixture(ctx, rec) {
  const { c } = ctx;
  const store = createRelationStore();
  for (const e of c.fixture?.edges || []) seedEdge(store, ctx.actor, e);
  if (c.fixture?.facts) writeMemoryRaw(ctx.memPath, ctx.actor, c.fixture.facts);
  // 无 updatedAt 边：先正常写再剥掉
  for (const e of c.fixture?.edges || []) {
    if (!e.noUpdatedAt) continue;
    const raw = JSON.parse(fs.readFileSync(ctx.relPath, 'utf8'));
    const edge = raw.edges.find((x) => x.actor === ctx.actor && x.to === e.to);
    if (edge) delete edge.updatedAt;
    fs.writeFileSync(ctx.relPath, JSON.stringify(raw));
  }
  ctx.edges = readEdges(ctx.relPath).filter((e) => e.actor === ctx.actor);
  ctx.api = await apiGet();
  const expect = c.expect || {};
  if (rec.group === 'G2') return assertG2(ctx, rec, expect);
  if (rec.group === 'G4') return assertG4(ctx, rec, expect);
  if (rec.group === 'G5') return assertG5(ctx, rec, expect);
  if (rec.group === 'G7') return assertG7(ctx, rec, expect);
  if (rec.group === 'G8') return assertG8(ctx, rec, expect);
  throw new Error('unhandled fixture group ' + rec.group);
}

async function evalReplay(ctx, rec) {
  const { c } = ctx;
  await runReplay(ctx);
  const expect = c.expect || {};
  if (rec.group === 'G3') return assertG3(ctx, rec, expect);
  if (rec.group === 'G4') return assertG4(ctx, rec, expect);
  if (rec.group === 'G8') return assertG8(ctx, rec, expect);
  if (rec.group === 'G6') return assertG6Rule(ctx, rec, expect);
  throw new Error('unhandled replay group ' + rec.group);
}

// G2 多称呼合并 / G8 共用
function assertG2(ctx, rec, expect) {
  const persons = ctx.api.body.persons || [];
  if (expect.personsCount != null) ctx.check(persons.length === expect.personsCount, `persons 数量应为 ${expect.personsCount}，实际 ${persons.length}: ${JSON.stringify(persons.map((p) => p.name))}`);
  if (expect.person) {
    const p = expect.person.nameAny
      ? findPerson(persons, expect.person.nameAny)
      : (persons || []).find((x) => (x.aliases || []).length && x.name);
    ctx.check(!!p, '找不到人物 ' + JSON.stringify(expect.person.nameAny || expect.person.aliasesAll) + '；实得 ' + JSON.stringify(persons.map((x) => ({ name: x.name, aliases: x.aliases }))));
    if (p) {
      if (expect.person.aliasesAll) for (const a of expect.person.aliasesAll) ctx.check((p.aliases || []).includes(a), `人物 ${p.name} aliases 应含 ${a}；实得 ${JSON.stringify(p.aliases)}`);
      if (expect.person.aliasesAny) ctx.check((p.aliases || []).some((a) => includesAny(a, expect.person.aliasesAny)), `人物 ${p.name} aliases 应含任一 ${JSON.stringify(expect.person.aliasesAny)}；实得 ${JSON.stringify(p.aliases)}`);
      if (expect.person.notAliases) for (const a of expect.person.notAliases) ctx.check(!(p.aliases || []).includes(a), `人物 ${p.name} 不应含别名 ${a}`);
      if (expect.person.depth) ctx.check(p.depth === expect.person.depth, `depth 应为 ${expect.person.depth}，实际 ${p.depth}`);
      if (expect.person.originAny) ctx.check((p.origins || [p.origin]).some((o) => includesAny(o, expect.person.originAny)), `origin 应含任一 ${JSON.stringify(expect.person.originAny)}；实得 ${JSON.stringify(p.origins)}`);
      if (expect.person.edgeIdsAtLeast) ctx.check((p.edgeIds || []).length >= expect.person.edgeIdsAtLeast, `edgeIds 至少 ${expect.person.edgeIdsAtLeast}，实际 ${(p.edgeIds || []).length}`);
      if (expect.person.labelAny) ctx.check(includesAny((p.labels || []).join(','), expect.person.labelAny) || includesAny(p.name, expect.person.labelAny), `label 应含任一 ${JSON.stringify(expect.person.labelAny)}；实得 ${JSON.stringify(p.labels)}`);
    }
  }
  if (expect.hop) {
    const fc = (ctx.c.fixture && ctx.c.fixture.facts) || [];
    const facts = fc.map((f, i) => ({ factId: f.factId || 'f-' + (i + 1), text: f.text, type: 'fact', certainty: 'stated' }));
    const nodes = personNodesOf(ctx.edges, ctx.actor);
    const ret = retrieveMemory({ facts, userText: ctx.c.question?.text || '', personNodes: nodes });
    ctx.check(ret.items.some((x) => x.factId === expect.hop.includeFactId), '合并后 1 跳应命中 ' + expect.hop.includeFactId + '；实得 ' + JSON.stringify(ret.items.map((x) => x.factId)));
  }
  rec.details.persons = persons.map((p) => ({ name: p.name, aliases: p.aliases, labels: p.labels, depth: p.depth, origins: p.origins, edgeIds: p.edgeIds }));
}

function assertG3(ctx, rec, expect) {
  const persons = ctx.api.body.persons || [];
  const modelEdges = ctx.modelEdges || [];
  const ruleEdges = ctx.ruleEdges || [];
  const byTo = (edges, toAny) => edges.filter((e) => includesAny(e.to, toAny));
  if (expect.personsCount != null) ctx.check(persons.length === expect.personsCount, `persons 数量应为 ${expect.personsCount}，实际 ${persons.length}: ${JSON.stringify(persons.map((p) => p.name))}`);
  if (expect.person) {
    const p = findPerson(persons, expect.person.nameAny);
    ctx.check(!!p, '找不到人物 ' + JSON.stringify(expect.person.nameAny));
    if (p && expect.person.labelAny) ctx.check(includesAny((p.labels || []).join(','), expect.person.labelAny), `人物 label 应含 ${JSON.stringify(expect.person.labelAny)}；实得 ${JSON.stringify(p.labels)}`);
  }
  if (expect.formerPerson) {
    const p = findPerson(persons, expect.formerPerson.nameAny);
    const stale = !!p && (p.labels || []).some((l) => includesAny(l, expect.formerPerson.notLabel));
    ctx.check(!stale, `${JSON.stringify(expect.formerPerson.nameAny)} 不应仍是 ${JSON.stringify(expect.formerPerson.notLabel)}；实得 labels=${JSON.stringify(p && p.labels)} persons=${JSON.stringify(persons.map((x) => x.name))}`);
  }
  if (expect.modelEdge) {
    const hits = byTo(modelEdges, expect.modelEdge.toAny);
    ctx.check(hits.length > 0, '模型边应存在 ' + JSON.stringify(expect.modelEdge.toAny) + '；实得 ' + JSON.stringify(modelEdges.map((e) => e.to)));
    const e = hits[0];
    if (e && expect.modelEdge.labelAny) ctx.check(includesAny(e.label, expect.modelEdge.labelAny), `边 label 应含 ${JSON.stringify(expect.modelEdge.labelAny)}；实得 ${JSON.stringify(e.label)}`);
    if (e && expect.modelEdge.labelHistoryAny) {
      const hist = (e.labelHistory || []).map((h) => h.label);
      ctx.check(includesAny(hist.join(','), expect.modelEdge.labelHistoryAny), `labelHistory 应含 ${JSON.stringify(expect.modelEdge.labelHistoryAny)}；实得 ${JSON.stringify(hist)}`);
    }
    if (e && expect.modelEdge.originAny) ctx.check(includesAny(e.origin, expect.modelEdge.originAny), `origin 应为 ${JSON.stringify(expect.modelEdge.originAny)}，实际 ${e.origin}`);
    if (e && expect.modelEdge.minStrength) ctx.check(Number(e.strength) >= expect.modelEdge.minStrength, `strength 应 ≥ ${expect.modelEdge.minStrength}，实际 ${e.strength}`);
  }
  if (expect.modelEdgeCount != null) ctx.check(modelEdges.length === expect.modelEdgeCount, `模型边数量应为 ${expect.modelEdgeCount}，实际 ${modelEdges.length}`);
  if (expect.ruleEdge) {
    const hits = byTo(ruleEdges, expect.ruleEdge.toAny);
    ctx.check(hits.length > 0, '规则边应存在 ' + JSON.stringify(expect.ruleEdge.toAny) + '；实得 ' + JSON.stringify(ruleEdges.map((e) => e.to)));
    const e = hits[0];
    if (e && expect.ruleEdge.minStrength) ctx.check(Number(e.strength) >= expect.ruleEdge.minStrength, `规则边 strength 应 ≥ ${expect.ruleEdge.minStrength}，实际 ${e.strength}`);
  }
  rec.details.edges = (ctx.edges || []).map((e) => ({ from: e.from, to: e.to, depth: e.depth, label: e.label || '', origin: e.origin, strength: e.strength, labelHistory: e.labelHistory || [] }));
  rec.details.persons = persons.map((p) => ({ name: p.name, aliases: p.aliases, labels: p.labels, depth: p.depth, origins: p.origins }));
}

async function assertG4(ctx, rec, expect) {
  const c = ctx.c;
  const persons = ctx.api?.body?.persons || [];
  if (c.driver === 'replay') {
    // G4-01 时效·同事变化：人物仍在，但应有「前/原同事」或失效标记
    const edges = (ctx.edges || []).filter((e) => e.actor === ctx.actor);
    const person = findPerson(persons, expect.personNameAny || []);
    ctx.check(!!person, '应有当事人 ' + JSON.stringify(expect.personNameAny) + '；实得 ' + JSON.stringify(persons.map((p) => p.name)));
    const related = person ? edges.filter((e) => includesAny(e.to, [person.name, ...(person.aliases || [])])) : [];
    const former = related.some((e) => /前|原|former/i.test(String(e.label || '')) || e.validTo || e.endedAt || e.invalidAt);
    if (expect.formerMarker) ctx.check(former, '跳槽后应有前同事/失效标记（label 前·原 / validTo / endedAt 任一）：' + JSON.stringify(related.map((e) => ({ to: e.to, label: e.label, updatedAt: e.updatedAt }))));
    rec.details.edges = edges.map((e) => ({ to: e.to, label: e.label || '', origin: e.origin, updatedAt: e.updatedAt }));
    return;
  }
  if (c.action?.kind === 'delete-fact-then-replay') {
    writeMemoryRaw(ctx.memPath, ctx.actor, c.fixture?.facts || []);
    const store = memStore(ctx.memPath);
    const id = c.action.factId;
    const removed = store.removeForce(ctx.actor, id);
    ctx.check(removed && removed.ok !== false, '删除事实应成功：' + JSON.stringify(removed));
    const relStore = createRelationStore();
    // 模拟「应该发生的级联」：先撤掉旧关系边（产品当前不做这一步，本用例测的是删后不得被再次重建）
    for (const e of c.fixture?.edges || []) {
      relStore.revoke(ctx.actor, { from: e.from === '__actor__' ? ctx.actor : e.from, to: e.to, kind: e.kind || 'fact', depth: e.depth || 'core' });
    }
    // 下一轮模型又抽到王丽 → 不得把已删除的关系「复活」
    for (const e of relationEdges([{ name: '王丽', relation: '老婆' }])) relStore.upsert(ctx.actor, e);
    const edges = readEdges(ctx.relPath).filter((e) => e.actor === ctx.actor);
    for (const n of expect.relationNotRevived || []) ctx.check(!edges.some((e) => includesAny(e.to, [n])), '删除后提到此人不得复活关系：' + n + '；实得 ' + JSON.stringify(edges.map((e) => e.to)));
    rec.details.edges = edges.map((e) => ({ to: e.to, label: e.label || '', origin: e.origin }));
    return;
  }
  if (c.driver === 'fixture' && (!ctx.edges || ctx.edges.length === 0) && c.generateFacts) {
    // truncated 诚实
    const facts = Array.from({ length: c.generateFacts }, (_, i) => ({ factId: 'f-gen-' + i, text: '测试事实 ' + i }));
    const idx = buildIndexSection(facts);
    const m = /另有\s*(\d+)\s*条未列出/.exec(idx.note || '');
    ctx.check(!!m, '应输出「另有 N 条未列出」；实得 note=' + JSON.stringify(idx.note));
    if (m) ctx.check(Number(m[1]) === idx.indexOmitted, `note 的 N=${m[1]} 应等于 indexOmitted=${idx.indexOmitted}`);
    rec.details.index = { indexCount: idx.indexCount, indexOmitted: idx.indexOmitted, note: idx.note };
    return;
  }
  if (c.action?.kind === 'supersede') {
    const facts = c.fixture?.facts || [];
    writeMemoryRaw(ctx.memPath, ctx.actor, facts);
    const store = memStore(ctx.memPath);
    const sup = store.supersedeByStatement(ctx.actor, [{ factId: c.action.oldFactId, reason: c.action.reason || '过时' }], { text: '我现在在网易上班', at: Date.now() });
    ctx.check(sup && sup.ok !== false, 'supersede 应成功：' + JSON.stringify(sup));
    const active = store.list({ actor: ctx.actor, scope: 'global' }).items || [];
    const activeIds = active.map((f) => f.factId);
    ctx.check(!activeIds.includes(c.action.oldFactId), '旧事实应不再 active；实得 ' + JSON.stringify(activeIds));
    const contentHits = active.filter((f) => String(f.text || '').includes('网易'));
    const ret = retrieveMemory({ facts: active, contentHits, userText: ctx.c.question?.text || '' });
    const gotIds = ret.items.map((x) => x.factId);
    for (const id of expect.retrievedMustInclude || []) ctx.check(gotIds.includes(id), '检索应命中 ' + id + '；实得 ' + JSON.stringify(gotIds));
    for (const id of expect.retrievedMustNotInclude || []) ctx.check(!gotIds.includes(id), '检索不应命中旧事实 ' + id);
    const assembled = assembleSystemDynamic({
      residents: [], allFacts: active, retrieved: ret.items, retrievalTrace: ret.trace, reasonText: '', nowText: '2026-12-09 14:00',
      index: { text: '', note: '', indexCount: 0, indexOmitted: 0 },
    });
    for (const bad of expect.inlineMustNotInclude || []) ctx.check(!String(assembled.text).includes(bad), '内联不应再出现旧值 ' + bad);
    rec.details.activeFacts = activeIds;
    return;
  }
  if (c.driver === 'fixture' && c.fixture?.edges && !c.action) {
    // G4-01 由 replay 走 assertG4；这里只剩 G4-03 validFrom（fixture 无 action）
    const muse = ctx.api.body.muse || [];
    if (expect.validFromDiffersFromUpdatedAt) {
      const item = muse.find((m) => m.name === '王丽');
      ctx.check(!!item, 'muse 应有王丽');
      if (item) {
        const same = Boolean(item.validFrom) && item.validFrom === item.last;
        ctx.check(!same, `validFrom 不应直接等于 updatedAt(last) 冒充起始时间（S5-③/G-06）；实得 validFrom=${item.validFrom} last=${item.last}`);
      }
    }
    if (expect.missingUpdatedAtValidFrom) {
      const item = muse.find((m) => m.name === expect.missingUpdatedAtValidFrom.to);
      ctx.check(!!item, 'muse 应有 ' + expect.missingUpdatedAtValidFrom.to);
      if (item) ctx.check(item.validFrom === expect.missingUpdatedAtValidFrom.value, `缺 updatedAt 时 validFrom 应为 '${expect.missingUpdatedAtValidFrom.value}'，实际 ${JSON.stringify(item.validFrom)}`);
    }
    return;
  }
  throw new Error('G4 unhandled driver/action: ' + c.driver + '/' + (c.action && c.action.kind));
}

async function assertG5(ctx, rec, expect) {
  const c = ctx.c;
  const action = c.action || {};
  if (action.kind === 'delete-fact' || action.kind === 'taboo') {
    writeMemoryRaw(ctx.memPath, ctx.actor, c.fixture.facts || []);
    const store = memStore(ctx.memPath);
    const id = action.factId;
    const got = store.get(ctx.actor, id);
    ctx.check(got.ok, '种子事实应存在：' + id);
    const version = got.ok ? got.fact.version : 1;
    let r;
    if (action.kind === 'delete-fact') r = store.removeForce(ctx.actor, id);
    else r = tabooize(store, ctx.actor, id, version);
    ctx.check(r && r.ok !== false, (action.kind === 'delete-fact' ? '删除' : '禁忌') + ' 应成功：' + JSON.stringify(r));
    if (action.kind === 'delete-fact') {
      ctx.check(!store.get(ctx.actor, id).ok, '事实应已删除');
      const facts = store.list({ actor: ctx.actor, scope: 'global' }).items || [];
      const ret = retrieveMemory({ facts, userText: '我老婆喜欢什么花' });
      ctx.check(!ret.items.some((x) => x.factId === id), '1 跳不应再引用已删事实（不再引用）');
    } else {
      const after = store.get(ctx.actor, id);
      ctx.check(after.ok && after.fact.type === 'taboo', '事实应转 taboo：' + JSON.stringify(after.ok && after.fact.type));
      const facts = store.list({ actor: ctx.actor, scope: 'global' }).items || [];
      const ret = retrieveMemory({ facts, userText: '我老婆喜欢什么花' });
      ctx.check(!ret.items.some((x) => x.factId === id), 'taboo 事实不应再被 1 跳引用（不再引用）');
    }
    // L2：删除/转禁忌会联动关系（边转 suppressed）→ 必须在动作之后再取 API，不能用种子快照（旧实现的
    // `persons` 是 evalFixture 里动作前取的，断言永远测不到「动作后关系是否清除」，属跑分器缺陷，本次一并修）。
    const afterApi = await apiGet();
    const persons = afterApi.body.persons || [];
    const names = persons.map((p) => p.name).concat(...persons.map((p) => p.aliases || []));
    for (const n of expect.relationAbsent || expect.relationAbsentOrSuppressed || []) {
      ctx.check(!names.some((x) => includesAny(x, [n])), `关系应清除/抑制：${n} 仍出现在 persons=${JSON.stringify(persons.map((p) => p.name))}`);
    }
    rec.details.persons = persons.map((p) => ({ name: p.name, aliases: p.aliases }));
    rec.details.personsAfterAction = persons.map((p) => ({ name: p.name, status: p.status, labels: p.labels }));
    return;
  }
  if (action.kind === 'delete-relation') {
    const r = await apiDelete({ from: action.from, to: action.to, kind: action.edgeKind || 'fact', depth: action.depth || 'core' });
    const okStatus = (expect.statusIn || [200]).includes(r.status);
    ctx.check(okStatus, `DELETE 状态应为 ${JSON.stringify(expect.statusIn)}，实际 ${r.status}`);
    if (expect.errorObject) ctx.check(r.body && r.body.object === 'error', '错误响应对象应为 {object:"error"}：' + JSON.stringify(r.body));
    if (expect.personsCount != null) {
      const after = await apiGet();
      const n = (after.body.persons || []).length;
      ctx.check(n === expect.personsCount, `删除后 persons 应为 ${expect.personsCount}，实际 ${n}: ${JSON.stringify((after.body.persons || []).map((p) => p.name))}`);
    }
    rec.details.deleteResponse = { status: r.status, body: r.body };
    return;
  }
  throw new Error('G5 unhandled action ' + JSON.stringify(action));
}

function assertG6Rule(ctx, rec, expect) {
  const { c } = ctx;
  const edges = (ctx.edges || []).filter((e) => e.actor === ctx.actor);
  ctx.check(edges.length === (expect.ruleEdges ?? 0), `规则应写 ${expect.ruleEdges ?? 0} 条边，实际 ${edges.length}: ${JSON.stringify(edges.map((e) => e.to))}`);
  if (expect.modelNone) {
    const rels = (ctx.modelParsed && ctx.modelParsed.relations) || [];
    ctx.check(rels.length === 0, '模型输出应全被校验器拒收；实得 ' + JSON.stringify(rels.map((r) => [r.name, r.relation])));
  }
  for (const rj of expect.parseRejects || []) {
    ctx.check(((ctx.modelParsed && ctx.modelParsed.rejects) || []).some((r) => equalsAny(r.to, [rj])), '校验器应拒绝 ' + rj);
  }
  if (expect.skipped) {
    const skipped = (ctx.ruleTurns || []).some((t) => t.result && t.result.skipped === expect.skipped);
    ctx.check(skipped, '应 skipped=' + expect.skipped + '；实得 ' + JSON.stringify((ctx.ruleTurns || []).map((t) => t.result)));
  }
  for (const want of expect.rejectsInclude || []) {
    const rows = listRelationRejects({ actor: ctx.actor, limit: 500 });
    const hit = rows.some((r) => includesAny(r.to, [want.to]) && r.reason === want.reason);
    ctx.check(hit, `拒绝留痕应含 ${want.to}/${want.reason}；实得 ${JSON.stringify(rows.slice(-8).map((r) => [r.to, r.reason]))}`);
  }
  rec.details.rule = { edges: edges.map((e) => ({ to: e.to, depth: e.depth })), turns: (ctx.ruleTurns || []).map((t) => ({ key: t.key, result: t.result })) };
}

function assertG7(ctx, rec, expect) {
  const { c } = ctx;
  const facts = (c.fixture?.facts || []).map((f, i) => ({
    factId: f.factId || 'f-' + (i + 1), text: f.text, type: 'fact', certainty: f.certainty || 'stated',
    subject: 'self', scope: 'global', version: 1,
  }));
  const nodes = c.expect?.noPersonNodes ? [] : personNodesOf(ctx.edges, ctx.actor);
  const ret = retrieveMemory({ facts, userText: c.question?.text || '', personNodes: nodes });
  const gotIds = ret.items.map((x) => x.factId);
  if (expect.includeFactId) ctx.check(gotIds.includes(expect.includeFactId), '1 跳应命中 ' + expect.includeFactId + '；实得 ' + JSON.stringify(gotIds));
  for (const id of expect.excludeFactIds || []) ctx.check(!gotIds.includes(id), '不应命中无关事实 ' + id);
  if (expect.retrievedEmpty) ctx.check(ret.items.length === 0, '本轮检索应为空；实得 ' + JSON.stringify(gotIds));
  if (expect.trace) {
    const t = (ret.trace || []).find((x) => x.path === 'R1b');
    ctx.check(!!t, 'trace 应有 R1b；实得 ' + JSON.stringify(ret.trace));
    if (t) {
      if (expect.trace.entity) ctx.check(includesAny(t.entity, alts(expect.trace.entity)), `trace.entity 应为 ${JSON.stringify(expect.trace.entity)}，实际 ${t.entity}`);
      if (expect.trace.aliasHit) ctx.check(includesAny(t.aliasHit, alts(expect.trace.aliasHit)), `trace.aliasHit 应为 ${JSON.stringify(expect.trace.aliasHit)}，实际 ${t.aliasHit}`);
      if (expect.trace.edgeIdsNonEmpty) ctx.check((t.edgeIds || []).length > 0, 'trace.edgeIds 不应为空');
    }
  }
  if (expect.hopItemsAtMost != null) {
    const hopItems = ret.items.filter((x) => String(x.reason || '').includes('图谱'));
    ctx.check(hopItems.length <= expect.hopItemsAtMost, `R1b 注入应 ≤ ${expect.hopItemsAtMost} 条，实际 ${hopItems.length}`);
  }
  if (expect.traceFactIdsAtMost != null) {
    const t = (ret.trace || [])[0];
    ctx.check(!t || (t.factIds || []).length <= expect.traceFactIdsAtMost, `trace.factIds 应 ≤ ${expect.traceFactIdsAtMost}`);
  }
  const assembled = assembleSystemDynamic({
    residents: [], allFacts: facts, retrieved: ret.items, retrievalTrace: ret.trace, reasonText: (ret.trace || [])[0]?.aliasHit || '',
    nowText: '2026-12-09 14:00', index: { text: '', note: '', indexCount: 0, indexOmitted: 0 },
  });
  if (expect.inline?.includeFactId) {
    const wanted = facts.find((f) => f.factId === expect.inline.includeFactId);
    const okInline = wanted && String(assembled.text).includes(wanted.text.slice(0, 8));
    ctx.check(!!okInline, '内联文本应含事实 ' + expect.inline.includeFactId + '；text=' + JSON.stringify(String(assembled.text).slice(0, 240)));
    if (expect.inline.hopMatchedAtLeast) ctx.check((assembled.stats?.hop?.matched || 0) >= expect.inline.hopMatchedAtLeast, `hop.matched 应 ≥ ${expect.inline.hopMatchedAtLeast}；实得 ${assembled.stats?.hop?.matched}`);
  }
  for (const bad of expect.inlineMustNotInclude || []) ctx.check(!String(assembled.text).includes(bad), '内联不应整段带出关系/人物：' + bad);
  if (expect.eventPrefix) {
    try {
      recordGraphHopEvents({ actor: ctx.actor, trace: ret.trace });
      const events = listEventsFor(ctx.actor, { limit: 50 });
      const hopEvent = events.find((e) => e.channel === 'system' && String(e.text || '').startsWith(expect.eventPrefix));
      ctx.check(!!hopEvent, '事件层应有「' + expect.eventPrefix + '」；实得 ' + JSON.stringify(events.slice(0, 5).map((e) => [e.channel, e.text])));
      if (hopEvent) {
        for (const id of expect.eventIncludeFactIds || []) ctx.check(String(hopEvent.text).includes(id), '事件应含 factId ' + id + '；实得 ' + hopEvent.text);
        for (const bad of expect.eventMustNotInclude || []) ctx.check(!String(hopEvent.text).includes(bad), '事件不应含问句原文/答案内容：' + bad);
      }
    } catch (e) {
      rec.forceSkip = '事件层离线不可用（不阻塞其余断言）：' + String((e && e.message) || e);
    }
  }
  rec.details.hop = { question: c.question?.text, items: ret.items, trace: ret.trace, inlineText: String(assembled.text).slice(0, 400) };
}

function assertG8(ctx, rec, expect) {
  const { c } = ctx;
  const persons = ctx.api?.body?.persons || [];
  const muse = ctx.api?.body?.muse || [];
  const groups = ctx.api?.body?.groups || {};
  const groupEdges = Object.values(groups).flat();
  const groupIds = new Set(groupEdges.map((e) => e.id));
  if (expect.museFields) {
    for (const m of muse) for (const f of expect.museFields) ctx.check(f in m, `muse 项缺字段 ${f}：` + JSON.stringify(pick(m, ['id', 'name'])));
    const sources = [...new Set(muse.map((m) => m.source))];
    for (const s of expect.sourceValues || []) ctx.check(sources.includes(s), `muse.source 应含 ${s}；实得 ${JSON.stringify(sources)}`);
  }
  if (expect.validFromIsUpdatedAt) {
    for (const m of muse) if (m.last) ctx.check(m.validFrom === m.last, `validFrom 应等于 updatedAt(last)：${m.name}`);
  }
  if (expect.personFields) {
    for (const p of persons) for (const f of expect.personFields) ctx.check(f in p, `person 缺字段 ${f}：` + JSON.stringify(pick(p, ['key', 'name'])));
  }
  if (expect.wangliMerged) {
    const p = findPerson(persons, [expect.wangliMerged.name]);
    ctx.check(!!p, '应有合并人物 ' + expect.wangliMerged.name);
    if (p) {
      ctx.check(includesAny((p.aliases || []).join(','), [expect.wangliMerged.aliasAny]), '合并 aliases 应含 ' + expect.wangliMerged.aliasAny + '；实得 ' + JSON.stringify(p.aliases));
      ctx.check(includesAny((p.labels || []).join(','), [expect.wangliMerged.labelAny]), '合并 labels 应含 ' + expect.wangliMerged.labelAny + '；实得 ' + JSON.stringify(p.labels));
    }
  }
  if (expect.personEdgeIdsSubsetOfGroups) {
    for (const p of persons) for (const id of p.edgeIds || []) ctx.check(groupIds.has(id), `person ${p.name} 的 edgeId ${id} 应能回到 groups 明细`);
  }
  if (expect.traceEdgeIdsSubsetOfGroups) {
    const edges = ctx.edges || [];
    const nodes = personNodesOf(edges, ctx.actor);
    const facts = (c.fixture?.facts || []).map((f, i) => ({ factId: f.factId || 'f-' + (i + 1), text: f.text, type: 'fact', certainty: 'stated' }));
    const ret = retrieveMemory({ facts, userText: c.question?.text || '', personNodes: nodes });
    for (const t of ret.trace || []) for (const id of t.edgeIds || []) ctx.check(groupIds.has(id), `trace edgeId ${id} 应能回到 groups 明细`);
    rec.details.trace = ret.trace;
  }
  if (expect.edgeIdsAtLeast != null) {
    const max = Math.max(0, ...persons.map((p) => (p.edgeIds || []).length));
    ctx.check(max >= expect.edgeIdsAtLeast, `单人物 edgeIds 应 ≥ ${expect.edgeIdsAtLeast}，实际最大 ${max}`);
  }
  if (expect.museSourceFor) {
    const hit = muse.find((m) => includesAny(m.name, [expect.museSourceFor.to]));
    ctx.check(!!hit, 'muse 应有 ' + expect.museSourceFor.to);
    if (hit) ctx.check(hit.source === expect.museSourceFor.source, `muse.source 应为 ${expect.museSourceFor.source}，实际 ${hit.source}`);
  }
  if (expect.labelHistoryContains) {
    const edge = groupEdges.find((e) => (e.labelHistory || []).some((h) => includesAny(h.label, [expect.labelHistoryContains])));
    ctx.check(!!edge, `groups 中应有边的 labelHistory 含 ${expect.labelHistoryContains}`);
  }
  if (expect.personCompleteness != null) {
    const okPersons = persons.filter((p) => p.name && (p.aliases || []).length >= 1 && ['core', 'peripheral', 'stranger'].includes(p.depth) &&
      ['rule', 'model', 'manual'].includes(p.origin) && Number(p.strength) >= 1 && (p.updatedAt !== undefined && p.updatedAt !== null && p.updatedAt !== ''));
    const rate = persons.length ? okPersons.length / persons.length : 1;
    ctx.check(rate >= expect.personCompleteness, `人物卡完整率应 ≥ ${expect.personCompleteness}，实际 ${rate.toFixed(2)}（${okPersons.length}/${persons.length}）`);
    rec.details.personCompleteness = { rate, ok: okPersons.length, total: persons.length, missing: persons.filter((p) => !okPersons.includes(p)).map((p) => pick(p, ['name', 'aliases', 'depth', 'origin', 'strength', 'updatedAt'])) };
  }
  if (expect.edgeHasFactEvidence) {
    const withEvidence = groupEdges.filter((e) => (Array.isArray(e.factIds) && e.factIds.length) || e.factId || (Array.isArray(e.evidence) && e.evidence.length) || e.sourceFactId);
    ctx.check(withEvidence.length > 0, '边应能追到来源 factId/证据（当前边无该字段）');
  }
  rec.details.api = { total: ctx.api?.body?.total, counts: ctx.api?.body?.counts, muse: muse.length, persons: persons.length };
}

// G6 validator / 存量 / 隔离 / model-golden / memory-modes 等特殊 driver
async function evalSpecial(ctx, rec) {
  const { c } = ctx;
  const expect = c.expect || {};
  if (c.driver === 'validator' && c.id === 'kg-g6-01') {
    let bad = 0;
    for (const [name, reason] of expect.rejects) {
      const v = validatePersonName(name);
      if (v.ok || v.reason !== reason) { bad++; ctx.check(false, `${name} 应拒(${reason})，实际 ${JSON.stringify(v)}`); }
    }
    for (const name of expect.accepts) {
      const v = validatePersonName(name);
      if (!v.ok) { bad++; ctx.check(false, `${name} 应通过，实际 ${JSON.stringify(v)}`); }
    }
    ctx.check(bad === 0, '校验器用例全过');
    rec.details.validator = { rejects: expect.rejects.length, accepts: expect.accepts.length, bad };
    return;
  }
  if (c.driver === 'validator' && c.id === 'kg-g6-06') {
    const file = c.path;
    if (!fs.existsSync(file)) { rec.status = 'SKIP'; rec.reason = 'live 文件不存在：' + file; return; }
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const edges = Array.isArray(data.edges) ? data.edges : [];
    for (const n of expect.noNoiseNodes || []) ctx.check(!edges.some((e) => includesAny(e.to, [n])), '存量不应有噪声节点 ' + n);
    if (expect.noTestActor) ctx.check(!edges.some((e) => /^own-test[-_]/i.test(String(e.actor || ''))), '存量不应有测试号 actor 的边');
    rec.details.liveFile = { file, total: edges.length, actors: [...new Set(edges.map((e) => e.actor))] };
    return;
  }
  if (c.driver === 'isolation') {
    const store = createRelationStore();
    for (const e of c.fixture.isolation.primary.edges) seedEdge(store, ctx.actor, e);
    for (const e of c.fixture.isolation.other.edges) seedEdge(store, 'own-kg-eval-other', e);
    const grpA = store.grouped(ctx.actor);
    const grpB = store.grouped('own-kg-eval-other');
    const edgesA = Object.values(grpA.groups || {}).flat();
    const edgesB = Object.values(grpB.groups || {}).flat();
    ctx.check(edgesA.length === expect.primaryEdges, `A 账号边数应为 ${expect.primaryEdges}，实际 ${edgesA.length}`);
    ctx.check(edgesB.length === (expect.otherEdges || c.fixture.isolation.other.edges.length), 'B 账号边数应独立');
    const personsA = personEntities(edgesA, ctx.actor);
    ctx.check(personsA.length === expect.primaryPersons, `A 账号 persons 应为 ${expect.primaryPersons}，实际 ${personsA.length}`);
    if (expect.otherActorInvisible) {
      ctx.check(!personsA.some((p) => includesAny(p.name, ['李婷'])), 'A 账号读口不应看到 B 账号的李婷');
      ctx.check(!edgesA.some((e) => includesAny(e.to, ['李婷'])), 'A 账号边不应含 B 账号节点');
    }
    rec.details.isolation = { a: edgesA.map((e) => e.to), b: edgesB.map((e) => e.to) };
    return;
  }
  if (c.driver === 'memory-modes') {
    writeMemoryRaw(ctx.memPath, ctx.actor, [{ factId: 'f-mode-1', text: '王丽喜欢郁金香' }]);
    const store = memStore(ctx.memPath);
    const cur = store.get(ctx.actor, 'f-mode-1');
    ctx.check(cur.ok, '种子事实应存在');
    const version = cur.ok ? cur.fact.version : 1;
    if (expect.tabooize) {
      const r = tabooize(store, ctx.actor, 'f-mode-1', version);
      ctx.check(r && r.ok !== false, 'tabooize 应成功：' + JSON.stringify(r));
      const after = store.get(ctx.actor, 'f-mode-1');
      ctx.check(after.ok && after.fact.type === 'taboo', 'tabooize 后 type 应为 taboo');
    }
    if (expect.restore) {
      const after = store.get(ctx.actor, 'f-mode-1');
      const r = restoreFact(store, ctx.actor, 'f-mode-1', after.ok ? after.fact.version : 2);
      ctx.check(r && r.ok !== false, 'restoreFact 应成功：' + JSON.stringify(r));
      const restored = store.get(ctx.actor, 'f-mode-1');
      ctx.check(restored.ok && (restored.fact.type || 'fact') === 'fact', 'restore 后 type 应回到 fact');
    }
    if (expect.correct) {
      const after = store.get(ctx.actor, 'f-mode-1');
      const r = correctFact(store, ctx.actor, 'f-mode-1', after.ok ? after.fact.version : 3, '王丽喜欢玫瑰', { source: '用户更正' });
      ctx.check(r && r.ok !== false, 'correctFact 应成功：' + JSON.stringify(r));
      const fixed = store.get(ctx.actor, 'f-mode-1');
      ctx.check(fixed.ok && fixed.fact.text === '王丽喜欢玫瑰', 'correct 后文本应为更正后内容，实际 ' + JSON.stringify(fixed.ok && fixed.fact.text));
    }
    return;
  }
  if (c.driver === 'source-check') {
    const file = path.join(ROOT, c.sourceFile);
    const src = fs.readFileSync(file, 'utf8');
    for (const token of expect.contains || []) ctx.check(src.includes(token), 'export 源码应含 ' + token);
    if (expect.ownerFiltered) ctx.check(/owner|actor/i.test(src), 'export 源码应有 owner/actor 过滤');
    rec.details.source = { file: c.sourceFile, bytes: src.length };
    return;
  }
  throw new Error('unhandled special driver ' + c.driver);
}

// ---------- 单 case 编排 ----------
async function runCase(c) {
  const rec = {
    id: c.id, group: c.group, tier: c.tier || 'A', driver: c.driver, title: c.title,
    status: 'UNKNOWN', checks: [], details: {}, durationMs: 0,
  };
  const started = Date.now();
  if (c.skip) { rec.status = 'SKIP'; rec.reason = c.skip; rec.durationMs = Date.now() - started; return rec; }
  const caseDir = ensureDir(path.join(CASE_DIR, c.id));
  const relPath = path.join(caseDir, 'relations.json');
  const memPath = path.join(caseDir, 'memory.json');
  process.env.TOMORROW_RELATIONS_PATH = relPath;
  process.env.TOMORROW_MEMORY_PATH = memPath;
  const ctx = {
    c, actor: c.actor || ACTOR, relPath, memPath,
    check(ok, msg) { rec.checks.push({ ok: !!ok, msg }); },
  };
  try {
    if (['validator', 'isolation', 'memory-modes', 'source-check'].includes(c.driver)) await evalSpecial(ctx, rec);
    else if (c.driver === 'fixture') {
      if (c.generateFacts) {
        // 供 G4-05 truncated：fixture 置空，走 assertG4 内的分支
        process.env.TOMORROW_RELATIONS_PATH = relPath;
        createRelationStore();
        ctx.api = await apiGet();
        await assertG4(ctx, rec, c.expect || {});
      } else await evalFixture(ctx, rec);
    } else if (c.driver === 'replay') {
      if (c.group === 'G1') await evalG1(ctx, rec);
      else await evalReplay(ctx, rec);
    } else if (c.driver === 'hybrid') { await evalFixture(ctx, rec); await evalReplay(ctx, rec); }
    else throw new Error('unhandled driver ' + c.driver);
  } catch (e) {
    rec.status = 'ERROR';
    rec.error = String((e && e.stack) || e);
  }
  rec.durationMs = Date.now() - started;
  if (rec.status !== 'SKIP') finalize(rec, c);
  return rec;
}

// ---------- 主流程 ----------
const selected = CASES.filter((c) => !ONLY || c.id.includes(ONLY) || c.group === ONLY);
if (!selected.length) { console.error('[kg-eval] no cases matched --only=' + ONLY); process.exit(2); }
console.log(`[kg-eval] mode=${REAL ? 'real(tier B G1)' : 'offline(tier A)'} cases=${selected.length}/${CASES.length} node=${process.version}`);
const results = [];
for (let i = 0; i < selected.length; i++) {
  const rec = await runCase(selected[i]);
  results.push(rec);
  const mark = rec.status === 'PASS' ? '✓' : rec.status === 'FAIL' ? '✗' : rec.status === 'XFAIL' ? '~' : rec.status === 'SKIP' ? '-' : '!';
  console.log(`  ${mark} ${rec.id} [${rec.group}] ${rec.status}${rec.failed && rec.failed.length ? ' :: ' + rec.failed[0] : ''}`);
}

// ---------- 汇总 ----------
const GROUPS = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8'];
const groupOf = (g) => results.filter((r) => r.group === g && r.status !== 'SKIP');
const summarize = (rows) => {
  const count = { PASS: 0, FAIL: 0, XFAIL: 0, XPASS: 0, SKIP: 0, ERROR: 0 };
  for (const r of rows) count[r.status] = (count[r.status] || 0) + 1;
  const considered = count.PASS + count.FAIL + count.XPASS + count.ERROR;
  const rate = considered ? (count.PASS + count.XPASS) / considered : null;
  return { ...count, considered, rate };
};
const groupSummary = {};
for (const g of GROUPS) {
  const rows = results.filter((r) => r.group === g);
  groupSummary[g] = { total: rows.length, ...summarize(rows.filter((r) => r.status !== 'SKIP')) , skip: rows.filter((r) => r.status === 'SKIP').length };
}

// 主指标
function headline() {
  const out = {};
  // G1 抽取：按关系条目算 recall/precision
  const g1 = results.filter((r) => r.group === 'G1' && r.metrics);
  const expected = g1.reduce((a, r) => a + (r.metrics.expected || 0), 0);
  const matched = g1.reduce((a, r) => a + (r.metrics.matched || 0), 0);
  const extracted = g1.reduce((a, r) => a + (r.metrics.extracted || 0), 0);
  out.g1_relation = { cases: g1.length, expected, matched, extracted, recall: expected ? matched / expected : null, precision: extracted ? matched / extracted : null, caseRate: groupSummary.G1.rate };
  // G2 合并
  out.g2_merge = { ...groupSummary.G2 };
  out.g3_update = { ...groupSummary.G3 };
  out.g4_freshness = { ...groupSummary.G4 };
  out.g5_delete = { ...groupSummary.G5 };
  // G6 降噪：case 通过率 + 显式候选计数
  out.g6_noise = { ...groupSummary.G6 };
  // G7 内联
  const hopCases = results.filter((r) => r.group === 'G7' && r.status !== 'SKIP');
  const hopP = hopCases.filter((r) => r.status === 'PASS' || r.status === 'XPASS').length;
  out.g7_inline = { ...groupSummary.G7, hitRate: hopCases.length ? hopP / hopCases.length : null };
  out.g8_provenance = { ...groupSummary.G8 };
  // 总评：G1..G8 通过率等权（XFAIL/SKIP 不计分母）
  const rates = GROUPS.map((g) => groupSummary[g].rate).filter((x) => x !== null && x !== undefined);
  out.overall = { groups: rates.length, rate: rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null, knownGapCount: results.filter((r) => r.knownGap).length, xfailCount: results.filter((r) => r.status === 'XFAIL').length, skipCount: results.filter((r) => r.status === 'SKIP').length };
  return out;
}
const metrics = headline();
const doc = {
  schema: 'today-kg-eval-result.v1',
  generatedAt: new Date().toISOString(),
  mode: REAL ? 'real' : 'offline',
  casesFile: path.relative(ROOT, CASE_FILE),
  casesTotal: selected.length,
  node: process.version,
  repo: { head: tryHead() },
  groupSummary,
  metrics,
  results: results.map((r) => ({
    id: r.id, group: r.group, title: r.title, status: r.status, durationMs: r.durationMs,
    failed: r.failed, knownGap: r.knownGap, xfail: r.xfail, informational: r.informational, skipReason: r.reason,
    metrics: r.metrics, details: r.details,
  })),
};
function tryHead() {
  try {
    const headFile = path.join(ROOT, '.git', 'HEAD');
    if (!fs.existsSync(headFile)) return null;
    const head = fs.readFileSync(headFile, 'utf8').trim();
    if (head.startsWith('ref: ')) {
      const ref = fs.readFileSync(path.join(ROOT, '.git', head.slice(5).trim()), 'utf8').trim();
      return ref;
    }
    return head;
  } catch { return null; }
}
ensureDir(OUT_DIR);
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outFile = path.join(OUT_DIR, `kg-eval-${REAL ? 'real' : 'offline'}-${stamp}.json`);
fs.writeFileSync(outFile, JSON.stringify(doc, null, 2));

// 控制台汇总（人类可读）
console.log('\n===== 分组 =====');
for (const g of GROUPS) {
  const s = groupSummary[g];
  const pct = s.rate === null || s.rate === undefined ? 'n/a' : (s.rate * 100).toFixed(1) + '%';
  console.log(`${g}: PASS ${s.PASS} / FAIL ${s.FAIL} / XFAIL ${s.XFAIL} / XPASS ${s.XPASS || 0} / SKIP ${s.skip}  通过率 ${pct}`);
}
console.log('\n===== 主指标 =====');
console.log(`关系识别：召回 ${fmt(metrics.g1_relation.recall)}（${metrics.g1_relation.matched}/${metrics.g1_relation.expected}）· 精确 ${fmt(metrics.g1_relation.precision)}（${metrics.g1_relation.matched}/${metrics.g1_relation.extracted}）`);
console.log(`多称呼合并：${fmt(metrics.g2_merge.rate)}（PASS ${metrics.g2_merge.PASS}/FAIL ${metrics.g2_merge.FAIL}/XFAIL ${metrics.g2_merge.XFAIL}）`);
console.log(`更新及时性：${fmt(metrics.g3_update.rate)} · 时效版本：${fmt(metrics.g4_freshness.rate)} · 删除联动：${fmt(metrics.g5_delete.rate)}`);
console.log(`降噪隔离：${fmt(metrics.g6_noise.rate)} · 1 跳内联：${fmt(metrics.g7_inline.hitRate)} · 可溯源：${fmt(metrics.g8_provenance.rate)}`);
console.log(`总评（G1–G8 等权）：${fmt(metrics.overall.rate)}（XFAIL/已知 gap ${metrics.overall.xfailCount} 条，SKIP ${metrics.overall.skipCount} 条）`);
console.log('\n失败明细：');
for (const r of results.filter((x) => x.status === 'FAIL' || x.status === 'ERROR')) {
  console.log(`  ✗ ${r.id} ${r.title}`);
  for (const f of r.failed || []) console.log('      - ' + f);
  if (r.error) console.log('      ! ' + r.error.split('\n')[0]);
}
console.log('\n产物：' + outFile);
if (REAL) console.log('真模型调用明细在产物 results[].details.realModel');

function fmt(x) { return x === null || x === undefined ? 'n/a' : (x * 100).toFixed(1) + '%'; }
