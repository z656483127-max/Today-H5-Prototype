// ds-post-four-hashes.test.mjs —— 收敛后第二批反例（TDD 红灯）：A5 四哈希统一留痕
// 基线：5aa5294（给定基线：全量 1794 绿；27 组冻结反例中 23 绿 + 4 红[post A/H]；
//       HEAD ed57a2a 仅 public/today-mindmap.html 实时化，不涉本文件链路）。
// 用途：TDD 红灯——现在应失败（全仓无 fourHashes.js / computeFourHashes / verifyHashChain；
//       memory 版本快照与 events 记录都没有统一生成、持久化、可校验的四哈希；属「功能未做」，
//       不是夹具/语法错误）；Codex 按本文件头契约接线后，同一命令应转绿。
//       本文件只冻结验收口径：只写测试文件，不改产品代码、不改 package.json、不启服务、不联网、
//       不写仓库 data/（所有存储指向临时目录）。
//
// 【目标行为（A5 · 四哈希统一留痕）】数据改动留「四哈希链」：content（内容）/ parent（父版本）/
//   version（版本）/ audit（审计）四类哈希，统一在一处生成并随记录持久化；读回可校验链
//   （parent 哈希 == 前版本 content 哈希）；被篡改可被识别（重算不匹配）。
//
// 【现状（只读确认 @5aa5294）——为什么本文件现在应红】
//   · server/tomorrow/fourHashes.js 不存在；全仓无 computeFourHashes / verifyHashChain 导出。
//   · 散列字段分散：server/tomorrow/events/identity.js 的 hash16（sha256 前 16 hex）、
//     server/tomorrow/calendarRelation.js 的 sha256、candidatePipeline.js 等各自算各自的摘要，
//     没有「内容/父版本/版本/审计」四类统一口径，也没有跨版本链。
//   · server/tomorrow/memory.js 的 appendMemoryVersion 只写 {version,text,changedAt,op,title} 快照，
//     无 hashes；getMemoryHistory / get 读回也没有 hashes 字段，无法校验 parent 链。
//   · server/tomorrow/events/record.js 的 recordEvent 返回 {ok,eventId,identityKey,supersedes,linkMode}，
//     无 hashes；server/tomorrow/discovery/eventReader.js 的 listEventsFor 映射也没有 hashes。
//   因此 0/a/b/c/d/e/f/g 红（缺功能），h 绿（既有记忆/事件/版本链基础语义护栏）→ 8 红 1 绿。
//
// 【冻结契约（Codex 按此实现；本文件是 A5 的唯一验收口径）】
//
// 0) 模块位置与导出（统一在一处生成——不接受散落在既有文件里各写一份）：
//    新建 server/tomorrow/fourHashes.js，并导出：
//      computeFourHashes({ content, parentContent, version, actor, at }) → 见 1)
//      verifyHashChain({ record, prevContent })                          → 见 2)
//    同步函数即可（测试不 await，调用方仍可安全 await 非 Promise 返回值）。
//    既有模块导出与行为必须保持不变（h 组护栏）。
//
// 1) computeFourHashes（纯函数，不读墙钟、不读写存储、不抛异常）：
//    成功 { ok:true, hashes:{ contentHash, parentHash, versionHash, auditHash } }
//      · 四个哈希均为小写 sha256 hex（/^[0-9a-f]{64}$/）；
//      · parentHash 的定义 = 「前版本 contentHash」：parentContent 为 string 时，
//          parentHash === computeFourHashes({content: parentContent, …}).contentHash
//          （parentHash 与 contentHash 必须是同一个内容哈希函数作用于父内容，否则链等式不成立）；
//        parentContent 缺省/null（创世）时，parentHash = 固定创世哨兵（确定性 64 hex，
//          且不得等于「父内容为空串」的 parentHash）；
//        因此 content === parentContent（同文父子）时 contentHash === parentHash 属链语义（预期，不是缺陷）；
//      · 对常规记录（content !== parentContent）四类哈希互不相同；
//      · 字段独立（每类哈希只由自己的输入决定，不得互相污染）：
//          contentHash 仅由 content 决定（同 content、不同 version/actor/at/parentContent → 相同）
//          parentHash  仅由 parentContent 决定（= 父内容的内容哈希；null → 创世哨兵）
//          versionHash 仅由 version 决定
//          auditHash   仅由 actor + at 决定
//      · 确定性：同一入参两次调用结果 deepEqual；无随机数、无调用次数/顺序依赖。
//    入参口径：
//      · content：string（允许空串 ''；非 string 拒绝）；
//      · version：正整数（Number.isSafeInteger 且 >= 1）；
//      · actor：非空字符串（trim 后非空）；
//      · at：有限数字 epoch ms，或可被 Date.parse 解析的字符串；
//            统一归一化为 new Date(at).toISOString()（ISO 8601 UTC 毫秒串）参与哈希
//            （同一时刻的 epoch ms 与 ISO 字符串必须得到同一组哈希）；
//            at 缺失/NaN/Infinity/空串/非法串一律拒绝——禁止用 Date.now() 兜底；
//      · parentContent：缺省或 null = 无父版本（创世）；string = 父版本内容；
//            空串 '' 是合法父内容，且其 parentHash 必须与「无父」不同；其他类型拒绝。
//    失败 { ok:false, code:'four_hashes.invalid_input', message:<非空> }（fail-closed，不抛异常）。
//
// 2) verifyHashChain（只读校验，不抛异常）：
//    record = { content, version, actor, at, hashes:{ contentHash, parentHash, versionHash, auditHash } }
//    · 用 computeFourHashes({ content, parentContent: prevContent ?? null, version, actor, at })
//      重算四哈希，按 content → parent → version → audit 顺序逐项比较，第一处不匹配即定位：
//        成功一致       → { ok:true, valid:true }（不得出现 brokenAt 或 brokenAt 为 null）
//        内容不匹配     → { ok:true, valid:false, brokenAt:'content' }
//        父链不匹配     → { ok:true, valid:false, brokenAt:'parent' }
//        版本不匹配     → { ok:true, valid:false, brokenAt:'version' }
//        审计不匹配     → { ok:true, valid:false, brokenAt:'audit' }
//    · prevContent 语义：
//        缺省（undefined）→ 跳过 parent 比较（无法证明链断；valid 可为 true，不得报 'parent'）；
//        显式 null        → 按「无父版本」重算校验（创世记录应为 valid；带父记录校验时 → 'parent'）；
//        string           → 必须等于该父版本内容，否则 'parent'。
//    · record 形状/字段非法（缺 content/version/actor/at/hashes 或哈希不是 64 hex、
//      at 不可解析等）→ { ok:false, code:'four_hashes.invalid_record', message:<非空> }（不抛异常）。
//
// 3) memory 版本链集成（A5 的版本链落点；纯函数 appendMemoryVersion 内部统一生成）：
//    · appendMemoryVersion(state, fact, op, previousFact) 必须：
//        a. 调用 computeFourHashes 生成四哈希，入参：
//             content       = fact.text
//             parentContent = previousFact ? previousFact.text : null
//             version       = fact.version
//             actor         = fact.actor
//             at            = 本次版本快照 changedAt 对应的 epoch ms（Date.parse(changedAt)）
//        b. 把 hashes 挂到本次版本快照（state.histories[].versions.at(-1).hashes）；
//        c. 把同一份 hashes 挂到当前事实对象（fact.hashes），使 get() 读回可见；
//           （同一处生成，不允许读时重算成第二套口径。）
//    · getMemoryHistory({actor,factId}) 返回的每个 versions[i] 都带 hashes（四字段 sha256 hex）；
//      且 versions[i>=1].hashes.parentHash === versions[i-1].hashes.contentHash；
//    · get(actor,factId) 返回 fact.hashes，且与历史尾部版本的 hashes 完全一致；
//    · 持久化：memory.json 中当前事实与历史版本都含 hashes（写时落盘，不是读时临时算）；
//    · 单一来源校验：落盘 hashes 必须逐字段等于 computeFourHashes 按上述入参重算的结果；
//    · 读路径不得因哈希不匹配拒绝读取：被篡改后 get / getMemoryHistory 仍 ok:true
//      （篡改识别由 verifyHashChain 负责，不得把哈希校验塞进读取端变成 storage_error）；
//    · 旧数据（无 hashes 的历史事实）仍可正常读取（不得报错）。
//
// 4) events 记录集成（events/record 写入时附带四哈希 → 记录读取时返回 hashes 字段）：
//    · recordEvent 成功结果增加 hashes（四字段 sha256 hex）；
//    · 事件落库后经 listEventsFor(actor,{feedbackIds:'[]'}) 读回的事件对象带 hashes，
//      且与 recordEvent 返回的 hashes 完全一致（持久化，不是只在返回值里算一次）；
//    · 事件四哈希入参（本文件只冻结「新建事件」口径）：
//        content       = text（text 为 null 时按 ''）
//        parentContent = null（事件不以 content 父链串接；跨事件链属后续批次，本文件不验收）
//        version       = 1（新建事件的 revision 口径）
//        actor         = 事件 actor
//        at            = Date.parse(读回记录的 recorded_at)
//    · 单一来源校验：读回 hashes 等于 computeFourHashes 按上述入参重算的结果；
//    · verifyHashChain({record:{content:读回 text, version:1, actor, at, hashes}, prevContent:null})
//      → ok:true, valid:true；
//    · 既有事件字段（event_id/channel/text/tags/identity_key/观察计数等）与既有行为不变。
//
// 5) 边界（本文件不验收 / 不冻结）：
//    · HTTP 路由、前端展示、「谁在何时调用」的接线；不冻结哈希的具体拼接字符串/前缀（只冻结
//      字段独立、确定性、链等式（parentHash == 前版本 contentHash）、篡改定位等可观测性质，不硬编码任何摘要值）；
//    · 不冻结 events 的存储实现（新增列还是塞进既有结构由实现决定，只要求读回 hashes 字段）；
//    · 不冻结 titles 是否参与 content 哈希；不冻结 nightly_refresh/nightly_compress 等
//      appendMemoryVersion 调用点的额外语义（本文件只验收 create/update 版本链）；
//    · 不冻结跨 actor 的链、跨事实的链、事件之间链；不冻结签名/密钥（本文件只验收「重算不匹配」）。
//
// 【反例断言（0 + a–g 红、h 绿，共 9 组）】
//   0) 契约存在性：server/tomorrow/fourHashes.js 可加载且导出 computeFourHashes / verifyHashChain —— 现在红
//   a) 四哈希形状：常规记录 4 个互不相同的 64 hex；parentHash 等于父内容的 contentHash（同文父子时相等，
//      链语义）；四类哈希字段独立（内容/父/版本/审计各管各的）—— 现在红
//   b) 确定性与 fail-closed：同入参 deepEqual；epoch ms 与 ISO 同刻同哈希；content=''/创世/空父语义；
//      非法 content/version/actor/at/parentContent → four_hashes.invalid_input 且不抛 —— 现在红
//   c) 版本链校验：创世/子版本 valid:true；parentHash == 前版本 contentHash；错误父内容/显式无父 → 'parent'；
//      缺省 prevContent 跳过父检查；非法 record → four_hashes.invalid_record 且不抛 —— 现在红
//   d) 篡改检测：改 content/version/actor/at/父内容 → valid:false + brokenAt 精确定位；多处坏按顺序定位 —— 现在红
//   e) memory 版本链集成：save(create/update) 后 get 与 getMemoryHistory 带 hashes；v2.parentHash==v1.contentHash；
//      落盘 memory.json 带 hashes；等于 computeFourHashes 重算；appendMemoryVersion 直调同源 —— 现在红
//   f) memory 篡改识别：改 memory.json 正文后读取仍成功（不得 storage_error），重算不匹配 →
//      verifyHashChain valid:false + brokenAt:'content'；篡改父版本 contentHash → 链断可识别 —— 现在红
//   g) events 集成：recordEvent 返回 hashes；listEventsFor 读回带同一 hashes；等于重算；verify valid —— 现在红
//   h) 回归护栏（应恒绿）：memory save/get/update/CAS/history 基础语义不变；appendMemoryVersion 直调基础语义不变；
//      recordEvent/listEventsFor 基础字段与读回不变 —— 现在绿
//
// 现状预测（@5aa5294）：0/a/b/c/d/e/f/g 红（模块不存在 + 两处集成缺失），h 绿 → 8 红 1 绿。
// 运行（仓库根）：node --test server/tomorrow/ds-post-four-hashes.test.mjs
// 接绿要求（Codex）：按上述契约实现 fourHashes.js 与两处集成后，把本文件挂进 package.json 的测试列表
//   （本文件不改 package.json）。
// =========================================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-post-four-hashes-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（本文件不写仓库 data/）----
const MEMORY_DEFAULT_PATH = path.join(dir, 'memory.json');
const MEMORY_E_PATH = path.join(dir, 'memory-e.json');
const MEMORY_F_PATH = path.join(dir, 'memory-f.json');
const MEMORY_G_PATH = path.join(dir, 'memory-g.json');
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = MEMORY_DEFAULT_PATH;
process.env.TOMORROW_AUTHN_ENABLED = '0'; // 演示单 owner 边界（非账号模式）
process.env.SCHEDULER_ENABLED = '0'; // 不得启动任何真实定时器
process.env.P5_SESSION_SECRET = 'ds-post-four-hashes-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED; // 不启用候选管道（publish 分支不参与本文件）
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// store/sqlite 的迁移目录按 process.cwd() 解析：统一从仓库根执行。
if (process.cwd() !== ROOT) process.chdir(ROOT);

