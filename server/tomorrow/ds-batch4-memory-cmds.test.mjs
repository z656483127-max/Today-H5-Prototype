// ds-batch4-memory-cmds.test.mjs —— T4.5 记忆 7 命令补全（C6/C7：insert / rename / history）DSH 冻结反例
// 基线：d5076af（全量 1493 绿；12 组绿反例 + 批次 3 五组冻结反例全绿）。本文件只冻结验收口径，不改产品代码、不改 package.json。
// 用途：TDD 红灯——记忆当前只有 view / create / update / delete 4 条命令
//       （server/tomorrow/memoryHttp.js + app/api/tomorrow/memory/**：GET 读、POST 建、PATCH 改、DELETE 删），
//       insert（在一条记忆正文里插入文本）/ rename（重命名）/ history（版本历史）尚未实现
//       → 本文件除 h/i 两组回归护栏外应全红；Codex 按本文件头契约接线后，同一命令应转绿。
//       接线后把本文件挂进 package.json 的 test:p5 列表（本文件不改 package.json）。
//
// 【目标行为（记忆 7 命令补全）】
//   view / create / update / delete（既有 4 条） + insert / rename / history（本批次 3 条）。
//   insert：在一条既有记忆的正文里插入一段文本（位置可选，原文保留）；
//   rename：给一条记忆改名（标题/名称；正文不动）；
//   history：返回该记忆的全部版本（版本号 / 正文 / 时间 / 操作），每次变更 version+1 且 history 可读回。
//
// ============================== 冻结契约（Codex 按此接线） ==============================
// 1) 模块与导出：扩展 server/tomorrow/memory.js，提供三个命令函数——
//      insertIntoMemory({actor, factId, text, position?})
//      renameMemory({actor, factId, title})      // title 为主；实现可加 name 作输入别名（测试先 title，返回 invalid_input 时以 name 重试）
//      getMemoryHistory({actor, factId})
//    · 命名导出（首选）；也接受 createMemoryStore() 返回实例上的同名方法（测试按「模块命名导出 → store 实例方法」顺序探测）。
//    · 单对象参数；同步/异步均可（测试统一 await）；不得抛异常，一律显式返回 {ok,...}。
// 2) 通用返回形状：
//    · insert/rename 成功：{ ok:true, fact:{...} }；insert 的 fact 至少含 {factId,text,version}，
//      rename 的 fact 至少含 factId，新名称出现在 title 或 name 字段（两者至少一个 === 入参）；
//    · history 成功：{ ok:true, versions:[{version,text,changedAt,op}] }；
//    · 失败：{ ok:false, code, message }（不得抛）。code 沿用 memory.js / memoryHttp.js 既有词表：
//      invalid_input(400) / not_found(404) / forbidden(403) / conflict(409) / storage_error(503)；
//      memoryHttp.js 的 codes 映射 not_found→404 必须保留（本文件 g 组静态断言）。
// 3) insert 语义（在一条里插入）：
//    · factId 必须指向 actor 自己的一条「活跃」记忆；insert 不得新建 factId、不得产生第二条记忆、不得改 actor；
//    · text：非空字符串（本文件用无首尾空白的插入文本，trim 行为不在冻结范围）；
//    · position：可选；0 基字符下标，口径同 String.prototype.slice（UTF-16 code unit；本文件用 BMP 汉字，无代理对歧义），
//      合法范围 0..当前正文长度；省略 = 追加到末尾（等价 position=当前长度）；
//    · 结果正文 = 原正文[0,position) + text + 原正文[position,)；原正文全部字符按原顺序保留；
//    · 落库后 version = 旧 version + 1；只改 text（及 updatedAt），scope/theme/taskId/createdAt/type/title（若已 rename）不变；
//    · position 越界 / 负数 / 非整数 → { ok:false, code:'invalid_input' } 且零写入（不增 version、不改正文）。
// 4) rename 语义（重命名）：
//    · 入参 title 非空字符串（trim 后非空）；成功后 fact.title 或 fact.name === 入参（两者至少一个）；
//    · 正文 text 不变；version = 旧 version + 1；factId 与其余字段不变；
//    · 空 / 纯空白 title → { ok:false, code:'invalid_input' } 且零写入。
// 5) history 语义（版本历史）：
//    · 返回该记忆的全部版本（从创建 version 1 到当前版本），每条 {version:int≥1, text:string, changedAt:时间字符串, op:非空字符串}；
//    · versions 按 version 严格升序且从 1 起连续（[1,2,...,当前 version]，无空洞、无重复）；
//    · 最新版本的 version 与 text 必须等于当前记忆 store.get 读到的 version 与 text；
//    · op 取命令名（全小写）：'create'（首次 save 创建）/'update'（既有 save 带 factId 更新）/'insert'/'rename'；
//    · changedAt 必须可 Date.parse，且按版本顺序不早于上一版本（同毫秒相等允许）；
//    · 只读：连续两次读取结果深相等，不产生新版本、不写文件。
//    · 【关键】history 必须在 memory.js 的 save() 层记录（创建 op='create'、既有更新 op='update' 也记录）：
//      HTTP 每个请求都 createMemoryStore() 新建实例，history 必须持久化；且当前 fact 无法反推创建正文
//      （version 1 原文只能在创建时记录）→ 否则 history 无法「返回全部版本」。
//      故本文件用既有模块级生产 API createMemoryStore().save() 创建初始记忆（不经 HTTP），history 必须能读到 version 1。
// 6) 归属与输入校验：actor 必须非空字符串（非法 → invalid_input）；factId 不存在 / 已过期 → not_found；
//    factId 属于他人 → forbidden；上述失败一律零写入（不新建记忆、不改正文/version、不写 history）。
// 7) 执行接线（批次 4 主题「执行接线」）：三命令必须被生产 HTTP 入口真实引用——
//    server/tomorrow/memoryHttp.js 与 app/api/tomorrow/memory/**（递归）至少一处出现命令名。
//    允许新增命令路由或新 PATCH mode；HTTP 具体形状不在本文件冻结范围，只冻结「模块存在 + 生产入口引用」；
//    不得只改 server/tomorrow/memory.js 而不接生产入口。
// 8) 零副作用：测试只写 os.tmpdir() 临时目录（TOMORROW_MEMORY_PATH / STORE_DATA_DIR / LEGACY_STORE_DIR），
//    不写仓库 data/、不启服务、不联网、不触发 sqlite 迁移（本文件只覆盖 memory 层与静态接线）。
//
// ============================== 冻结反例清单（16 条 = 14 红 + 2 绿，基线 d5076af） ==============================
//   0) 契约存在性（红）：memory.js 提供 insertIntoMemory / renameMemory / getMemoryHistory（命名导出或 store 方法）
//   a) insert 中段插入（红）：原文保留 + 新文本插入 + version+1 + 落库可读回
//   a2) insert 位置语义（红）：省略=末尾追加、position=0 前置、越界/负数显式 invalid_input 且零写入
//   a3) insert 单条不变形（红）：factId 不变、不产生第二条记忆、连续两次 insert version 连增、createdAt/scope/type 保留
//   b) rename 改名（红）：title/name 变为新名称、正文不变、version+1、落库可读回
//   b2) rename 空名称（红）：空 / 纯空白 title → invalid_input 且零写入
//   b3) history 记 insert/rename（红）：insert 后最新版本 op='insert'，rename 后最新版本 op='rename'
//   c) history 全版本链（红）：create→insert→rename 返回 3 个版本，字段齐、version 连续、op 序列正确、最新与现状一致
//   c2) history 记既有 update（红）：save() 带 factId 更新后追加 op='update'，旧正文保留在 version 1
//   c3) 命令组合不互相覆盖（红）：rename→insert 后名称仍在；insert→rename 后正文仍在；version 连续
//   d) 不存在 factId（红）：insert/rename/history 均显式 not_found（HTTP 404 语义），且不新建记忆
//   e) 归属隔离（红）：他人 actor → forbidden；非法 actor → invalid_input；owner 的记忆零变化
//   f) 落盘与读回（红）：写入后同路径新 store 读回正文/version；history 重复读取深相等（持久化、不漂移）
//   g) 执行接线（红）：memoryHttp.js / app/api/tomorrow/memory/** 引用三命令名；not_found→404 映射保留
//   h) 回归护栏（现在应绿）：既有 create / update(CAS) / delete / view 语义不变
//   i) 回归护栏（现在应绿）：memory.js 既有导出 createMemoryStore / currentAffirmedFacts 与 store 方法集不变
//
// 现状（基线 d5076af）：insert / rename / history 未实现（全仓 grep 0 命中）
//   → 0 / a / a2 / a3 / b / b2 / b3 / c / c2 / c3 / d / e / f / g 共 14 条应「红」，红因必须是断言失败并带「❌ 待接线」字样，
//     不得是夹具 / 语法 / import 错误；h / i 共 2 条应「绿」（既有记忆功能基线，接线后仍须绿）。
//   Codex 接线目标：16 / 16 绿。
// 运行（仓库根）：node --test server/tomorrow/ds-batch4-memory-cmds.test.mjs
// =========================================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------------- 隔离环境：必须在动态 import 产品模块之前设置（测试不得写主仓 data/） ----------------
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const REL_MEMORY = 'server/tomorrow/memory.js';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-b4-memory-'));
const STORE_DIR = path.join(tmp, 'store');
const LEGACY_DIR = path.join(tmp, 'legacy');
const MEMORY_PATH = path.join(tmp, 'memory.json');
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = STORE_DIR;
process.env.LEGACY_STORE_DIR = LEGACY_DIR;
process.env.TOMORROW_MEMORY_PATH = MEMORY_PATH;
process.env.TOMORROW_STATE_PATH = path.join(tmp, 'tomorrow-state.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(STORE_DIR, { recursive: true });
fs.mkdirSync(LEGACY_DIR, { recursive: true });
// memory.js 默认路径与 store 公共目录按 process.cwd() 解析：要求从仓库根执行 node --test（同 batch1/2/3 夹具）
if (process.cwd() !== ROOT) process.chdir(ROOT);

test.after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
});

