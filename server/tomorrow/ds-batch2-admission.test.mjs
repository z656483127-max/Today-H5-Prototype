// ds-batch2-admission.test.mjs —— 批次 2 反例（TDD 红灯）：T2.1 准入 M-01（admission）
// 基线：19e5710（全量 1367 绿 + 批次 1 反例 7 组 46/46 绿）。
// 用途：TDD 红灯——现在应失败（server/tomorrow/admission.js 未实现，属「缺功能」）；
//       Codex 按本文件契约接线后，同一命令应转绿。本文件只冻结验收口径，不改产品代码。
//
// 【目标行为（Today M-01）】信息源接入候选时：候选必须带 fact（事实文本）、evidences[]（证据条目：
//   url/来源/时间）、freshUntil（时效）；缺证据或缺时效的候选被拒绝并带 reasonCode
//   （不静默丢弃，不编造）。
//
// 【冻结契约（Codex 按此接线）】
//   1) 新模块 server/tomorrow/admission.js，导出两个函数（sync/async 均可，测试统一 await）：
//
//      admitCandidate({ actor, source, payload })
//        成功 → {
//          ok: true,
//          candidate: {
//            id,                                   // 非空字符串，两条候选不同 id
//            source,                               // 保留接入来源（对象或字符串，见 §4）
//            fact,                                 // 事实文本，原样保留
//            evidences: [{ url?, text?, observedAt }], // 证据条目：条目数=输入数，observedAt 可解析
//            freshUntil,                           // ISO 字符串，与输入同一时刻
//            reasonCode: null                      // 成功时无拒绝原因
//          }
//        }
//        拒绝 → {
//          ok: false,
//          code: 'admission.rejected',
//          reasonCode: 'no_evidence' | 'no_freshness' | 'empty_fact',
//          message                                  // 非空可读原因
//        }
//        红线：拒绝必须显式返回值（不得 throw、不得返回 ok:true 空壳、不得伪造 candidate/id）。
//
//      listCandidates({ actor })                    // 唯一读口（若实现用 extractStore/事件投影做存储，
//                                                   // 也必须提供此薄封装作为读口）
//        → 该 actor 的候选集合。返回数组，或 { items: [...] }，或 { candidates: [...] }（三选一）；
//          候选对象形状同 admitCandidate 成功时的 candidate。**按 actor 隔离，不串号。**
//
//   2) payload = 信息源给出的候选原始字段：{ fact, evidences[], freshUntil }。
//
//   3) 校验与 reasonCode 判定（三种缺陷互斥；测试每次只注入一种缺陷，其余字段合法）：
//      - fact 缺失 / 空串 / 纯空白                    → reasonCode = 'empty_fact'
//      - evidences 缺失 / null / 非数组 / 空数组       → reasonCode = 'no_evidence'
//      - freshUntil 缺失 / null / 空串 / 无法被 Date.parse 解析 → reasonCode = 'no_freshness'
//        （时效必须真实可解析；不得编造默认时效、不得接受垃圾时间）
//
//   4) 合法候选不得被改写：fact 原文；evidences 条目数与输入一致（不补齐、不裁剪）；
//      每条 observedAt 保留原时刻；freshUntil 与输入同一时刻（ISO 字符串）；
//      candidate.source 保留来源标识（source 为对象时用 id/name，为字符串时原样比较）。
//
//   5) 拒绝不静默：被拒候选绝不进入 listCandidates（该 actor 池不增长），响应里不得出现 id/candidate。
//
//   6) 存储落点不限（内存 / JSON / SQLite 均可）。本文件已把 STORE_DATA_DIR 等指向临时目录，
//      实现若用仓库约定存储会自动落临时区；本文件不依赖任何产品模块作为夹具（仅尽力触发 sqlite 迁移）。
//
// 【反例断言（≥4；本文件冻结 a–f 六组，另加 0 契约存在性）】
//   0) 模块存在且导出 admitCandidate / listCandidates；
//   a) 合法候选（fact + 2 条证据 + freshUntil）→ ok:true，读回字段齐全且不编造；
//   b) 无证据 → 拒绝 reasonCode=no_evidence，不得入池；
//   c) 无时效 → 拒绝 reasonCode=no_freshness，不得入池；
//   d) 空 fact → 拒绝 reasonCode=empty_fact，不得入池；
//   e) 拒绝显式：ok:false + code='admission.rejected' + reasonCode 来自三值枚举 + 非空 message + 无伪造 candidate；
//   f) actor 隔离：listCandidates 只回本 actor 的候选。
//
// 现状（19e5710）：server/tomorrow/admission.js 不存在 → 本文件应全红（缺功能，不是夹具/语法错误）。
// 运行（仓库根）：node --test server/tomorrow/ds-batch2-admission.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REL_MODULE = 'server/tomorrow/admission.js';
const MODULE_PATH = path.join(ROOT, 'server', 'tomorrow', 'admission.js');