// a9-event-behavior.test.mjs 同款：events 依赖链里有 `@/` 与 `next/server` 解析（只读复用）。
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

test.after(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    /* ignore（sqlite 句柄未关时 Windows 上可能 EPERM；临时目录由系统回收） */
  }
});

const toUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);
const preview = (value) => {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > 400 ? text.slice(0, 400) + '…' : text;
  } catch (_) {
    return String(value);
  }
};

// ---------------- 模块探测（A5 未接线时，每个用例给「❌ 待接线」红字，而不是文件级崩溃） ----------------
const FOUR_HASHES_REL = 'server/tomorrow/fourHashes.js';
const FOUR_HASHES_ABS = path.join(ROOT, FOUR_HASHES_REL);
let fourHashes = null;
let fourHashesDetail = '';
{
  if (!fs.existsSync(FOUR_HASHES_ABS)) fourHashesDetail = FOUR_HASHES_REL + '（文件不存在）';
  else {
    try {
      fourHashes = await import(pathToFileURL(FOUR_HASHES_ABS).href);
    } catch (error) {
      fourHashesDetail = FOUR_HASHES_REL + '（加载失败：' + firstLine(error) + '）';
    }
    if (fourHashes && (typeof fourHashes.computeFourHashes !== 'function' || typeof fourHashes.verifyHashChain !== 'function')) {
      fourHashesDetail = FOUR_HASHES_REL + '（导出缺失；实际导出=' + Object.keys(fourHashes).join(',') + '）';
      fourHashes = null;
    }
  }
}

