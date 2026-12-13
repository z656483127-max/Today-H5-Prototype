// ds-p1-sidechat-lock.test.mjs —— P1-4 旁聊并发写锁被错误释放（TDD 红灯）DSH 冻结反例
// 基线：c278c1c（全量 1795 绿）。缺陷当前可复现：本文件现在应红；Codex 修复后同一命令应转绿。
// 本文件只冻结验收口径：只写测试文件，不改产品代码、不改 package.json、不启服务、不联网、不写仓库 data/（全部临时目录）。
//
// 【缺陷（Codex 全局复盘 P1 旁聊写锁；已实测互斥失效）】
//   app/api/tomorrow/conversations/route.js transaction()（:47–:65）：
//   · 竞争失败：fs.openSync(lockPath, 'wx') 抛 EEXIST → catch 返回 503「conversations store busy」；
//   · 但 finally 的释放守卫是 `if (fd !== undefined)`（fd 初值 null，而 null !== undefined 恒真）→
//     即使本次【从未取得锁】，仍执行 fs.unlinkSync(lockPath) —— 删除【另一写者 A】持有的锁；
//   · 后果：A 仍在事务内（读最新→变换→落盘），锁却已消失；下一个写者 C 立即取得锁 → 200 并落盘 →
//     A 稍后落盘还会覆盖 C 的结果 → 同一时刻两个写者同时在事务中，互斥失效。
//   · 对照：server/tomorrow/fileLock.js withFileLock 只在「本进程取得锁」（fd 有效）后才 release；
//     memory.js 走 withFileLock，无此缺陷。
//
// 【冻结契约（Codex 按此修复；本文件是 P1-4 的唯一验收口径）】
//   1) 写锁互斥：同一 convos.json 资源上并发写（POST 改名 / DELETE 删除）时，同一时刻只有 1 个写者持有锁；
//   2) 未获锁的请求：返回显式失败 503（{object:'error', code:'demo.storage_error', message:'conversations store busy'}），
//      且【不得释放任何锁】——失败后锁文件必须仍然存在（或等价的持锁机制继续阻塞后续写）；
//   3) 原写者释放前，后续写必须仍被拒绝（503）或等待，不得 200 落盘；
//   4) 原写者释放后，下一个写者必须成功（200 且落盘）；互斥有效：不会有两个写者在重叠窗口内同时 200 落盘；
//   5) 边界（本文件不验收 / 不冻结）：不冻结锁的具体实现（锁文件 / flock / 目录锁 / 等待重试均可），
//      只冻结可观察行为：失败者不得解除他人持有的锁、持锁期间他人不得成功写、持有者结束后下一位可正常写；
//      不冻结 convos.json 内部格式、不冻结附加字段、不冻结「失败后重试」的策略（等待与显式 503 都算顺序化）；
//      不冻结 503 之外的等价显式失败码位（本文件锁定现有口径 demo.storage_error）。
//
// 【与 Codex 报告验收条件的对应（全局复盘 P1 旁聊写锁一行）】
//   · 「覆盖两个旁聊写者同时改名或删除」           → a/b/f（改名与删除两种竞争场景，f 为真实并发 worker）
//   · 「竞争失败的请求不能释放别人的锁」           → a/b/c/f（失败后锁文件必须仍在 + 后续写仍被拒）
//   · 「原持有者结束后，新写入可正常执行」         → d/e（释放后下一个写者 200 且落盘）
//
// 【反例断言（≥4；本文件冻结 0 + a–f 共 7 组；修复前预期 4 红 3 绿）】
//   0) 契约存在性/夹具护栏：路由 GET/POST/DELETE 可加载；无竞争写读闭环 200（应绿，证明夹具与别名接线正确）
//   a) 锁互斥·改名：A 持锁时 B POST 改名 → 503 显式失败；且 A 的锁不得被释放（锁文件仍在）      —— 现在红
//   b) 锁互斥·删除：A 持锁时 B DELETE → 503 显式失败；且 A 的锁不得被释放                        —— 现在红
//   c) 失败不释放他人锁·后续写仍被拒：B 失败后 C 在 A 持锁期间再写 → 仍 503、不得 200 落盘      —— 现在红
//   d) 原写者释放 → 下一个写者成功（改名 200 + 落盘）                                            —— 应绿
//   e) 原写者释放 → 下一个写者成功（删除 200 + removed:true + 落盘）                             —— 应绿
//   f) 真实并发互斥（worker）：A 持锁写入期间 B/C 不得 200、不得删锁；A 结束后落盘为 A 的结果   —— 现在红
//
// 运行（仓库根）：node --test server/tomorrow/ds-p1-sidechat-lock.test.mjs
// 接绿要求（Codex）：修复 transaction 的锁释放守卫（只有取得锁的写者才能释放锁；建议复用 fileLock.withFileLock），
//   成功路径（200 形状/错误信封/标题 ≤100 校验/actor 隔离）不得改变；本文件不改 package.json。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-p1-sidechat-lock-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（本文件不写仓库 data/）----
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_CONVOS_PATH = path.join(dir, 'convos.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
process.env.RATE_LIMIT_MAX = '1000';
process.env.P5_SESSION_SECRET = 'ds-p1-sidechat-lock-secret';
process.env.TOMORROW_DEMO_ACTOR = 'p1-lock-alice';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

// ---- @/ 与 next/server 别名（与 routes-*.test.mjs 同模式；Node ≥ 22 的 module.registerHooks）----
function installAliasHooks() {
  if (typeof module.registerHooks === 'function') {
    module.registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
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
  }
}
installAliasHooks();

const toUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;

const ROUTE = await import(toUrl('app/api/tomorrow/conversations/route.js'));
const auth = await import(toUrl('server/p5/auth.js'));

const ACTOR = process.env.TOMORROW_DEMO_ACTOR;
const TOKEN = auth.issueSession(ACTOR);
assert.ok(TOKEN, '夹具：P5_SESSION_SECRET 已配置，应能签发会话');

const CONVOS_PATH = process.env.TOMORROW_CONVOS_PATH;
const LOCK_PATH = CONVOS_PATH + '.lock';
const BUSY_CODE = 'demo.storage_error';
const BUSY_MESSAGE = 'conversations store busy';

test.after(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

// ---------------- 共用夹具 ----------------
const preview = (value) => {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > 300 ? text.slice(0, 300) + '…' : text;
  } catch (_) {
    return String(value);
  }
};

function seedStore(convos) {
  fs.mkdirSync(path.dirname(CONVOS_PATH), { recursive: true });
  fs.writeFileSync(CONVOS_PATH, JSON.stringify({ version: 1, convos }, null, 2), 'utf8');
}
function readStore() {
  return JSON.parse(fs.readFileSync(CONVOS_PATH, 'utf8'));
}
function titleOf(id) {
  const row = readStore().convos.find((c) => c.id === id);
  return row ? row.title : null;
}
function lockExists() {
  return fs.existsSync(LOCK_PATH);
}
function clearLock() {
  try { fs.rmSync(LOCK_PATH, { force: true }); } catch (_) { /* ignore */ }
}
// 模拟「写者 A 已取得锁」：与当前实现 openSync('wx') 产出的空锁文件同形态；
// 与 fileLock 修复形态（含 PID 的新鲜锁）同样被 isStaleLock 视为有效持有（mtime < 30s）。
function holdLock() {
  assert.ok(!lockExists(), '夹具：持锁前不得有残留锁（请确认上一用例已清理）');
  fs.writeFileSync(LOCK_PATH, '', { flag: 'wx' });
}
// 模拟「写者 A 事务结束，释放自己的锁」。（容忍锁已被错误释放的现状：缺陷未修复时 d/e 的正向断言仍可运行）
function releaseLock() {
  fs.rmSync(LOCK_PATH, { force: true });
}

function postReq({ actor = ACTOR, body } = {}) {
  return new Request('http://local/api/tomorrow/conversations', {
    method: 'POST',
    headers: { 'x-p5-session': auth.issueSession(actor), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
function delReq(id, actor = ACTOR) {
  return new Request('http://local/api/tomorrow/conversations?id=' + encodeURIComponent(id), {
    method: 'DELETE',
    headers: { 'x-p5-session': auth.issueSession(actor) },
  });
}
function getReq(actor = ACTOR) {
  return new Request('http://local/api/tomorrow/conversations', {
    headers: { 'x-p5-session': auth.issueSession(actor) },
  });
}
async function call(res) {
  return { status: res.status, body: await res.json().catch(() => null) };
}
function assertBusy(r, label) {
  assert.equal(r.status, 503, label + ' 竞争失败的写请求必须返回 503 显式失败，实际=' + preview(r));
  assert.equal(r.body && r.body.object, 'error', label + ' 失败体必须为错误信封，实际=' + preview(r.body));
  assert.equal(r.body && r.body.code, BUSY_CODE, label + ' 失败码必须为 ' + BUSY_CODE + '，实际=' + preview(r.body));
  assert.equal(r.body && r.body.message, BUSY_MESSAGE, label + ' 失败文案必须为「' + BUSY_MESSAGE + '」，实际=' + preview(r.body));
}

const C1 = { id: 'c1', actor: ACTOR, title: '旧名', createdAt: 1000, updatedAt: 1000 };

// ---------------- worker（真实并发写者 A；共享进程 env → 同一 TOMORROW_CONVOS_PATH） ----------------
const WORKER_CODE = `
const { parentPort, workerData } = require('node:worker_threads');
const module = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const ROOT = workerData.root;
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
(async () => {
  try {
    const mod = await import(workerData.routeUrl);
    const req = new Request(workerData.url, {
      method: 'POST',
      headers: { 'x-p5-session': workerData.token, 'content-type': 'application/json' },
      body: workerData.body,
    });
    const res = await mod.POST(req);
    let body = null;
    try { body = await res.json(); } catch (_) {}
    parentPort.postMessage({ ok: true, status: res.status, body });
  } catch (error) {
    parentPort.postMessage({ ok: false, error: String((error && error.message) || error) });
  }
})();
`;

function waitLock(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const tick = () => {
      if (fs.existsSync(LOCK_PATH)) return resolve(true);
      if (Date.now() >= deadline) return resolve(false);
      setTimeout(tick, 2);
    };
    tick();
  });
}
function waitWorker(worker, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.terminate().catch(() => {});
      reject(new Error('worker 写者 A 超时 ' + timeoutMs + 'ms'));
    }, timeoutMs);
    worker.once('message', (msg) => { clearTimeout(timer); resolve(msg); });
    worker.once('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

// ---------------- 反例断言 ----------------

// 0) 契约存在性/夹具护栏（应恒绿：证明别名接线、会话签发、无竞争写读闭环都正确，
//    使 a/b/c/f 的红只可能来自缺陷本身，而不是夹具损坏）。
test('P1-4-0 契约存在性与夹具护栏：路由可加载、无竞争写读闭环 200', async () => {
  clearLock();
  seedStore([]);
  assert.equal(typeof ROUTE.GET, 'function', 'GET 必须为函数');
  assert.equal(typeof ROUTE.POST, 'function', 'POST 必须为函数');
  assert.equal(typeof ROUTE.DELETE, 'function', 'DELETE 必须为函数');
  const created = await call(await ROUTE.POST(postReq({ body: { title: '首条侧聊' } })));
  assert.equal(created.status, 200, '无竞争时 POST 应 200，实际=' + preview(created));
  assert.equal(created.body.created, true, '无 id 创建应 created:true，实际=' + preview(created.body));
  const listed = await call(await ROUTE.GET(getReq()));
  assert.equal(listed.status, 200, '无竞争时 GET 应 200');
  assert.equal(listed.body.items.length, 1, '读回应含刚创建的侧聊');
  assert.equal(listed.body.items[0].title, '首条侧聊');
  assert.ok(!lockExists(), '成功事务结束后应释放自己的锁（无残留）');
});

// a) 锁互斥·改名：竞争失败者不得释放他人锁 —— 现在红（B 的 finally 删掉了 A 的锁）
test('P1-4-a 锁互斥·改名：A 持锁时 B 改名 → 503 显式失败，且 A 的锁不得被释放', async () => {
  clearLock();
  seedStore([C1]);
  holdLock(); // 写者 A 已取得锁
  const b = await call(await ROUTE.POST(postReq({ body: { id: 'c1', title: 'B新名' } })));
  assertBusy(b, 'B(改名)');
  assert.ok(lockExists(), '❌ 缺陷复现：未取得锁的请求删除了他人锁（.lock 文件消失）——失败者不得释放任何锁');
  assert.equal(titleOf('c1'), '旧名', '失败者的改名不得落盘');
  clearLock();
});

// b) 锁互斥·删除：竞争失败者不得释放他人锁 —— 现在红
test('P1-4-b 锁互斥·删除：A 持锁时 B 删除 → 503 显式失败，且 A 的锁不得被释放', async () => {
  clearLock();
  seedStore([C1]);
  holdLock(); // 写者 A 已取得锁
  const b = await call(await ROUTE.DELETE(delReq('c1')));
  assertBusy(b, 'B(删除)');
  assert.ok(lockExists(), '❌ 缺陷复现：未取得锁的删除请求删除了他人锁（.lock 文件消失）——失败者不得释放任何锁');
  assert.equal(readStore().convos.length, 1, '失败者的删除不得落盘');
  clearLock();
});

// c) 失败不释放他人锁 · 后续写仍被拒 —— 现在红（B 删锁后 C 返回 200 并落盘 → 互斥失效）
test('P1-4-c 失败不释放他人锁：B 失败后 C 在 A 持锁期间再写 → 仍 503，不得 200 落盘', async () => {
  clearLock();
  seedStore([C1]);
  holdLock(); // 写者 A 已取得锁
  const b = await call(await ROUTE.POST(postReq({ body: { id: 'c1', title: 'B名' } })));
  assertBusy(b, 'B(第一次)');
  const c = await call(await ROUTE.POST(postReq({ body: { id: 'c1', title: 'C名' } })));
  assert.equal(c.status, 503, '❌ 缺陷复现：原写者 A 未释放前，后续写 C 返回 200（应为 503 或等待）——锁被 B 错误释放导致互斥失效，实际=' + preview(c));
  assertBusy(c, 'C(失败后立即再写)');
  assert.ok(lockExists(), '❌ 缺陷复现：B 失败后锁文件消失（应仍由 A 持有）');
  assert.equal(titleOf('c1'), '旧名', '❌ 缺陷复现：A 持锁期间 C 已 200 落盘（title 被改写为 ' + preview(titleOf('c1')) + '）');
  clearLock();
});

// d) 原写者释放 → 下一个写者成功（改名）—— 应恒绿（锁协议正常路段的护栏）
test('P1-4-d 原写者释放后：下一个写者改名成功（200 + 落盘）', async () => {
  clearLock();
  seedStore([C1]);
  holdLock();
  const b = await call(await ROUTE.POST(postReq({ body: { id: 'c1', title: 'B名' } })));
  assertBusy(b, 'B(持锁期间)');
  releaseLock(); // 写者 A 事务结束，释放自己的锁
  const d = await call(await ROUTE.POST(postReq({ body: { id: 'c1', title: 'D名' } })));
  assert.equal(d.status, 200, '原持有者结束后，新写入必须成功，实际=' + preview(d));
  assert.equal(d.body && d.body.item && d.body.item.title, 'D名', '响应 item.title 应为 D名');
  assert.equal(titleOf('c1'), 'D名', '释放后的写入必须落盘');
  assert.ok(!lockExists(), '成功写者结束事务后应释放自己的锁');
});

// e) 原写者释放 → 下一个写者成功（删除）—— 应恒绿
test('P1-4-e 原写者释放后：下一个写者删除成功（200 + removed:true + 落盘）', async () => {
  clearLock();
  seedStore([C1]);
  holdLock();
  const b = await call(await ROUTE.DELETE(delReq('c1')));
  assertBusy(b, 'B(持锁期间)');
  releaseLock(); // 写者 A 事务结束，释放自己的锁
  const d = await call(await ROUTE.DELETE(delReq('c1')));
  assert.equal(d.status, 200, '原持有者结束后，新删除必须成功，实际=' + preview(d));
  assert.equal(d.body && d.body.removed, true, '响应 removed 应为 true');
  // R2（2026-12-13 DSH）：删除=从列表移除（持久隐藏标记），历史消息保留；行仍在但 hidden=true。
  const remained = readStore().convos.filter((c) => c.id === 'c1');
  assert.equal(remained.length, 1, '释放后的隐藏标记必须落盘（行保留）');
  assert.equal(remained[0].hidden, true, '删除必须写 hidden=true');
  assert.ok(!lockExists(), '成功写者结束事务后应释放自己的锁');
});

// f) 真实并发互斥（worker 写者 A 在另一线程执行真实 POST 事务）—— 现在红
test('P1-4-f 真实并发互斥：A 持锁写入期间 B/C 不得 200、不得删锁；A 结束后落盘为 A 的结果', async () => {
  clearLock();
  // 大 store 拉宽 A 的事务窗口（读 + parse + stringify + 写 + fsync 需几十~几百 ms），
  // 使 B/C 两次竞争尝试必然落在 A 持锁期间，并发断言无时序 flake。
  const pad = 'x'.repeat(160);
  const convos = [{ id: 'big-0', actor: ACTOR, title: '旧名', createdAt: 1, updatedAt: 1 }];
  let target = 8 * 1024 * 1024;
  for (let i = 1, bytes = 200; bytes < target; i++) {
    assert.ok(i < 80000, '夹具：大 store 规模超界');
    convos.push({ id: 'big-' + i, actor: ACTOR, title: 't' + i + '-' + pad, createdAt: i, updatedAt: i });
    bytes += 200;
  }
  seedStore(convos);

  const worker = new Worker(WORKER_CODE, {
    eval: true,
    workerData: {
      root: ROOT,
      routeUrl: toUrl('app/api/tomorrow/conversations/route.js'),
      url: 'http://local/api/tomorrow/conversations',
      token: TOKEN,
      body: JSON.stringify({ id: 'big-0', title: 'A名' }),
    },
  });
  try {
    const locked = await waitLock(5000);
    assert.ok(locked, '夹具：worker 写者 A 未在 5s 内取得锁');
    // B：A 持锁期间的竞争失败者
    const b = await call(await ROUTE.POST(postReq({ body: { id: 'big-0', title: 'B名' } })));
    assertBusy(b, 'B(并发竞争)');
    assert.ok(lockExists(), '❌ 缺陷复现：B 失败后 A 的锁被删除（锁文件消失）——失败者不得释放他人锁');
    // C：失败后立即再写（必须仍被 A 的锁拒绝）
    const c = await call(await ROUTE.POST(postReq({ body: { id: 'big-0', title: 'C名' } })));
    assert.equal(c.status, 503, '❌ 缺陷复现：A 持锁期间 C 返回 200——互斥失效（两个写者在重叠窗口内都可 200 落盘），实际=' + preview(c));
    assertBusy(c, 'C(并发竞争)');
    // A：原持有者自身必须成功
    const a = await waitWorker(worker, 20000);
    assert.ok(a.ok, 'worker 写者 A 异常：' + preview(a));
    assert.equal(a.status, 200, '写者 A 应成功落盘，实际=' + preview(a));
    assert.ok(!lockExists(), 'A 结束后应释放自己的锁');
    assert.equal(titleOf('big-0'), 'A名', '最终落盘应为原持有者 A 的结果（不得被抢占锁的写者改写）');
  } finally {
    await worker.terminate().catch(() => {});
    clearLock();
  }
});