// ---- 隔离环境：必须在动态 import 之前设置（存储实现可能在模块加载期读环境）----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-b2-admission-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_EXTRACT_PATH = path.join(dir, 'extract-pending.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
process.env.P5_SESSION_SECRET = 'ds-b2-admission-secret';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// store/sqlite.js 的迁移目录按 process.cwd() 解析：要求从仓库根执行 node --test
if (process.cwd() !== ROOT) process.chdir(ROOT);

// 若实现把候选落到 sqlite/事件投影上，先尽力把迁移跑起来（失败不影响本文件的契约校验：
// 存储落点不限，实现也可自行初始化）。这不算夹具依赖，仅是兼容性铺垫。
try {
  const sqlite = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href);
  sqlite.ensureSqlite?.();
} catch (_) {
  /* 非必需：准入模块自行初始化存储即可 */
}

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

// ---------------- 模块装载（惰性）：模块缺失时每个用例都给出「❌ 待接线」红字，而不是文件级崩溃 ----------------
let admissionModule = null;
let loadError = null;
let loadTried = false;

async function loadAdmission() {
  if (loadTried) return admissionModule;
  loadTried = true;
  try {
    admissionModule = await import(pathToFileURL(MODULE_PATH).href);
  } catch (error) {
    admissionModule = null;
    loadError = error;
  }
  return admissionModule;
}

function moduleLoadDetail() {
  if (!loadError) return '模块文件不存在';
  return String((loadError && loadError.message) || loadError);
}

function requireAdmission(exportName) {
  assert.ok(
    admissionModule,
    '❌ 待接线：' + REL_MODULE + ' 未能加载（' + moduleLoadDetail() + '）。' +
      'M-01 准入面尚未实现：需要导出 admitCandidate({ actor, source, payload }) 与 listCandidates({ actor })。',
  );
  const fn = admissionModule[exportName];
  assert.equal(
    typeof fn,
    'function',
    '❌ 待接线：' + REL_MODULE + ' 必须导出函数 ' + exportName + '；实际导出=' +
      JSON.stringify(Object.keys(admissionModule)),
  );
  return fn;
}

// ---------------- 夹具 helpers ----------------
const REASON_CODES = ['no_evidence', 'no_freshness', 'empty_fact'];

const SOURCE = { id: 'rss-sspai', kind: 'rss', name: '少数派' };
const OBSERVED_1 = '2026-11-30T08:00:00.000Z';
const OBSERVED_2 = '2026-11-30T09:30:00.000Z';

// freshUntil 用「未来 6 小时」，只断言与输入同一时刻，不断言实现内部 TTL 计算
const freshUntilIn = () => new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString();

const validPayload = (overrides = {}) => ({
  fact: 'M-01 合法候选：AI 编程助手开始支持本地模型离线补全',
  evidences: [
    { url: 'https://sspai.com/post/1001', observedAt: OBSERVED_1 },
    { text: '少数派原文摘录：本地模型可在离线环境完成补全', observedAt: OBSERVED_2 },
  ],
  freshUntil: freshUntilIn(),
  ...overrides,
});

// 调 admitCandidate：准入必须返回结果对象，不得以异常表达拒绝（不静默/不炸）
async function admit(label, args) {
  const admitCandidate = requireAdmission('admitCandidate');
  let result;
  try {
    result = await admitCandidate(args);
  } catch (error) {
    assert.fail(
      '❌ 准入必须显式返回结果，不得抛异常（' + label + '）：' +
        String((error && error.message) || error),
    );
  }
  assert.ok(
    result && typeof result === 'object',
    '❌ admitCandidate 必须返回结果对象（' + label + '），实际=' + JSON.stringify(result),
  );
  return result;
}