function requireFourHashes() {
  assert.ok(
    fourHashes && typeof fourHashes.computeFourHashes === 'function' && typeof fourHashes.verifyHashChain === 'function',
    '❌ 待接线：A5 四哈希统一留痕未实现——未找到可用的 ' + FOUR_HASHES_REL + '（' + (fourHashesDetail || '未知原因') + '）。' +
      '契约：新建 ' + FOUR_HASHES_REL + ' 并导出 computeFourHashes({content,parentContent,version,actor,at}) → ' +
      "{ok:true,hashes:{contentHash,parentHash,versionHash,auditHash}}（四类 sha256 hex、域分隔、字段独立、确定性）与 " +
      'verifyHashChain({record,prevContent}) → {ok:true,valid:boolean,brokenAt?}（重算比对，篡改定位 content/parent/version/audit）。',
  );
  return fourHashes;
}

// ---------------- 既有基线模块（只读使用，护栏见 h 组） ----------------
const MEMORY = await import(toUrl('server/tomorrow/memory.js'));
// 先触发 store 打开与迁移（tomorrow_events 表由迁移创建），与 a9-event-behavior.test.mjs 同口径。
const STORE_MOD = await import(toUrl('server/store/index.js'));
try { STORE_MOD.store.tasks.list({ limit: 1 }); } catch (_) { /* 只触发初始化 */ }
const { recordEvent } = await import(toUrl('server/tomorrow/events/record.js'));
const { listEventsFor } = await import(toUrl('server/tomorrow/discovery/eventReader.js'));

// ---------------- 常量与通用断言 ----------------
const FOUR_FIELDS = Object.freeze(['contentHash', 'parentHash', 'versionHash', 'auditHash']);
const SHA256_HEX = /^[0-9a-f]{64}$/;
const T1 = Date.parse('2026-05-01T00:00:00.000Z');
const T2 = Date.parse('2026-05-02T00:00:00.000Z');
const T3 = Date.parse('2026-05-03T00:00:00.000Z');
const ACTOR = 'a5-four-hashes';

function assertHashesShape(hashes, label) {
  assert.ok(hashes && typeof hashes === 'object' && !Array.isArray(hashes), label + '：hashes 必须为对象；实际=' + preview(hashes));
  for (const field of FOUR_FIELDS) {
    assert.ok(
      typeof hashes[field] === 'string' && SHA256_HEX.test(hashes[field]),
      label + '：hashes.' + field + ' 必须是小写 64 位 sha256 hex；实际=' + preview(hashes[field]),
    );
  }
  return hashes;
}

// 常规记录（content !== parentContent）四类哈希互不相同
function assertFourDistinct(hashes, label) {
  assertHashesShape(hashes, label);
  assert.equal(new Set(FOUR_FIELDS.map((field) => hashes[field])).size, 4,
    label + '：常规记录四类哈希必须互不相同（避免同值混淆）；实际=' + preview(hashes));
  return hashes;
}

// computeFourHashes 统一入口：不得抛异常（fail-closed 显式返回）
function callCompute(args, label) {
  const mod = requireFourHashes();
  try {
    return mod.computeFourHashes(args);
  } catch (error) {
    assert.fail(label + '：computeFourHashes 不得抛异常，必须显式返回 {ok,...}；实际抛出：' + firstLine(error));
  }
}

function computeOk(args, label) {
  const result = callCompute(args, label);
  assert.ok(result && result.ok === true, label + '：computeFourHashes 应成功；实际=' + preview(result));
  return assertHashesShape(result.hashes, label);
}

// verifyHashChain 统一入口：不得抛异常
function callVerify(args, label) {
  const mod = requireFourHashes();
  try {
    return mod.verifyHashChain(args);
  } catch (error) {
    assert.fail(label + '：verifyHashChain 不得抛异常，必须显式返回 {ok,...}；实际抛出：' + firstLine(error));
  }
}

const chainRecord = (content, version, actor, at, hashes) => ({ content, version, actor, at, hashes });

// ---------------- 夹具：memory store（临时文件 + 可控时钟） ----------------
function makeMemoryFixture(filePath) {
  let now = T1;
  const store = MEMORY.createMemoryStore({ filePath, now: () => now });
  return {
    store,
    filePath,
    setNow(value) { now = value; },
    seed(actor, text, scope = 'global') {
      const saved = store.save(actor, { text, scope });
      assert.equal(saved.ok, true, '夹具：seed 记忆失败 ' + actor + ' → ' + preview(saved));
      return saved.fact;
    },
  };
}

function updateFixture(fixture, actor, fact, text) {
  const saved = fixture.store.save(actor, { factId: fact.factId, version: fact.version, text, scope: 'global' });
  assert.equal(saved.ok, true, '夹具：更新记忆失败 ' + actor + ' → ' + preview(saved));
  return saved.fact;
}

const readJsonFile = (filePath) => JSON.parse(fs.readFileSync(filePath, 'utf8'));

// =========================================================================================
// 0) 契约存在性
// =========================================================================================
test('0) 契约存在性：server/tomorrow/fourHashes.js 导出 computeFourHashes / verifyHashChain', () => {
  requireFourHashes();
  assert.equal(typeof fourHashes.computeFourHashes, 'function', 'fourHashes.computeFourHashes 必须是函数');
  assert.equal(typeof fourHashes.verifyHashChain, 'function', 'fourHashes.verifyHashChain 必须是函数');
});