// ---------------- 产品模块（env 就绪后再 import） ----------------
const memoryModule = await import(pathToFileURL(path.join(ROOT, REL_MEMORY)).href);
assert.equal(
  typeof memoryModule.createMemoryStore,
  'function',
  '夹具：memory.js 既有 createMemoryStore 必须存在（本文件不改产品代码）',
);
// 夹具与命令共用同一 memory 文件；若实现是 store 实例方法，该实例就是生产口径的 store
const store = memoryModule.createMemoryStore({ filePath: MEMORY_PATH });

// ---------------- 命令探测：命名导出优先，其次 store 实例同名方法 ----------------
const COMMANDS = ['insertIntoMemory', 'renameMemory', 'getMemoryHistory'];
const api = {};
for (const name of COMMANDS) {
  if (typeof memoryModule[name] === 'function') api[name] = memoryModule[name];
  else if (store && typeof store[name] === 'function') api[name] = store[name].bind(store);
  else api[name] = null;
}

// ---------------- 通用助手 ----------------
const preview = (value, max = 400) => {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > max ? text.slice(0, max) + '…' : text;
  } catch (_) {
    return String(value);
  }
};

const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);

function needFn(name) {
  assert.equal(
    typeof api[name],
    'function',
    '❌ 待接线：' + REL_MEMORY + ' 未提供 ' + name +
      '（契约：命名导出，或 createMemoryStore() 实例同名方法；单对象参数；不抛异常）',
  );
  return api[name];
}