// 读口：listCandidates({actor})；返回形状三选一（数组 / {items} / {candidates}），三种都接受
async function candidatesOf(actor) {
  const listCandidates = requireAdmission('listCandidates');
  let result;
  try {
    result = await listCandidates({ actor });
  } catch (error) {
    assert.fail(
      '❌ 待接线：listCandidates({ actor }) 不得抛错（actor=' + actor + '）：' +
        String((error && error.message) || error),
    );
  }
  const items = Array.isArray(result)
    ? result
    : (result && Array.isArray(result.items) ? result.items
      : (result && Array.isArray(result.candidates) ? result.candidates : null));
  assert.ok(
    items,
    '❌ 待接线：listCandidates({ actor }) 读口形状不受支持；期望数组或 { items: [...] } 或 ' +
      '{ candidates: [...] }，实际=' + JSON.stringify(result).slice(0, 300),
  );
  return items;
}

async function candidateById(actor, id, label) {
  const items = await candidatesOf(actor);
  const found = items.find((item) => item && item.id === id);
  assert.ok(
    found,
    '❌ 待接线：通过（入池）的候选必须能从 listCandidates({ actor }) 读回（' + label + '，id=' + id +
      '；实际池=' + JSON.stringify(items.map((item) => item && item.id)) + '）',
  );
  return found;
}

// 拒绝的统一口径：显式 ok:false + code + reasonCode + message，且不得伪造 candidate
function assertRejected(result, expectedReasonCode, label) {
  assert.equal(
    result.ok,
    false,
    label + '：必须显式拒绝 ok:false（不得静默通过/丢弃），实际=' + JSON.stringify(result).slice(0, 300),
  );
  assert.equal(
    result.code,
    'admission.rejected',
    label + '：拒绝必须带 code=\'admission.rejected\'，实际=' + JSON.stringify(result.code),
  );
  assert.equal(
    result.reasonCode,
    expectedReasonCode,
    label + '：reasonCode 应为 ' + expectedReasonCode + '，实际=' + JSON.stringify(result.reasonCode),
  );
  assert.ok(
    REASON_CODES.includes(result.reasonCode),
    label + '：reasonCode 必须来自冻结枚举（' + REASON_CODES.join(' | ') + '），实际=' +
      JSON.stringify(result.reasonCode),
  );
  assert.ok(
    typeof result.message === 'string' && result.message.trim().length > 0,
    label + '：拒绝必须带非空可读 message（不静默），实际=' + JSON.stringify(result.message),
  );
  assert.ok(
    result.candidate === undefined || result.candidate === null,
    label + '：拒绝不得伪造 candidate（不编造），实际=' + JSON.stringify(result.candidate),
  );
}

// ==================================================================================
// 0) 契约存在性：模块与两个导出（这是「缺失 → 待接线」的唯一判据）
// ==================================================================================
test('M-01-0 契约：server/tomorrow/admission.js 导出 admitCandidate / listCandidates', async () => {
  await loadAdmission();
  requireAdmission('admitCandidate');
  requireAdmission('listCandidates');
});