// =========================================================================================
// a) 四哈希形状 + 链函数语义 + 字段独立
// =========================================================================================
test('a) 四哈希形状与独立性：常规记录 4 个互不相同 64 hex；parentHash 等于父内容 contentHash；内容/父/版本/审计各管各的', () => {
  const base = { content: '版本内容甲', parentContent: '父内容乙', version: 2, actor: ACTOR, at: T2 };
  const hashes = computeOk(base, 'a-基准');
  assertFourDistinct(hashes, 'a-基准');
  assert.deepEqual(Object.keys(hashes).filter((key) => FOUR_FIELDS.includes(key)).sort(), [...FOUR_FIELDS].sort(),
    'a-基准：hashes 必须含且仅需含四类字段；实际=' + preview(hashes));

  // parentHash 的链语义：等于「父内容的 contentHash」（同一内容哈希函数作用于 parentContent）
  const parentAsContent = computeOk({ content: base.parentContent, parentContent: null, version: 1, actor: ACTOR, at: T1 }, 'a-父内容当内容');
  assert.equal(hashes.parentHash, parentAsContent.contentHash,
    'a-链语义：parentHash 必须等于父内容自身的 contentHash（parentHash == 前版本 contentHash 的前提）；实际='
      + hashes.parentHash + ' vs ' + parentAsContent.contentHash);

  // 同文父子：content === parentContent 时 contentHash === parentHash 属链语义（预期，不是缺陷）
  const sameText = computeOk({ content: '同一句话', parentContent: '同一句话', version: 1, actor: ACTOR, at: T1 }, 'a-同文父子');
  assert.equal(sameText.contentHash, sameText.parentHash,
    'a-同文父子：content === parentContent 时 contentHash 必须等于 parentHash（parentHash 就是父内容的内容哈希）；实际='
      + preview(sameText));

  // 字段独立：contentHash 只由 content 决定（换 version/actor/at/parentContent 不变）
  const versionTwin = computeOk({ ...base, version: 9 }, 'a-版本孪生');
  assert.equal(versionTwin.contentHash, hashes.contentHash, 'a-版本孪生：content 相同 → contentHash 必须相同');
  assert.equal(versionTwin.parentHash, hashes.parentHash, 'a-版本孪生：parentContent 相同 → parentHash 必须相同');
  assert.equal(versionTwin.auditHash, hashes.auditHash, 'a-版本孪生：actor+at 相同 → auditHash 必须相同');
  assert.notEqual(versionTwin.versionHash, hashes.versionHash, 'a-版本孪生：version 不同 → versionHash 必须不同');

  const actorTwin = computeOk({ ...base, actor: 'another-actor' }, 'a-操作人孪生');
  assert.equal(actorTwin.contentHash, hashes.contentHash, 'a-操作人孪生：content 相同 → contentHash 必须相同');
  assert.equal(actorTwin.parentHash, hashes.parentHash, 'a-操作人孪生：parentContent 相同 → parentHash 必须相同');
  assert.equal(actorTwin.versionHash, hashes.versionHash, 'a-操作人孪生：version 相同 → versionHash 必须相同');
  assert.notEqual(actorTwin.auditHash, hashes.auditHash, 'a-操作人孪生：actor 不同 → auditHash 必须不同');

  const atTwin = computeOk({ ...base, at: T2 + 1 }, 'a-时间孪生');
  assert.equal(atTwin.contentHash, hashes.contentHash, 'a-时间孪生：content 相同 → contentHash 必须相同');
  assert.equal(atTwin.versionHash, hashes.versionHash, 'a-时间孪生：version 相同 → versionHash 必须相同');
  assert.notEqual(atTwin.auditHash, hashes.auditHash, 'a-时间孪生：at 不同 → auditHash 必须不同');

  const contentTwin = computeOk({ ...base, content: '版本内容丙' }, 'a-内容孪生');
  assert.notEqual(contentTwin.contentHash, hashes.contentHash, 'a-内容孪生：content 不同 → contentHash 必须不同');
  assert.equal(contentTwin.parentHash, hashes.parentHash, 'a-内容孪生：parentHash 不得被 content 污染');
  assert.equal(contentTwin.versionHash, hashes.versionHash, 'a-内容孪生：versionHash 不得被 content 污染');
  assert.equal(contentTwin.auditHash, hashes.auditHash, 'a-内容孪生：auditHash 不得被 content 污染');

  const parentTwin = computeOk({ ...base, parentContent: '父内容丁' }, 'a-父内容孪生');
  assert.notEqual(parentTwin.parentHash, hashes.parentHash, 'a-父内容孪生：parentContent 不同 → parentHash 必须不同');
  assert.equal(parentTwin.contentHash, hashes.contentHash, 'a-父内容孪生：contentHash 不得被父内容污染');
  assert.equal(parentTwin.versionHash, hashes.versionHash, 'a-父内容孪生：versionHash 不得被父内容污染');
  assert.equal(parentTwin.auditHash, hashes.auditHash, 'a-父内容孪生：auditHash 不得被父内容污染');
});

// =========================================================================================
// b) 确定性 + fail-closed 输入校验
// =========================================================================================
test('b) 确定性与 fail-closed：同入参 deepEqual；epoch/ISO 同刻同哈希；非法输入显式 four_hashes.invalid_input', () => {
  const args = { content: '确定性内容', parentContent: '确定性父内容', version: 3, actor: ACTOR, at: T3 };
  const first = computeOk(args, 'b-第一次');
  const second = computeOk({ ...args }, 'b-第二次');
  assert.deepEqual(second, first, 'b：同一入参两次调用必须 deepEqual（无随机/无墙钟/无调用计数污染）');

  // 同一时刻的 epoch ms 与 ISO 字符串必须得到同一组哈希（at 归一化口径）
  const iso = computeOk({ ...args, at: '2026-05-03T00:00:00.000Z' }, 'b-ISO 入参');
  assert.deepEqual(iso, first, 'b：at 的 epoch ms 与 ISO 字符串同刻时必须同哈希（统一归一化）');
  const epochZero = computeOk({ content: '零时刻', version: 1, actor: ACTOR, at: 0 }, 'b-at=0');
  assertHashesShape(epochZero, 'b-at=0（0 是合法 at，不得当缺失）');

  // content 允许空串
  const emptyContent = computeOk({ content: '', parentContent: null, version: 1, actor: ACTOR, at: T1 }, 'b-空内容');
  assertHashesShape(emptyContent, 'b-空内容');

  // 创世（parentContent 缺省/null）与「父内容为空串」必须可区分
  const genesis = computeOk({ content: '内容X', parentContent: null, version: 1, actor: ACTOR, at: T1 }, 'b-创世');
  const emptyParent = computeOk({ content: '内容X', parentContent: '', version: 1, actor: ACTOR, at: T1 }, 'b-空父内容');
  assert.notEqual(emptyParent.parentHash, genesis.parentHash,
    'b：空串父内容与「无父版本」必须产生不同 parentHash（不得把 null 与 "" 混为一谈）');

  // fail-closed：非法入参一律 {ok:false, code:'four_hashes.invalid_input', message:非空}，且不抛异常
  const valid = { content: '合法内容', parentContent: '合法父内容', version: 2, actor: ACTOR, at: T2 };
  const invalidCases = [
    ['content 非字符串', { ...valid, content: 123 }],
    ['content 缺失', { ...valid, content: undefined }],
    ['version=0', { ...valid, version: 0 }],
    ['version=1.5', { ...valid, version: 1.5 }],
    ['version 字符串', { ...valid, version: '2' }],
    ['version 缺失', { ...valid, version: undefined }],
    ['actor 空串', { ...valid, actor: '' }],
    ['actor 纯空白', { ...valid, actor: '   ' }],
    ['actor 非字符串', { ...valid, actor: 42 }],
    ['at 缺失', { ...valid, at: undefined }],
    ['at=NaN', { ...valid, at: NaN }],
    ['at=Infinity', { ...valid, at: Infinity }],
    ['at 空串', { ...valid, at: '' }],
    ['at 非法字符串', { ...valid, at: 'not-a-time' }],
    ['parentContent 数字', { ...valid, parentContent: 42 }],
    ['parentContent 对象', { ...valid, parentContent: { text: 'x' } }],
  ];
  for (const [label, patch] of invalidCases) {
    const result = callCompute(patch, 'b-非法输入[' + label + ']');
    assert.equal(result && result.ok, false, 'b-非法输入[' + label + ']：必须显式 ok:false；实际=' + preview(result));
    assert.equal(result.code, 'four_hashes.invalid_input', 'b-非法输入[' + label + ']：code 应为 four_hashes.invalid_input；实际=' + preview(result));
    assert.ok(typeof result.message === 'string' && result.message.trim(), 'b-非法输入[' + label + ']：message 必须非空；实际=' + preview(result));
  }
});