async function runCommand(label, fn, args) {
  let result;
  try {
    result = await fn(args);
  } catch (error) {
    assert.fail('❌ ' + label + ' 抛出异常；契约要求显式返回 {ok,...}（不得抛）。异常=' + firstLine(error));
  }
  assert.ok(result && typeof result === 'object', '❌ ' + label + ' 未返回对象，实际=' + preview(result));
  return result;
}

async function callApi(name, args) {
  return runCommand(name, needFn(name), args);
}

// rename 输入口径：title 为主，name 为允许的别名（返回 invalid_input 时以 name 重试，二者等价）
async function renameWith(actor, factId, newName) {
  const fn = needFn('renameMemory');
  let result = await runCommand('renameMemory(title)', fn, { actor, factId, title: newName });
  if (result.ok === false && result.code === 'invalid_input') {
    result = await runCommand('renameMemory(name 别名)', fn, { actor, factId, name: newName });
  }
  return result;
}

function createFact(actor, text) {
  const result = store.save(actor, { text, scope: 'global' });
  assert.equal(result.ok, true, '夹具：创建初始记忆失败，实际=' + preview(result));
  return result.fact;
}

function factOf(actor, factId) {
  const result = store.get(actor, factId);
  assert.equal(result.ok, true, '读回失败：store.get 应 ok，实际=' + preview(result));
  return result.fact;
}

async function historyOf(actor, factId) {
  const result = await callApi('getMemoryHistory', { actor, factId });
  assert.equal(result.ok, true, '❌ getMemoryHistory 应成功，实际=' + preview(result));
  assert.ok(Array.isArray(result.versions), '❌ getMemoryHistory.versions 必须是数组，实际=' + preview(result.versions));
  return result.versions;
}

function assertVersionEntry(entry, label) {
  assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry), label + ' 版本条目必须是对象：' + preview(entry));
  assert.ok(Number.isInteger(entry.version) && entry.version >= 1, label + ' version 必须是 ≥1 的整数：' + preview(entry.version));
  assert.equal(typeof entry.text, 'string', label + ' text 必须是字符串：' + preview(entry.text));
  assert.equal(typeof entry.op, 'string', label + ' op 必须是字符串：' + preview(entry.op));
  assert.ok(entry.op.trim().length > 0, label + ' op 不得为空');
  assert.equal(typeof entry.changedAt, 'string', label + ' changedAt 必须是字符串：' + preview(entry.changedAt));
  assert.ok(!Number.isNaN(Date.parse(entry.changedAt)), label + ' changedAt 必须可 Date.parse：' + preview(entry.changedAt));
}

// 「原文保留」：原正文全部字符按原顺序出现在结果里（子序列）
function assertSubsequence(sub, str, label) {
  let i = 0;
  for (const ch of str) {
    if (i < sub.length && ch === sub[i]) i += 1;
  }
  assert.equal(i, sub.length, label + '：原正文「' + sub + '」的字符未按序保留在「' + str + '」中');
}

// 递归列出目录下 .js（用于执行接线的静态探测；不 import、不执行）
function walkJs(dirPath) {
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile() && abs.endsWith('.js')) out.push(abs);
    }
  };
  walk(dirPath);
  return out;
}

// ==================================================================================
// 0) 契约存在性
// ==================================================================================
test('T4.5-0 契约存在性：memory.js 提供 insertIntoMemory / renameMemory / getMemoryHistory', () => {
  const missing = COMMANDS.filter((name) => typeof api[name] !== 'function');
  assert.deepEqual(
    missing,
    [],
    '❌ 待接线：' + REL_MEMORY + ' 缺少命令 ' + missing.join(' / ') +
      '（契约：命名导出，或 createMemoryStore() 实例同名方法；单对象参数；不抛异常）',
  );
});