// ==================================================================================
// a) 合法候选（fact + 2 条证据 + freshUntil）→ 通过，读回字段齐全且不编造
// ==================================================================================
test('M-01-a 合法候选（fact + 2 条证据 + freshUntil）→ ok:true 且读回字段齐全', async () => {
  const actor = 'm01-a';
  const payload = validPayload();
  const result = await admit('a/合法候选', { actor, source: SOURCE, payload });
  assert.equal(result.ok, true, '合法候选必须通过（ok:true），实际=' + JSON.stringify(result).slice(0, 400));

  const candidate = result.candidate;
  assert.ok(
    candidate && typeof candidate === 'object' && !Array.isArray(candidate),
    '通过时必须返回 candidate 对象，实际=' + JSON.stringify(candidate),
  );
  assert.equal(typeof candidate.id, 'string', 'candidate.id 必须是非空字符串，实际=' + JSON.stringify(candidate.id));
  assert.ok(candidate.id.trim().length > 0, 'candidate.id 不得为空串');

  // 事实文本原样保留（不编造、不截断到空）
  assert.equal(candidate.fact, payload.fact, 'candidate.fact 必须原样保留输入事实文本');

  // 来源标识保留（对象取 id/name；字符串原样比较）
  const sourceId = typeof candidate.source === 'string'
    ? candidate.source
    : (candidate.source && (candidate.source.id || candidate.source.name));
  assert.ok(
    sourceId === SOURCE.id || sourceId === SOURCE.name,
    'candidate.source 必须保留接入来源标识，实际=' + JSON.stringify(candidate.source),
  );

  // 证据条目：数量=输入数量；每条 observedAt 可解析；输入字段不被丢弃
  assert.ok(Array.isArray(candidate.evidences), 'candidate.evidences 必须是数组，实际=' + JSON.stringify(candidate.evidences));
  assert.equal(candidate.evidences.length, 2, 'candidate.evidences 条目数必须等于输入（2 条，不补齐不裁剪）');
  for (const [i, evidence] of candidate.evidences.entries()) {
    assert.ok(
      evidence && typeof evidence === 'object',
      'candidate.evidences[' + i + '] 必须是对象，实际=' + JSON.stringify(evidence),
    );
    assert.equal(
      typeof evidence.observedAt === 'string',
      true,
      'candidate.evidences[' + i + '].observedAt 必须存在（证据条目=来源/时间），实际=' + JSON.stringify(evidence),
    );
    assert.equal(
      Number.isNaN(Date.parse(evidence.observedAt)),
      false,
      'candidate.evidences[' + i + '].observedAt 必须可解析为时间，实际=' + JSON.stringify(evidence.observedAt),
    );
  }
  const evidenceByUrl = candidate.evidences.find((evidence) => evidence && evidence.url === payload.evidences[0].url);
  assert.ok(evidenceByUrl, '带 url 的证据条目必须保留 url，实际=' + JSON.stringify(candidate.evidences));
  assert.equal(
    Date.parse(evidenceByUrl.observedAt),
    Date.parse(OBSERVED_1),
    '证据 observedAt 必须保留原时刻（不编造）',
  );
  const evidenceByText = candidate.evidences.find((evidence) => evidence && evidence.text === payload.evidences[1].text);
  assert.ok(evidenceByText, '带 text 的证据条目必须保留 text，实际=' + JSON.stringify(candidate.evidences));
  assert.equal(
    Date.parse(evidenceByText.observedAt),
    Date.parse(OBSERVED_2),
    '证据 observedAt 必须保留原时刻（不编造）',
  );

  // 时效：ISO 字符串，且与输入同一时刻（不接受编造默认时效）
  assert.equal(typeof candidate.freshUntil, 'string', 'candidate.freshUntil 必须是 ISO 字符串，实际=' + JSON.stringify(candidate.freshUntil));
  assert.equal(
    Date.parse(candidate.freshUntil),
    Date.parse(payload.freshUntil),
    'candidate.freshUntil 必须与输入同一时刻（不编造）',
  );

  // 成功时无拒绝原因
  assert.ok(
    candidate.reasonCode === null || candidate.reasonCode === undefined,
    '通过时 reasonCode 必须为空（null 或缺省），实际=' + JSON.stringify(candidate.reasonCode),
  );

  // 读回：listCandidates 字段齐全（入池与返回值一致）
  const back = await candidateById(actor, candidate.id, 'a/读回');
  assert.equal(back.fact, payload.fact, '读回 fact 必须与入池一致');
  assert.equal(
    Array.isArray(back.evidences) ? back.evidences.length : -1,
    2,
    '读回 evidences 必须完整 2 条，实际=' + JSON.stringify(back.evidences),
  );
  assert.equal(
    Date.parse(back.freshUntil),
    Date.parse(payload.freshUntil),
    '读回 freshUntil 必须与入池一致',
  );

  // 多条合法候选：id 不同且累积入池（候选池不是「只留最后一条」）
  const secondPayload = validPayload({ fact: payload.fact + '（第二条候选）' });
  const second = await admit('a/第二条合法候选', { actor, source: SOURCE, payload: secondPayload });
  assert.equal(second.ok, true, '第二条合法候选也必须通过，实际=' + JSON.stringify(second).slice(0, 300));
  assert.notEqual(second.candidate.id, candidate.id, '不同事实的两条候选 id 必须不同');
  assert.equal((await candidatesOf(actor)).length, 2, '两条合法候选都应入池');
});