// =========================================================================================
// c) 版本链校验（parentHash == 前版本 contentHash）
// =========================================================================================
test('c) 版本链校验：创世/子版本 valid:true；parentHash 等于前版本 contentHash；错误父/显式无父 → brokenAt:parent', () => {
  const genesisHashes = computeOk({ content: '版本一', parentContent: null, version: 1, actor: ACTOR, at: T1 }, 'c-创世');
  const childHashes = computeOk({ content: '版本二', parentContent: '版本一', version: 2, actor: ACTOR, at: T2 }, 'c-子版本');
  assert.equal(childHashes.parentHash, genesisHashes.contentHash,
    'c：子版本 parentHash 必须等于父版本 contentHash（链关系）；实际 child.parentHash=' + childHashes.parentHash);

  const genesisRecord = chainRecord('版本一', 1, ACTOR, T1, genesisHashes);
  const childRecord = chainRecord('版本二', 2, ACTOR, T2, childHashes);

  // 创世：显式 prevContent:null → valid
  let result = callVerify({ record: genesisRecord, prevContent: null }, 'c-创世校验');
  assert.equal(result && result.ok, true, 'c-创世校验：应 ok:true；实际=' + preview(result));
  assert.equal(result.valid, true, 'c-创世校验：创世记录应 valid:true；实际=' + preview(result));
  assert.ok(result.brokenAt === undefined || result.brokenAt === null, 'c-创世校验：valid 时不得出现 brokenAt；实际=' + preview(result));

  // 创世：不传 prevContent（跳过父检查）→ valid
  result = callVerify({ record: genesisRecord }, 'c-创世缺省父');
  assert.equal(result.valid, true, 'c-创世缺省父：缺省 prevContent 时跳过父检查，应 valid:true；实际=' + preview(result));

  // 子版本：显式 prevContent 正确 → valid
  result = callVerify({ record: childRecord, prevContent: '版本一' }, 'c-子版本校验');
  assert.equal(result.ok, true, 'c-子版本校验：应 ok:true；实际=' + preview(result));
  assert.equal(result.valid, true, 'c-子版本校验：正确父内容应 valid:true；实际=' + preview(result));

  // 子版本：缺省 prevContent → 跳过 parent 比较（不得凭未知报 parent）
  result = callVerify({ record: childRecord }, 'c-子版本缺省父');
  assert.equal(result.ok, true, 'c-子版本缺省父：应 ok:true；实际=' + preview(result));
  assert.equal(result.valid, true, 'c-子版本缺省父：缺省 prevContent 只能跳过 parent 检查，应 valid:true；实际=' + preview(result));

  // 子版本：错误父内容 → parent
  result = callVerify({ record: childRecord, prevContent: '版本一被改' }, 'c-错误父内容');
  assert.equal(result.ok, true, 'c-错误父内容：应 ok:true；实际=' + preview(result));
  assert.equal(result.valid, false, 'c-错误父内容：应 valid:false；实际=' + preview(result));
  assert.equal(result.brokenAt, 'parent', 'c-错误父内容：brokenAt 应为 parent；实际=' + preview(result));

  // 子版本：显式声明无父（prevContent:null）→ 与记录里的父哈希矛盾 → parent
  result = callVerify({ record: childRecord, prevContent: null }, 'c-显式无父');
  assert.equal(result.valid, false, 'c-显式无父：带父记录按无父校验应 valid:false；实际=' + preview(result));
  assert.equal(result.brokenAt, 'parent', 'c-显式无父：brokenAt 应为 parent；实际=' + preview(result));

  // fail-closed：非法 record / 非法哈希 / 非法 at → four_hashes.invalid_record，且不抛异常
  const invalidRecords = [
    ['record 缺失', undefined],
    ['record=null', null],
    ['缺 content', { ...genesisRecord, content: undefined }],
    ['缺 version', { ...genesisRecord, version: undefined }],
    ['缺 actor', { ...genesisRecord, actor: '' }],
    ['缺 at', { ...genesisRecord, at: undefined }],
    ['缺 hashes', { ...genesisRecord, hashes: undefined }],
    ['哈希非 64 hex', { ...genesisRecord, hashes: { ...genesisRecord.hashes, contentHash: 'xyz' } }],
    ['哈希缺失字段', { ...genesisRecord, hashes: { contentHash: genesisRecord.hashes.contentHash } }],
    ['at 非法', { ...genesisRecord, at: 'not-a-time' }],
  ];
  for (const [label, record] of invalidRecords) {
    const bad = callVerify({ record, prevContent: null }, 'c-非法记录[' + label + ']');
    assert.equal(bad && bad.ok, false, 'c-非法记录[' + label + ']：必须显式 ok:false；实际=' + preview(bad));
    assert.equal(bad.code, 'four_hashes.invalid_record', 'c-非法记录[' + label + ']：code 应为 four_hashes.invalid_record；实际=' + preview(bad));
    assert.ok(typeof bad.message === 'string' && bad.message.trim(), 'c-非法记录[' + label + ']：message 必须非空；实际=' + preview(bad));
  }
});

// =========================================================================================
// d) 篡改检测（重算不匹配 + brokenAt 定位）
// =========================================================================================
test('d) 篡改检测：改 content/version/actor/at/父内容 → valid:false + brokenAt 精确定位；多处坏按 content→parent→version→audit 顺序', () => {
  const genesisHashes = computeOk({ content: '版本一', parentContent: null, version: 1, actor: ACTOR, at: T1 }, 'd-创世');
  const childHashes = computeOk({ content: '版本二', parentContent: '版本一', version: 2, actor: ACTOR, at: T2 }, 'd-子版本');
  const childRecord = chainRecord('版本二', 2, ACTOR, T2, childHashes);

  const baseline = callVerify({ record: childRecord, prevContent: '版本一' }, 'd-基线');
  assert.equal(baseline.valid, true, 'd-基线：未篡改记录应 valid:true；实际=' + preview(baseline));

  const tamperCases = [
    ['content', { ...childRecord, content: '版本二被篡改' }, '版本一', 'content'],
    ['parent(prevContent)', { ...childRecord }, '版本一被篡改', 'parent'],
    ['parent(哈希被替换)', { ...childRecord, hashes: { ...childHashes, parentHash: genesisHashes.versionHash } }, '版本一', 'parent'],
    ['version', { ...childRecord, version: 3 }, '版本一', 'version'],
    ['actor', { ...childRecord, actor: 'mallory' }, '版本一', 'audit'],
    ['at', { ...childRecord, at: T2 + 1000 }, '版本一', 'audit'],
  ];
  for (const [label, record, prevContent, expected] of tamperCases) {
    const result = callVerify({ record, prevContent }, 'd-篡改[' + label + ']');
    assert.equal(result && result.ok, true, 'd-篡改[' + label + ']：校验本身应 ok:true；实际=' + preview(result));
    assert.equal(result.valid, false, 'd-篡改[' + label + ']：被篡改记录应 valid:false；实际=' + preview(result));
    assert.equal(result.brokenAt, expected, 'd-篡改[' + label + ']：brokenAt 应为 ' + expected + '；实际=' + preview(result));
  }

  // 多处同时坏：按 content → parent → version → audit 的固定顺序定位第一处
  const multi = callVerify({
    record: { ...childRecord, content: '版本二被篡改', version: 9, actor: 'mallory' },
    prevContent: '版本一',
  }, 'd-多处篡改');
  assert.equal(multi.valid, false, 'd-多处篡改：应 valid:false；实际=' + preview(multi));
  assert.equal(multi.brokenAt, 'content', 'd-多处篡改：content 先坏，应定位 content；实际=' + preview(multi));

  const versionOnly = callVerify({
    record: { ...childRecord, version: 9, actor: 'mallory' },
    prevContent: '版本一',
  }, 'd-版本与审计同时坏');
  assert.equal(versionOnly.brokenAt, 'version', 'd-版本与审计同时坏：version 先于 audit，应定位 version；实际=' + preview(versionOnly));
});