// ==================================================================================
// a) insert 中段插入
// ==================================================================================
test('T4.5-a insert 中段插入：原文保留 + 新文本插入 + version+1 + 落库可读回', async () => {
  const actor = 'ds-b4-a';
  const fact = createFact(actor, '周六去爬山');
  assert.equal(fact.version, 1, '夹具：新建记忆 version 应为 1');

  const result = await callApi('insertIntoMemory', {
    actor,
    factId: fact.factId,
    text: '和朋友',
    position: 3,
  });
  assert.equal(result.ok, true, '❌ insert 应成功，实际=' + preview(result));
  assert.ok(result.fact && typeof result.fact === 'object', '❌ insert 成功必须返回 fact 对象，实际=' + preview(result));
  assert.equal(result.fact.factId, fact.factId, 'insert 不得新建 factId');

  // 「周六去爬山」position=3 → 「周六去」+「和朋友」+「爬山」
  const expected = '周六去和朋友爬山';
  assert.equal(
    result.fact.text,
    expected,
    'insert 正文不符：期望「' + expected + '」，实际=' + preview(result.fact.text) + '（position 为 0 基字符下标）',
  );
  assert.equal(result.fact.version, fact.version + 1, 'insert 后 version 应 +1：期望 2，实际=' + preview(result.fact.version));

  const read = factOf(actor, fact.factId);
  assert.equal(read.text, expected, 'insert 未落库：store.get 读回正文不符，实际=' + preview(read.text));
  assert.equal(read.version, fact.version + 1, 'insert 未落库：store.get 读回 version 不符，实际=' + preview(read.version));
  assertSubsequence('周六去爬山', read.text, 'insert 原文保留');
});

// ==================================================================================
// a2) insert 位置语义
// ==================================================================================
test('T4.5-a2 insert 位置语义：省略=末尾追加、position=0 前置、非法位置显式失败且零写入', async () => {
  const actor = 'ds-b4-a2';
  const fact = createFact(actor, '明天开会');

  // 省略 position → 追加到末尾
  let result = await callApi('insertIntoMemory', { actor, factId: fact.factId, text: '记得带电脑' });
  assert.equal(result.ok, true, '❌ 省略 position 的 insert 应成功（默认末尾追加），实际=' + preview(result));
  assert.equal(
    result.fact.text,
    '明天开会记得带电脑',
    'position 省略应追加到末尾（等价 position=当前长度），实际=' + preview(result.fact.text),
  );
  assert.equal(result.fact.version, 2, '第一次 insert 后 version 应为 2，实际=' + preview(result.fact.version));

  // position=0 → 前置
  result = await callApi('insertIntoMemory', { actor, factId: fact.factId, text: '注意：', position: 0 });
  assert.equal(result.ok, true, '❌ position=0 的 insert 应成功，实际=' + preview(result));
  assert.equal(
    result.fact.text,
    '注意：明天开会记得带电脑',
    'position=0 应在正文开头插入，实际=' + preview(result.fact.text),
  );
  assert.equal(result.fact.version, 3, '第二次 insert 后 version 应为 3，实际=' + preview(result.fact.version));

  // 非法 position（越界 / 负数）→ 显式 invalid_input，且零写入
  for (const scenario of [{ position: 999, label: '越界' }, { position: -1, label: '负数' }]) {
    const bad = await callApi('insertIntoMemory', {
      actor,
      factId: fact.factId,
      text: 'X',
      position: scenario.position,
    });
    assert.equal(bad.ok, false, '❌ ' + scenario.label + ' position 的 insert 应显式失败（ok:false），实际=' + preview(bad));
    assert.equal(
      bad.code,
      'invalid_input',
      scenario.label + ' position 的 code 应为 invalid_input（契约词表），实际=' + preview(bad.code),
    );
  }
  const read = factOf(actor, fact.factId);
  assert.equal(read.text, '注意：明天开会记得带电脑', '非法 position 不得写入正文，实际=' + preview(read.text));
  assert.equal(read.version, 3, '非法 position 不得增 version，实际=' + preview(read.version));
});

// ==================================================================================
// a3) insert 单条不变形
// ==================================================================================
test('T4.5-a3 insert 单条不变形：factId 不变、不新增记忆、连续 version 连增、既有字段保留', async () => {
  const actor = 'ds-b4-a3';
  const fact = createFact(actor, '每周复盘');

  const first = await callApi('insertIntoMemory', { actor, factId: fact.factId, text: '（周日晚）' });
  assert.equal(first.ok, true, '❌ 第一次 insert 应成功，实际=' + preview(first));
  const second = await callApi('insertIntoMemory', { actor, factId: fact.factId, text: '重点：', position: 0 });
  assert.equal(second.ok, true, '❌ 第二次 insert 应成功，实际=' + preview(second));
  assert.equal(second.fact.factId, fact.factId, '两次 insert 均不得新建 factId');
  assert.equal(second.fact.version, 3, '连续两次 insert 后 version 应为 1→2→3，实际=' + preview(second.fact.version));
  assert.equal(
    second.fact.text,
    '重点：每周复盘（周日晚）',
    '连续 insert 正文不符，实际=' + preview(second.fact.text),
  );

  const items = store.list({ actor, scope: 'global' }).items;
  assert.equal(items.length, 1, 'insert 不得产生第二条记忆，实际条数=' + items.length);
  assert.equal(items[0].factId, fact.factId, '唯一记忆的 factId 应不变');
  assert.equal(items[0].createdAt, fact.createdAt, 'insert 不得修改 createdAt');
  assert.equal(items[0].scope, 'global', 'insert 不得修改 scope');
  assert.equal(items[0].type || 'fact', 'fact', 'insert 不得修改 type');
});