// ==================================================================================
// b) 无证据 → 拒绝 reasonCode=no_evidence（不得入池）
// ==================================================================================
test('M-01-b 无证据 → 拒绝 reasonCode=no_evidence，不得入池', async () => {
  const actor = 'm01-b';
  const base = validPayload({ fact: 'M-01 无证据候选：据说某模型下周发布' });

  const empty = await admit('b/evidences 空数组', {
    actor, source: SOURCE, payload: { ...base, evidences: [] },
  });
  assertRejected(empty, 'no_evidence', 'b/evidences 空数组');

  const missing = await admit('b/缺 evidences 字段', {
    actor, source: SOURCE, payload: { fact: base.fact, freshUntil: base.freshUntil },
  });
  assertRejected(missing, 'no_evidence', 'b/缺 evidences 字段');

  const nulled = await admit('b/evidences=null', {
    actor, source: SOURCE, payload: { ...base, evidences: null },
  });
  assertRejected(nulled, 'no_evidence', 'b/evidences=null');

  // 不静默：一次都没入池
  const pool = await candidatesOf(actor);
  assert.equal(pool.length, 0, '无证据候选不得入池（实际池=' + JSON.stringify(pool.map((item) => item && item.id)) + '）');
  assert.equal(
    pool.some((item) => item && item.fact === base.fact),
    false,
    '无证据候选不得以任何形式留在池中（不静默丢弃成记录）',
  );
});

// ==================================================================================
// c) 无时效 → 拒绝 reasonCode=no_freshness（不得入池）
// ==================================================================================
test('M-01-c 无时效 → 拒绝 reasonCode=no_freshness，不得入池', async () => {
  const actor = 'm01-c';
  const base = validPayload({ fact: 'M-01 无时效候选：某来源称模型能力升级' });

  const missing = await admit('c/缺 freshUntil 字段', {
    actor, source: SOURCE, payload: { fact: base.fact, evidences: base.evidences },
  });
  assertRejected(missing, 'no_freshness', 'c/缺 freshUntil 字段');

  const nulled = await admit('c/freshUntil=null', {
    actor, source: SOURCE, payload: { ...base, freshUntil: null },
  });
  assertRejected(nulled, 'no_freshness', 'c/freshUntil=null');

  const emptyString = await admit('c/freshUntil 空串', {
    actor, source: SOURCE, payload: { ...base, freshUntil: '' },
  });
  assertRejected(emptyString, 'no_freshness', 'c/freshUntil 空串');

  // 垃圾时间不是时效：不得编造一个默认时效放行
  const garbage = await admit('c/freshUntil 不可解析', {
    actor, source: SOURCE, payload: { ...base, freshUntil: 'not-a-date' },
  });
  assertRejected(garbage, 'no_freshness', 'c/freshUntil 不可解析');

  const pool = await candidatesOf(actor);
  assert.equal(pool.length, 0, '无时效候选不得入池（实际池=' + JSON.stringify(pool.map((item) => item && item.id)) + '）');
});

// ==================================================================================
// d) 空 fact → 拒绝 reasonCode=empty_fact（不得入池）
// ==================================================================================
test('M-01-d 空 fact → 拒绝 reasonCode=empty_fact，不得入池', async () => {
  const actor = 'm01-d';
  const base = validPayload();

  const missing = await admit('d/缺 fact 字段', {
    actor, source: SOURCE, payload: { evidences: base.evidences, freshUntil: base.freshUntil },
  });
  assertRejected(missing, 'empty_fact', 'd/缺 fact 字段');

  const emptyString = await admit('d/fact 空串', {
    actor, source: SOURCE, payload: { ...base, fact: '' },
  });
  assertRejected(emptyString, 'empty_fact', 'd/fact 空串');

  const whitespace = await admit('d/fact 纯空白', {
    actor, source: SOURCE, payload: { ...base, fact: '   \n\t ' },
  });
  assertRejected(whitespace, 'empty_fact', 'd/fact 纯空白');

  const pool = await candidatesOf(actor);
  assert.equal(pool.length, 0, '空 fact 候选不得入池（实际池=' + JSON.stringify(pool.map((item) => item && item.id)) + '）');
});