// =========================================================================================
// e) memory 版本链集成
// =========================================================================================
test('e) memory 版本链集成：get/getMemoryHistory 带 hashes；v2.parentHash==v1.contentHash；落盘+重算同源；appendMemoryVersion 直调同源', () => {
  const mod = requireFourHashes();
  const fixture = makeMemoryFixture(MEMORY_E_PATH);
  const actor = 'a5-memory-e2e';
  const v1 = fixture.seed(actor, '第一条记忆', 'global');
  fixture.setNow(T2);
  const v2 = updateFixture(fixture, actor, v1, '第二条记忆');

  // 1) 写返回值已带 hashes
  assertHashesShape(v1.hashes, 'e-v1 返回值');
  assertHashesShape(v2.hashes, 'e-v2 返回值');

  // 2) get 读回带 hashes，且与历史尾部一致
  const got = fixture.store.get(actor, v2.factId);
  assert.equal(got.ok, true, 'e-get：应 ok:true；实际=' + preview(got));
  assertHashesShape(got.fact.hashes, 'e-get.fact');
  assert.deepEqual(got.fact.hashes, v2.hashes, 'e-get：读回 fact.hashes 必须与写入版本一致');

  // 3) getMemoryHistory 每个版本都带 hashes，链关系成立
  const history = fixture.store.getMemoryHistory({ actor, factId: v2.factId });
  assert.equal(history.ok, true, 'e-history：应 ok:true；实际=' + preview(history));
  assert.equal(history.versions.length, 2, 'e-history：应有两个版本；实际=' + preview(history.versions));
  const [h1, h2] = history.versions;
  assertHashesShape(h1.hashes, 'e-history v1');
  assertHashesShape(h2.hashes, 'e-history v2');
  assert.equal(h2.hashes.parentHash, h1.hashes.contentHash,
    'e-history：v2.parentHash 必须等于 v1.contentHash（parent 哈希 == 前版本 content 哈希）');
  assert.deepEqual(h1.hashes, v1.hashes, 'e-history：v1 hashes 必须与写入时一致');
  assert.deepEqual(h2.hashes, v2.hashes, 'e-history：v2 hashes 必须与写入时一致');

  // 4) 单一来源：落盘 hashes 必须等于 computeFourHashes 按契约入参重算的结果
  const recomputed1 = computeOk({
    content: h1.text, parentContent: null, version: h1.version, actor, at: Date.parse(h1.changedAt),
  }, 'e-v1 重算');
  const recomputed2 = computeOk({
    content: h2.text, parentContent: h1.text, version: h2.version, actor, at: Date.parse(h2.changedAt),
  }, 'e-v2 重算');
  assert.deepEqual(h1.hashes, recomputed1, 'e-v1：存储 hashes 必须等于 fourHashes.computeFourHashes 重算结果（统一在一处生成）');
  assert.deepEqual(h2.hashes, recomputed2, 'e-v2：存储 hashes 必须等于 fourHashes.computeFourHashes 重算结果（统一在一处生成）');

  // 5) verifyHashChain 校验真实版本链
  const rec1 = chainRecord(h1.text, h1.version, actor, Date.parse(h1.changedAt), h1.hashes);
  const rec2 = chainRecord(h2.text, h2.version, actor, Date.parse(h2.changedAt), h2.hashes);
  assert.equal(callVerify({ record: rec1, prevContent: null }, 'e-校验 v1').valid, true, 'e：v1 记录应校验通过');
  assert.equal(callVerify({ record: rec2, prevContent: h1.text }, 'e-校验 v2').valid, true, 'e：v2 记录（带父内容）应校验通过');

  // 6) 持久化：memory.json 中当前事实与历史版本都含 hashes
  const state = readJsonFile(fixture.filePath);
  const factRow = state.facts.find((fact) => fact.factId === v2.factId);
  const historyRow = state.histories.find((row) => row.actor === actor && row.factId === v2.factId);
  assert.ok(factRow, 'e-落盘：memory.json 应有该事实');
  assert.ok(historyRow, 'e-落盘：memory.json 应有该历史行');
  assertHashesShape(factRow.hashes, 'e-落盘 fact');
  assertHashesShape(historyRow.versions[1].hashes, 'e-落盘 版本2');
  assert.deepEqual(factRow.hashes, v2.hashes, 'e-落盘：事实 hashes 必须持久化');
  assert.deepEqual(historyRow.versions[0].hashes, v1.hashes, 'e-落盘：版本1 hashes 必须持久化');
  assert.deepEqual(historyRow.versions[1].hashes, v2.hashes, 'e-落盘：版本2 hashes 必须持久化');

  // 7) appendMemoryVersion 直调（纯函数同源）：夜间整理等调用点也必须走同一处生成
  const directState = { version: 1, facts: [] };
  const directFact = {
    actor: 'a5-memory-direct', factId: 'fact-direct-0001', text: '直调版本内容', version: 1,
    createdAt: new Date(T1).toISOString(), updatedAt: new Date(T1).toISOString(),
  };
  MEMORY.appendMemoryVersion(directState, directFact, 'create', null);
  const directVersions = directState.histories[0].versions;
  assert.equal(directVersions.length, 1, 'e-直调：应写入一个版本');
  assertHashesShape(directVersions[0].hashes, 'e-直调 版本');
  assertHashesShape(directFact.hashes, 'e-直调 fact');
  assert.deepEqual(directFact.hashes, directVersions[0].hashes, 'e-直调：fact.hashes 必须与版本快照 hashes 一致');
  const directRecomputed = computeOk({
    content: directVersions[0].text, parentContent: null, version: 1,
    actor: 'a5-memory-direct', at: Date.parse(directVersions[0].changedAt),
  }, 'e-直调 重算');
  assert.deepEqual(directVersions[0].hashes, directRecomputed, 'e-直调：appendMemoryVersion 必须调用同一处 computeFourHashes 生成');
  void mod;
});