// ==================================================================================
// b) rename 改名
// ==================================================================================
test('T4.5-b rename：名称变更 + 正文不变 + version+1 + 落库可读回', async () => {
  const actor = 'ds-b4-b';
  const fact = createFact(actor, '每天喝八杯水');

  const result = await renameWith(actor, fact.factId, '饮水习惯');
  assert.equal(result.ok, true, '❌ rename 应成功，实际=' + preview(result));
  assert.ok(result.fact && typeof result.fact === 'object', '❌ rename 成功必须返回 fact 对象，实际=' + preview(result));
  assert.equal(result.fact.factId, fact.factId, 'rename 不得新建 factId');
  const returnedName = result.fact.title ?? result.fact.name;
  assert.equal(
    returnedName,
    '饮水习惯',
    'rename 后返回 fact 的 title 或 name 应等于新名称，实际=' + preview(returnedName),
  );

  const read = factOf(actor, fact.factId);
  assert.equal(
    read.title ?? read.name,
    '饮水习惯',
    'rename 未落库：store.get 读回名称不符，实际=' + preview(read.title ?? read.name),
  );
  assert.equal(read.text, '每天喝八杯水', 'rename 不得修改正文 text，实际=' + preview(read.text));
  assert.equal(read.version, fact.version + 1, 'rename 后 version 应 +1：期望 2，实际=' + preview(read.version));
});

// ==================================================================================
// b2) rename 空名称
// ==================================================================================
test('T4.5-b2 rename 空名称：显式 invalid_input 且零写入', async () => {
  const actor = 'ds-b4-b2';
  const fact = createFact(actor, '保持原文');

  for (const badName of ['', '   ']) {
    const result = await renameWith(actor, fact.factId, badName);
    assert.equal(result.ok, false, '❌ 空名称 rename 应显式失败（ok:false），实际=' + preview(result));
    assert.equal(result.code, 'invalid_input', '空名称 code 应为 invalid_input，实际=' + preview(result.code));
  }

  const read = factOf(actor, fact.factId);
  assert.equal(read.text, '保持原文', '空名称 rename 不得改正文');
  assert.equal(read.version, 1, '空名称 rename 不得增 version，实际=' + preview(read.version));
  assert.equal(read.title ?? read.name ?? null, null, '空名称 rename 不得写入名称，实际=' + preview(read.title ?? read.name ?? null));
});

// ==================================================================================
// b3) history 记 insert / rename
// ==================================================================================
test('T4.5-b3 history 记 insert / rename：新版本 op 分别为 insert / rename', async () => {
  const actor = 'ds-b4-b3';
  const fact = createFact(actor, '初始正文');

  const inserted = await callApi('insertIntoMemory', { actor, factId: fact.factId, text: '·补' });
  assert.equal(inserted.ok, true, '夹具：insert 应成功，实际=' + preview(inserted));
  let versions = await historyOf(actor, fact.factId);
  assert.ok(versions.length >= 2, 'insert 后 history 至少应含 create + insert 两个版本，实际=' + versions.length);
  versions.forEach((entry, index) => assertVersionEntry(entry, 'insert 后 versions[' + index + ']'));
  assert.equal(
    versions[versions.length - 1].op,
    'insert',
    'insert 后最新版本 op 应为 insert，实际=' + preview(versions.map((v) => v.op)),
  );
  assert.equal(
    versions[versions.length - 1].version,
    2,
    'insert 后最新版本 version 应为 2，实际=' + preview(versions[versions.length - 1].version),
  );

  const renamed = await renameWith(actor, fact.factId, '改过的名称');
  assert.equal(renamed.ok, true, '夹具：rename 应成功，实际=' + preview(renamed));
  versions = await historyOf(actor, fact.factId);
  assert.equal(
    versions[versions.length - 1].op,
    'rename',
    'rename 后最新版本 op 应为 rename，实际=' + preview(versions.map((v) => v.op)),
  );
  assert.equal(
    versions[versions.length - 1].version,
    3,
    'rename 后最新版本 version 应为 3，实际=' + preview(versions[versions.length - 1].version),
  );
  assert.equal(
    versions[versions.length - 1].text,
    '初始正文·补',
    'rename 版本记录的正文应为当时正文（正文不变），实际=' + preview(versions[versions.length - 1].text),
  );
});