// ==================================================================================
// e) 拒绝不静默：三种拒绝都带 ok:false + code + reasonCode + message，且不落池/不伪造
// ==================================================================================
test('M-01-e 拒绝显式：ok:false + code=\'admission.rejected\' + reasonCode 枚举 + 非空 message', async () => {
  const actor = 'm01-e';
  const base = validPayload({ fact: 'M-01 拒绝口径候选' });

  const cases = [
    ['e/no_evidence', 'no_evidence', { ...base, evidences: [] }],
    ['e/no_freshness', 'no_freshness', { fact: base.fact, evidences: base.evidences }],
    ['e/empty_fact', 'empty_fact', { ...base, fact: '  ' }],
  ];
  const results = [];
  for (const [label, reasonCode, payload] of cases) {
    const result = await admit(label, { actor, source: SOURCE, payload });
    assertRejected(result, reasonCode, label);
    // 拒绝回执不得带 id：不静默落库、不返回「假 id」
    assert.equal(result.id, undefined, label + '：拒绝回执不得带 id（不得静默入库），实际=' + JSON.stringify(result.id));
    results.push(result.reasonCode);
  }
  // 三种拒绝原因互不混淆（各缺陷映射到自己的 reasonCode）
  assert.deepEqual(results, ['no_evidence', 'no_freshness', 'empty_fact'], '三种缺陷必须映射到各自的 reasonCode');
  // 拒绝后池仍为空
  assert.equal((await candidatesOf(actor)).length, 0, '被拒候选不得入池（不静默丢弃成记录）');

  // 拒绝不污染后续合法准入：同一 actor 池恢复可用
  const ok = await admit('e/拒绝后合法候选', { actor, source: SOURCE, payload: base });
  assert.equal(ok.ok, true, '拒绝不得污染后续合法准入，实际=' + JSON.stringify(ok).slice(0, 300));
  assert.equal((await candidatesOf(actor)).length, 1, '拒绝后只应留下那一条合法候选');
});

// ==================================================================================
// f) actor 隔离：listCandidates 只回本 actor 的候选（不串号）
// ==================================================================================
test('M-01-f listCandidates 按 actor 隔离：各自只读回自己的候选', async () => {
  const actorA = 'm01-f-a';
  const actorB = 'm01-f-b';
  const payloadA = validPayload({ fact: 'M-01 actor A 的候选事实' });
  const payloadB = validPayload({ fact: 'M-01 actor B 的候选事实' });

  const admittedA = await admit('f/actor A', { actor: actorA, source: SOURCE, payload: payloadA });
  const admittedB = await admit('f/actor B', { actor: actorB, source: SOURCE, payload: payloadB });
  assert.equal(admittedA.ok, true);
  assert.equal(admittedB.ok, true);

  const poolA = await candidatesOf(actorA);
  const poolB = await candidatesOf(actorB);
  assert.equal(poolA.length, 1, 'actor A 只应读回自己的 1 条候选，实际=' + JSON.stringify(poolA.map((item) => item && item.id)));
  assert.equal(poolB.length, 1, 'actor B 只应读回自己的 1 条候选，实际=' + JSON.stringify(poolB.map((item) => item && item.id)));
  assert.equal(poolA[0].id, admittedA.candidate.id, 'actor A 读回的必须是自己刚准入的候选');
  assert.equal(poolB[0].id, admittedB.candidate.id, 'actor B 读回的必须是自己刚准入的候选');
  assert.equal(poolA[0].fact, payloadA.fact, 'actor A 的候选事实不得被串到别人池里');
  assert.equal(poolB[0].fact, payloadB.fact, 'actor B 的候选事实不得被串到别人池里');

  // 无候选的 actor：空池（不得返回全局池）
  assert.equal((await candidatesOf('m01-f-none')).length, 0, '无候选 actor 必须读回空数组，不得返回全局池');
});