// =========================================================================================
// f) memory 篡改识别
// =========================================================================================
test('f) memory 篡改识别：改正文后读取不得拒绝，verifyHashChain 定位 content；篡改父版本 contentHash → 链断可识别', () => {
  requireFourHashes();
  const fixture = makeMemoryFixture(MEMORY_F_PATH);
  const actor = 'a5-memory-tamper';
  const v1 = fixture.seed(actor, '原文一', 'global');
  fixture.setNow(T2);
  const v2 = updateFixture(fixture, actor, v1, '原文二');

  const original = readJsonFile(fixture.filePath);
  const tamperedText = '原文二被篡改';

  // 篡改正文：当前事实与历史尾部版本保持一致地改（否则既有 validateHistories 会先报结构错误）
  const tamperedState = JSON.parse(JSON.stringify(original));
  const factRow = tamperedState.facts.find((fact) => fact.factId === v2.factId);
  const historyRow = tamperedState.histories.find((row) => row.actor === actor && row.factId === v2.factId);
  factRow.text = tamperedText;
  historyRow.versions[1].text = tamperedText;
  // 哈希保持原样（攻击者不会/也不必同步改哈希——本文件验收「重算不匹配」）
  fs.writeFileSync(fixture.filePath, JSON.stringify(tamperedState), 'utf8');

  const readStore = MEMORY.createMemoryStore({ filePath: fixture.filePath, now: () => T2 });

  // 1) 读路径不得因哈希不匹配拒绝读取
  const got = readStore.get(actor, v2.factId);
  assert.equal(got.ok, true, 'f-get：读路径不得因哈希不匹配返回 storage_error（篡改识别归 verifyHashChain）；实际=' + preview(got));
  assert.equal(got.fact.text, tamperedText, 'f-get：应读回被篡改后的正文');

  const history = readStore.getMemoryHistory({ actor, factId: v2.factId });
  assert.equal(history.ok, true, 'f-history：读路径不得因哈希不匹配拒绝读取；实际=' + preview(history));
  assert.equal(history.versions[1].text, tamperedText, 'f-history：应读回被篡改后的版本正文');

  // 2) 重算不匹配 → verifyHashChain valid:false + brokenAt:'content'
  const storedV1 = history.versions[0];
  const storedV2 = history.versions[1];
  assertHashesShape(storedV1.hashes, 'f-读回 v1');
  assertHashesShape(storedV2.hashes, 'f-读回 v2');
  assert.equal(storedV2.hashes.parentHash, storedV1.hashes.contentHash, 'f：未篡改的父链关系仍应可见');

  const recomputed = computeOk({
    content: tamperedText, parentContent: storedV1.text, version: 2, actor, at: Date.parse(storedV2.changedAt),
  }, 'f-篡改后重算');
  assert.notEqual(recomputed.contentHash, storedV2.hashes.contentHash,
    'f：被篡改正文后重算 contentHash 必须与原存储值不匹配（篡改可识别）');

  const tamperedRecord = chainRecord(tamperedText, 2, actor, Date.parse(storedV2.changedAt), storedV2.hashes);
  const verdict = callVerify({ record: tamperedRecord, prevContent: storedV1.text }, 'f-篡改校验');
  assert.equal(verdict.ok, true, 'f-篡改校验：校验本身应 ok:true；实际=' + preview(verdict));
  assert.equal(verdict.valid, false, 'f-篡改校验：被篡改记录应 valid:false；实际=' + preview(verdict));
  assert.equal(verdict.brokenAt, 'content', 'f-篡改校验：brokenAt 应为 content；实际=' + preview(verdict));

  // 当前事实（读回）同样可被识别
  const factVerdict = callVerify({
    record: chainRecord(got.fact.text, got.fact.version, actor, Date.parse(got.fact.updatedAt), got.fact.hashes),
    prevContent: storedV1.text,
  }, 'f-事实篡改校验');
  assert.equal(factVerdict.valid, false, 'f-事实篡改校验：当前事实应 valid:false；实际=' + preview(factVerdict));
  assert.equal(factVerdict.brokenAt, 'content', 'f-事实篡改校验：brokenAt 应为 content；实际=' + preview(factVerdict));

  // 3) 篡改父版本 contentHash → parent 链断可识别（子版本 parentHash 指向父版本真实 contentHash）
  const parentTampered = JSON.parse(JSON.stringify(tamperedState));
  const parentHistoryRow = parentTampered.histories.find((row) => row.actor === actor && row.factId === v2.factId);
  parentHistoryRow.versions[0].hashes.contentHash = 'f'.repeat(64);
  fs.writeFileSync(fixture.filePath, JSON.stringify(parentTampered), 'utf8');

  const readStore2 = MEMORY.createMemoryStore({ filePath: fixture.filePath, now: () => T2 });
  const history2 = readStore2.getMemoryHistory({ actor, factId: v2.factId });
  assert.equal(history2.ok, true, 'f-父篡改：读取应仍 ok:true；实际=' + preview(history2));
  const v1After = history2.versions[0];
  const v2After = history2.versions[1];
  const realParentContentHash = computeOk({
    content: v1After.text, parentContent: null, version: 1, actor, at: Date.parse(v1After.changedAt),
  }, 'f-父版本真实 contentHash').contentHash;
  assert.equal(v2After.hashes.parentHash, realParentContentHash,
    'f-父篡改：子版本 parentHash 应仍指向父版本真实 contentHash（篡改方不能自洽）');
  assert.notEqual(v1After.hashes.contentHash, realParentContentHash,
    'f-父篡改：父版本存储 contentHash 与真实内容重算值不一致 → 链断可识别');
  const parentVerdict = callVerify({
    record: chainRecord(v1After.text, 1, actor, Date.parse(v1After.changedAt), v1After.hashes),
    prevContent: null,
  }, 'f-父版本校验');
  assert.equal(parentVerdict.valid, false, 'f-父版本校验：被篡改哈希的父版本应 valid:false；实际=' + preview(parentVerdict));
  assert.equal(parentVerdict.brokenAt, 'content', 'f-父版本校验：brokenAt 应为 content；实际=' + preview(parentVerdict));
});