// ==================================================================================
// c) history 全版本链
// ==================================================================================
test('T4.5-c history 全版本链：create→insert→rename 三个版本齐全、连续、最新与现状一致', async () => {
  const actor = 'ds-b4-c';
  const fact = createFact(actor, '初始记忆');

  const inserted = await callApi('insertIntoMemory', { actor, factId: fact.factId, text: '·补充' });
  assert.equal(inserted.ok, true, '夹具：insert 应成功，实际=' + preview(inserted));
  const renamed = await renameWith(actor, fact.factId, '改名记忆');
  assert.equal(renamed.ok, true, '夹具：rename 应成功，实际=' + preview(renamed));

  const versions = await historyOf(actor, fact.factId);
  assert.equal(
    versions.length,
    3,
    '❌ history 应返回全部 3 个版本（create / insert / rename），实际=' + versions.length + ' 条：' + preview(versions),
  );
  versions.forEach((entry, index) => assertVersionEntry(entry, 'versions[' + index + ']'));

  assert.deepEqual(
    versions.map((entry) => entry.version),
    [1, 2, 3],
    'version 必须从 1 起连续升序，实际=' + preview(versions.map((entry) => entry.version)),
  );
  assert.deepEqual(
    versions.map((entry) => entry.op),
    ['create', 'insert', 'rename'],
    "op 序列不符：期望 ['create','insert','rename']，实际=" + preview(versions.map((entry) => entry.op)),
  );
  assert.equal(versions[0].text, '初始记忆', 'version 1 应记录创建时的正文，实际=' + preview(versions[0].text));
  assert.equal(versions[1].text, '初始记忆·补充', 'version 2 应记录 insert 后的正文，实际=' + preview(versions[1].text));
  assert.equal(versions[2].text, '初始记忆·补充', 'version 3（rename）正文应保持不变，实际=' + preview(versions[2].text));

  const current = factOf(actor, fact.factId);
  assert.equal(
    versions[versions.length - 1].text,
    current.text,
    'history 最新版本文本应与当前记忆一致，实际=' + preview(versions[versions.length - 1].text) + ' vs ' + preview(current.text),
  );
  assert.equal(
    versions[versions.length - 1].version,
    current.version,
    'history 最新版本号应与当前记忆 version 一致，实际=' + preview(versions[versions.length - 1].version) + ' vs ' + preview(current.version),
  );

  // changedAt 按版本顺序不早于上一版本（同毫秒相等允许）
  const times = versions.map((entry) => Date.parse(entry.changedAt));
  for (let index = 1; index < times.length; index += 1) {
    assert.ok(times[index] >= times[index - 1], 'changedAt 应不早于上一版本，实际=' + preview(versions));
  }
});

// ==================================================================================
// c2) history 记既有 update
// ==================================================================================
test("T4.5-c2 history 记既有 update：save() 更新后追加 op='update'，旧正文保留在 version 1", async () => {
  const actor = 'ds-b4-c2';
  const fact = createFact(actor, '旧正文');
  const updated = store.save(actor, { ...fact, text: '新正文' });
  assert.equal(updated.ok, true, '夹具：既有 save() 更新应成功，实际=' + preview(updated));
  assert.equal(updated.fact.version, 2, '夹具：既有更新后 version 应为 2');

  const versions = await historyOf(actor, fact.factId);
  assert.equal(
    versions.length,
    2,
    '❌ history 应记录全部版本（create + update），实际=' + versions.length + ' 条：' + preview(versions),
  );
  versions.forEach((entry, index) => assertVersionEntry(entry, 'update 后 versions[' + index + ']'));
  assert.deepEqual(
    versions.map((entry) => entry.version),
    [1, 2],
    'update 后 version 应连续为 [1,2]，实际=' + preview(versions.map((entry) => entry.version)),
  );
  assert.deepEqual(
    versions.map((entry) => entry.op),
    ['create', 'update'],
    "op 序列应为 ['create','update']，实际=" + preview(versions.map((entry) => entry.op)),
  );
  assert.equal(versions[0].text, '旧正文', 'version 1 应保留更新前正文，实际=' + preview(versions[0].text));
  assert.equal(versions[1].text, '新正文', 'version 2 应记录更新后正文，实际=' + preview(versions[1].text));
});

// ==================================================================================
// c3) 命令组合不互相覆盖
// ==================================================================================
test('T4.5-c3 命令组合不互相覆盖：rename→insert 后名称仍在；insert→rename 后正文仍在；version 连续', async () => {
  const actor = 'ds-b4-c3';
  const fact = createFact(actor, '组合原文');

  const renamed = await renameWith(actor, fact.factId, '组合名称');
  assert.equal(renamed.ok, true, '夹具：rename 应成功，实际=' + preview(renamed));
  const inserted = await callApi('insertIntoMemory', { actor, factId: fact.factId, text: '·追加' });
  assert.equal(inserted.ok, true, '❌ rename 之后的 insert 应成功，实际=' + preview(inserted));

  const read = factOf(actor, fact.factId);
  assert.equal(
    read.text,
    '组合原文·追加',
    'insert 正文不符，实际=' + preview(read.text),
  );
  assert.equal(
    read.title ?? read.name,
    '组合名称',
    'insert 不得抹掉 rename 设置的名称为，实际=' + preview(read.title ?? read.name),
  );
  assert.equal(read.version, 3, 'rename→insert 后 version 应为 1→2→3，实际=' + preview(read.version));

  const versions = await historyOf(actor, fact.factId);
  assert.deepEqual(
    versions.map((entry) => entry.op),
    ['create', 'rename', 'insert'],
    "rename→insert 的 op 序列应为 ['create','rename','insert']，实际=" + preview(versions.map((entry) => entry.op)),
  );
  assert.deepEqual(
    versions.map((entry) => entry.version),
    [1, 2, 3],
    'rename→insert 的 version 序列应为 [1,2,3]，实际=' + preview(versions.map((entry) => entry.version)),
  );
});

// ==================================================================================
// d) 不存在 factId
// ==================================================================================
test('T4.5-d 不存在 factId：insert/rename/history 显式 not_found（HTTP 404 语义）且不新建记忆', async () => {
  const actor = 'ds-b4-d';
  const missingId = 'fact-missing-' + randomUUID();

  const inserted = await callApi('insertIntoMemory', { actor, factId: missingId, text: 'X' });
  assert.equal(inserted.ok, false, '❌ 不存在 factId 的 insert 应显式失败（ok:false），实际=' + preview(inserted));
  assert.equal(
    inserted.code,
    'not_found',
    'insert 不存在的 factId code 应为 not_found（memoryHttp 映射 404），实际=' + preview(inserted.code),
  );

  const renamed = await renameWith(actor, missingId, '新名称');
  assert.equal(renamed.ok, false, '❌ 不存在 factId 的 rename 应显式失败（ok:false），实际=' + preview(renamed));
  assert.equal(
    renamed.code,
    'not_found',
    'rename 不存在的 factId code 应为 not_found，实际=' + preview(renamed.code),
  );

  const history = await callApi('getMemoryHistory', { actor, factId: missingId });
  assert.equal(history.ok, false, '❌ 不存在 factId 的 history 应显式失败（不得返回空版本 ok:true），实际=' + preview(history));
  assert.equal(history.code, 'not_found', 'history 不存在的 factId code 应为 not_found，实际=' + preview(history.code));

  const items = store.list({ actor, scope: 'global' }).items;
  assert.equal(items.length, 0, '失败命令不得新建记忆，实际条数=' + items.length);
});

// ==================================================================================
// e) 归属隔离
// ==================================================================================
test('T4.5-e 归属隔离：他人 actor → forbidden；非法 actor → invalid_input；owner 记忆零变化', async () => {
  const owner = 'ds-b4-e-owner';
  const other = 'ds-b4-e-other';
  const fact = createFact(owner, '本人记忆');
  const before = factOf(owner, fact.factId);

  const otherInsert = await callApi('insertIntoMemory', { actor: other, factId: fact.factId, text: 'X' });
  assert.equal(otherInsert.ok, false, '❌ 他人 insert 应显式失败，实际=' + preview(otherInsert));
  assert.equal(otherInsert.code, 'forbidden', '他人 insert code 应为 forbidden，实际=' + preview(otherInsert.code));

  const otherRename = await renameWith(other, fact.factId, '越权改名');
  assert.equal(otherRename.ok, false, '❌ 他人 rename 应显式失败，实际=' + preview(otherRename));
  assert.equal(otherRename.code, 'forbidden', '他人 rename code 应为 forbidden，实际=' + preview(otherRename.code));

  const otherHistory = await callApi('getMemoryHistory', { actor: other, factId: fact.factId });
  assert.equal(otherHistory.ok, false, '❌ 他人 history 应显式失败，实际=' + preview(otherHistory));
  assert.equal(otherHistory.code, 'forbidden', '他人 history code 应为 forbidden，实际=' + preview(otherHistory.code));

  const invalidActor = await callApi('insertIntoMemory', { actor: '   ', factId: fact.factId, text: 'Y' });
  assert.equal(invalidActor.ok, false, '❌ 非法 actor 的 insert 应显式失败，实际=' + preview(invalidActor));
  assert.equal(invalidActor.code, 'invalid_input', '非法 actor code 应为 invalid_input，实际=' + preview(invalidActor.code));

  const after = factOf(owner, fact.factId);
  assert.equal(after.text, before.text, '越权/非法失败不得改正文，实际=' + preview(after.text));
  assert.equal(after.version, before.version, '越权/非法失败不得增 version，实际=' + preview(after.version));
});