// =========================================================================================
// g) events/record 集成
// =========================================================================================
test('g) events 集成：recordEvent 返回 hashes；listEventsFor 读回同一 hashes（持久化）；重算同源；verify valid', () => {
  requireFourHashes();
  const actor = 'a5-events-e2e';
  const recordedAt = '2026-05-03T01:02:03.000Z';
  const text = '四哈希事件记录甲';
  const written = recordEvent({ actor, channel: 'plan', text, recordedAt, forceNew: true });
  assert.equal(written && written.ok, true, 'g：recordEvent 应成功；实际=' + preview(written));
  assertHashesShape(written.hashes, 'g-recordEvent 返回');

  const events = listEventsFor(actor, { feedbackIds: '[]' });
  const found = events.find((event) => event && event.event_id === written.eventId);
  assert.ok(found, 'g：listEventsFor 应能读回该事件（实际事件数=' + events.length + '）');
  assert.equal(found.text, text, 'g：读回 text 必须不变；实际=' + preview(found.text));
  assertHashesShape(found.hashes, 'g-listEventsFor 读回');
  assert.deepEqual(found.hashes, written.hashes, 'g：读回 hashes 必须与 recordEvent 返回一致（持久化，不是只在返回值里算）');

  // 单一来源：读回 hashes 等于 computeFourHashes 按事件契约入参重算的结果
  const at = Date.parse(found.recorded_at);
  assert.ok(Number.isFinite(at), 'g：读回 recorded_at 应可解析；实际=' + preview(found.recorded_at));
  const recomputed = computeOk({ content: found.text, parentContent: null, version: 1, actor, at }, 'g-事件重算');
  assert.deepEqual(found.hashes, recomputed, 'g：事件 hashes 必须等于 fourHashes.computeFourHashes 按事件契约入参重算结果');

  // verifyHashChain 校验（新建事件 version=1；事件无 content 父链）
  const verdict = callVerify({
    record: chainRecord(found.text, 1, actor, at, found.hashes),
    prevContent: null,
  }, 'g-事件校验');
  assert.equal(verdict.ok, true, 'g-事件校验：应 ok:true；实际=' + preview(verdict));
  assert.equal(verdict.valid, true, 'g-事件校验：新建事件记录应 valid:true；实际=' + preview(verdict));

  // 持久化稳定：再记一条新事件后，旧事件的 hashes 读回不变
  const written2 = recordEvent({ actor, channel: 'plan', text: '四哈希事件记录乙', recordedAt: '2026-05-03T01:02:04.000Z', forceNew: true });
  assert.equal(written2.ok, true, 'g：第二条事件应成功；实际=' + preview(written2));
  const events2 = listEventsFor(actor, { feedbackIds: '[]' });
  const foundAgain = events2.find((event) => event && event.event_id === written.eventId);
  assert.ok(foundAgain, 'g：追加事件后旧事件仍应可读回');
  assert.deepEqual(foundAgain.hashes, found.hashes, 'g：旧事件 hashes 持久化后不得变化');
});

// =========================================================================================
// h) 回归护栏（应恒绿）
// =========================================================================================
test('h) 回归护栏（应恒绿）：memory 基础语义、appendMemoryVersion 直调、recordEvent/listEventsFor 基础读写不变', () => {
  // ---- h1 memory save/get/update/CAS/history 基础语义 ----
  const fixture = makeMemoryFixture(MEMORY_G_PATH);
  const actor = 'a5-guard-memory';
  const created = fixture.seed(actor, '护栏记忆一', 'global');
  assert.equal(created.version, 1, 'h1：新建事实 version 应为 1');
  assert.equal(created.text, '护栏记忆一', 'h1：新建事实 text 应可读');
  fixture.setNow(T2);
  const updated = updateFixture(fixture, actor, created, '护栏记忆二');
  assert.equal(updated.version, 2, 'h1：更新后 version 应为 2');

  const got = fixture.store.get(actor, updated.factId);
  assert.equal(got.ok, true, 'h1：get 应 ok:true');
  assert.equal(got.fact.text, '护栏记忆二', 'h1：get 应读回最新正文');
  assert.equal(got.fact.version, 2, 'h1：get 应读回最新版本号');

  const history = fixture.store.getMemoryHistory({ actor, factId: updated.factId });
  assert.equal(history.ok, true, 'h1：getMemoryHistory 应 ok:true');
  assert.equal(history.complete, true, 'h1：从 create 开始记录的版本历史应 complete:true');
  assert.deepEqual(history.versions.map((row) => row.op), ['create', 'update'], 'h1：版本 op 序列应为 create → update');
  assert.deepEqual(history.versions.map((row) => row.text), ['护栏记忆一', '护栏记忆二'], 'h1：版本正文应可追溯');

  const stale = fixture.store.save(actor, { factId: updated.factId, version: 1, text: '过期版本写入', scope: 'global' });
  assert.equal(stale.ok, false, 'h1：过期 version 写入应失败');
  assert.equal(stale.code, 'conflict', 'h1：过期 version 写入 code 应为 conflict；实际=' + preview(stale));

  const foreign = fixture.store.get('a5-other-actor', updated.factId);
  assert.equal(foreign.ok, false, 'h1：他人读取应失败');
  assert.equal(foreign.code, 'forbidden', 'h1：他人读取 code 应为 forbidden；实际=' + preview(foreign));

  // ---- h2 appendMemoryVersion 直调基础语义（版本连续性与冲突）----
  const state = { version: 1, facts: [] };
  const fact1 = { actor: 'a5-guard-direct', factId: 'fact-guard-0001', text: '直调一', version: 1,
    createdAt: new Date(T1).toISOString(), updatedAt: new Date(T1).toISOString() };
  MEMORY.appendMemoryVersion(state, fact1, 'create', null);
  assert.equal(state.histories.length, 1, 'h2：直调 create 应写入一个历史行');
  assert.equal(state.histories[0].versions.length, 1, 'h2：直调 create 应写入一个版本');
  assert.equal(state.histories[0].versions[0].op, 'create', 'h2：直调版本 op 应为 create');
  const fact2 = { ...fact1, text: '直调二', version: 2, updatedAt: new Date(T2).toISOString() };
  MEMORY.appendMemoryVersion(state, fact2, 'update', fact1);
  assert.equal(state.histories[0].versions.length, 2, 'h2：直调 update 应追加一个版本');
  assert.equal(state.histories[0].versions[1].version, 2, 'h2：直调追加版本号应为 2');
  const fact4 = { ...fact1, text: '直调四', version: 4, updatedAt: new Date(T3).toISOString() };
  assert.throws(() => MEMORY.appendMemoryVersion(state, fact4, 'update', fact2), /version/,
    'h2：跳号版本必须抛出版本冲突（既有 fail-closed 语义不变）');

  // ---- h3 recordEvent / listEventsFor 基础字段与读回 ----
  const eventActor = 'a5-guard-events';
  const eventWritten = recordEvent({ actor: eventActor, channel: 'plan', text: '护栏事件正文', recordedAt: '2026-05-04T05:06:07.000Z', forceNew: true });
  assert.equal(eventWritten.ok, true, 'h3：recordEvent 应成功；实际=' + preview(eventWritten));
  assert.ok(typeof eventWritten.eventId === 'string' && eventWritten.eventId.startsWith('evt-'), 'h3：eventId 应为 evt- 前缀字符串');
  const eventRows = listEventsFor(eventActor, { feedbackIds: '[]' });
  const eventFound = eventRows.find((event) => event && event.event_id === eventWritten.eventId);
  assert.ok(eventFound, 'h3：listEventsFor 应读回事件');
  assert.equal(eventFound.channel, 'plan', 'h3：读回 channel 应为 plan');
  assert.equal(eventFound.text, '护栏事件正文', 'h3：读回 text 应不变');
  assert.equal(eventFound.recorded_at, '2026-05-04T05:06:07.000Z', 'h3：读回 recorded_at 应保持入参 ISO 字符串');
  assert.ok(eventFound.tags && typeof eventFound.tags === 'object' && !Array.isArray(eventFound.tags), 'h3：读回 tags 应为对象');
});