// ==================================================================================
// f) 落盘与读回
// ==================================================================================
test('T4.5-f 落盘与读回：写入后同路径新 store 读回正文/version；history 重复读取深相等', async () => {
  const actor = 'ds-b4-f';
  const fact = createFact(actor, '持久化原文');

  const inserted = await callApi('insertIntoMemory', { actor, factId: fact.factId, text: '·追加' });
  assert.equal(inserted.ok, true, '夹具：insert 应成功，实际=' + preview(inserted));
  const renamed = await renameWith(actor, fact.factId, '持久化改名');
  assert.equal(renamed.ok, true, '夹具：rename 应成功，实际=' + preview(renamed));

  // HTTP 每请求都新建 store：同路径新实例必须读回落盘结果
  const fresh = memoryModule.createMemoryStore({ filePath: MEMORY_PATH });
  const got = fresh.get(actor, fact.factId);
  assert.equal(got.ok, true, '新 store 读回失败，实际=' + preview(got));
  assert.equal(got.fact.text, '持久化原文·追加', '新 store 读回正文不符，实际=' + preview(got.fact.text));
  assert.equal(got.fact.version, 3, '新 store 读回 version 不符（应为 3），实际=' + preview(got.fact.version));
  assert.equal(got.fact.title ?? got.fact.name, '持久化改名', '新 store 读回名称不符，实际=' + preview(got.fact.title ?? got.fact.name));

  const first = await historyOf(actor, fact.factId);
  const second = await historyOf(actor, fact.factId);
  assert.deepEqual(second, first, 'history 重复读取应深相等（持久化读回、不得漂移）；实际=' + preview(first) + ' vs ' + preview(second));
  assert.equal(first[first.length - 1].version, 3, 'history 最新 version 应为 3，实际=' + preview(first[first.length - 1].version));
});

// ==================================================================================
// g) 执行接线（批次 4 主题）
// ==================================================================================
test('T4.5-g 执行接线：memoryHttp.js / app/api/tomorrow/memory/** 引用三命令，且 not_found→404 映射保留', () => {
  const memoryHttpPath = path.join(ROOT, 'server', 'tomorrow', 'memoryHttp.js');
  const wiringFiles = [memoryHttpPath, ...walkJs(path.join(ROOT, 'app', 'api', 'tomorrow', 'memory'))];
  assert.ok(fs.existsSync(memoryHttpPath), '夹具：server/tomorrow/memoryHttp.js 必须存在');
  const sources = new Map();
  for (const file of wiringFiles) {
    try {
      sources.set(file, fs.readFileSync(file, 'utf8'));
    } catch (_) {
      /* 忽略不可读文件；下面对每命令断言至少一处可读引用 */
    }
  }
  assert.ok(sources.size > 0, '生产入口文件均不可读：' + wiringFiles.map((file) => path.relative(ROOT, file)).join(', '));

  for (const name of COMMANDS) {
    const hits = [...sources.entries()]
      .filter(([, source]) => new RegExp('\\b' + name + '\\b').test(source))
      .map(([file]) => path.relative(ROOT, file));
    assert.ok(
      hits.length > 0,
      '❌ 执行接线缺失：server/tomorrow/memoryHttp.js 与 app/api/tomorrow/memory/** 均未引用 ' + name +
        '（批次 4「执行接线」：不得只扩展 memory.js 而不接生产入口）',
    );
  }

  const http = sources.get(memoryHttpPath) || '';
  assert.match(http, /not_found\s*:\s*404/, 'memoryHttp 的 not_found→404 错误码映射必须保留');
});

// ==================================================================================
// h) 回归护栏（现在应绿）：既有 create / update(CAS) / delete / view
// ==================================================================================
test('T4.5-h 回归护栏（现在应绿）：既有 create / update(CAS) / delete / view 语义不变', () => {
  const actor = 'ds-b4-h';
  const localStore = memoryModule.createMemoryStore({ filePath: MEMORY_PATH });

  const created = localStore.save(actor, { text: '回归记忆', scope: 'global' });
  assert.equal(created.ok, true, '既有 create 失败，实际=' + preview(created));
  const fact = created.fact;
  assert.equal(fact.version, 1, '既有 create version 应为 1');
  assert.equal(localStore.get(actor, fact.factId).ok, true, '既有 view(get) 失败');

  const updated = localStore.save(actor, { ...fact, text: '回归记忆改' });
  assert.equal(updated.ok, true, '既有 update 失败，实际=' + preview(updated));
  assert.equal(updated.fact.version, 2, '既有 update 后 version 应为 2');

  assert.equal(
    localStore.save(actor, { ...fact, text: '陈旧写入' }).code,
    'conflict',
    '既有 CAS：陈旧 version 应 conflict',
  );
  assert.equal(localStore.get('ds-b4-h-other', fact.factId).code, 'forbidden', '既有 view：他人读取应 forbidden');
  assert.equal(localStore.remove(actor, fact.factId, 1).code, 'conflict', '既有 delete：版本不符应 conflict');
  assert.equal(localStore.remove(actor, fact.factId, 2).ok, true, '既有 delete：正确版本应成功');
  assert.equal(localStore.list({ actor, scope: 'global' }).items.length, 0, '删除后列表应为空');
});

// ==================================================================================
// i) 回归护栏（现在应绿）：memory.js 既有导出与 store 方法集
// ==================================================================================
test('T4.5-i 回归护栏（现在应绿）：memory.js 既有导出与 store 方法集不变', () => {
  assert.equal(typeof memoryModule.createMemoryStore, 'function', 'createMemoryStore 导出不得丢失');
  assert.equal(typeof memoryModule.currentAffirmedFacts, 'function', 'currentAffirmedFacts 导出不得丢失');
  const localStore = memoryModule.createMemoryStore({ filePath: MEMORY_PATH });
  for (const method of ['get', 'list', 'save', 'remove', 'removeForce', 'selfReports', 'withReferences']) {
    assert.equal(typeof localStore[method], 'function', '既有 store 方法不得丢失：' + method);
  }
});
