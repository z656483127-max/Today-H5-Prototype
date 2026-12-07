// Y2 过期提示（2026-12-07 DSH）：夜间"我猜的"推断在页面打开后过了有效期，再点「对/不对」：
//   · 旧行为：前端把一切失败都当"刚才没处理成，可以再点一次"（实际永远失败）；
//   · 新行为：后端 404 + code nightly.expired，前端提示「这条推断已过期」并撤掉按钮；
//             只有网络/5xx 这类暂时失败才允许再点。
// 复现步骤（appendix）见 docs/deliveries/Y2-过期提示-复现与修复-20261207-dsh.md。
// 运行（仓库根）：node --test server/tomorrow/nightly-expired-prompt.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-expired-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_NIGHTLY_RUNS_PATH = path.join(dir, 'nightly-runs.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.P5_SESSION_ALLOW_INSECURE = '1';

// 与 nightly-authn-gate.test.mjs 同范式：不启动 Next 进程，把 '@/' 解析到仓库文件，直接调路由处理函数。
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
            return { url: pathToFileURL(cand).href, shortCircuit: true };
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

const { issueSession } = await import(pathToFileURL(path.join(ROOT, 'server/p5/auth.js')).href);
const { createMemoryStore } = await import('./memory.js');
const { scheduleNightlyReflection } = await import('./nightlyRunner.js');
const { resolveInference } = await import('./application/nightlyInference.js');
const { POST } = await import(pathToFileURL(path.join(ROOT, 'app/api/tomorrow/nightly/latest/route.js')).href);

const at = (hour, day = 1) => new Date(2026, 11, day, hour).getTime();
const memoryFile = () => process.env.TOMORROW_MEMORY_PATH;

function seedInference(actor) {
  createMemoryStore({ now: () => at(8) }).save(actor, { text: '我太累。今天我心烦。', scope: 'global' });
  createMemoryStore({ now: () => at(20) }).save(actor, { text: '我休息充分。今天我开心。', scope: 'global' });
  const r = scheduleNightlyReflection({ actor, now: at(23) });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.run.built.length, 1, '前提：凌晨生成了一条"我猜的"推断');
  return r.run.built[0].factId;
}

// 把推断的有效期改到指定时刻（存储口径：毫秒数；不改正文/版本，历史校验不受影响）。
function setExpiresAt(factId, expiresAt) {
  const raw = JSON.parse(fs.readFileSync(memoryFile(), 'utf8'));
  const fact = raw.facts.find((f) => f.factId === factId);
  assert.ok(fact, '前提：推断仍在存储里（过期只是读时判定，不删正文）');
  fact.expiresAt = expiresAt;
  fs.writeFileSync(memoryFile(), JSON.stringify(raw));
}

// 账号模式关着时路由走 demo 单 owner 边界：actor 必须等于 TOMORROW_DEMO_ACTOR。
// 本文件每个用例用不同 actor 验证隔离，所以调用时把这个测试旋钮指向当前 actor（路由同步读取）。
function post(actor, body) {
  const previousActor = process.env.TOMORROW_DEMO_ACTOR;
  const previousAuthn = process.env.TOMORROW_AUTHN_ENABLED;
  process.env.TOMORROW_DEMO_ACTOR = actor;
  process.env.TOMORROW_AUTHN_ENABLED = '0';
  try {
    return POST(new Request('http://localhost/api/tomorrow/nightly/latest', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-p5-session': issueSession(actor), 'x-requested-with': 'fetch' },
      body: JSON.stringify(body),
    }));
  } finally {
    if (previousActor === undefined) delete process.env.TOMORROW_DEMO_ACTOR; else process.env.TOMORROW_DEMO_ACTOR = previousActor;
    if (previousAuthn === undefined) delete process.env.TOMORROW_AUTHN_ENABLED; else process.env.TOMORROW_AUTHN_ENABLED = previousAuthn;
  }
}

test('过期后再点：404 + code nightly.expired（不再是笼统 not_found），且不产生确认事实', async () => {
  const actor = 'expired-owner';
  const id = seedInference(actor);
  setExpiresAt(id, Date.now() - 60_000);
  // 前提：这条记录读出来就是 not_found——旧代码正因此把"过期"当"暂时失败"。
  assert.equal(createMemoryStore().get(actor, id).ok, false);

  const before = JSON.parse(fs.readFileSync(memoryFile(), 'utf8')).facts.filter((f) => f.actor === actor).length;
  for (const verdict of ['confirm', 'deny']) {
    const res = await post(actor, { factId: id, verdict });
    assert.equal(res.status, 404, verdict + '：过期推断必须 404');
    const body = await res.json();
    assert.equal(body.object, 'error');
    assert.equal(body.code, 'nightly.expired', '前端靠这个 code 区分"已过期"与"暂时失败"');
    assert.match(body.message, /已过期/, '给用户看的话要明说已过期');
  }
  const after = JSON.parse(fs.readFileSync(memoryFile(), 'utf8')).facts.filter((f) => f.actor === actor).length;
  assert.equal(after, before, '两次点击都没有悄悄写入任何东西');
});

test('没过期时点「对」：仍按原成功路径确认（200 nightlyInferenceResolved）；确认后旧页面再点报已过期', async () => {
  const actor = 'live-owner';
  const id = seedInference(actor);
  setExpiresAt(id, Date.now() + 3_600_000);
  const res = await post(actor, { factId: id, verdict: 'confirm' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.object, 'nightlyInferenceResolved');
  assert.equal(body.ok, true);
  assert.equal(body.verdict, 'confirm');
  assert.doesNotMatch(body.fact.text, /我猜|待核对/);
  assert.equal(createMemoryStore().get(actor, id).ok, false, '推断已撤下');
  // 另一个标签页还留着旧按钮再点：事实已不在 → 也应是"已过期"，不是"可以再点一次"。
  const again = await post(actor, { factId: id, verdict: 'deny' });
  assert.equal(again.status, 404);
  assert.equal((await again.json()).code, 'nightly.expired');
});

test('不是"过期"的失败不误报：非推断 400 nightly.not_inference；可重试错误保留原 code', async () => {
  const actor = 'other-owner';
  const plain = createMemoryStore().save(actor, { text: '我对花生过敏', scope: 'global' }).fact;
  const res = await post(actor, { factId: plain.factId, verdict: 'deny' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'nightly.not_inference');

  // 应用服务层：存储暂时失败必须原样上报 storage_error（前端才允许"可以再点一次"）。
  const storage = resolveInference('other-owner', 'x', 'confirm', { store: { get: () => ({ ok: false, code: 'storage_error' }) } });
  assert.equal(storage.ok, false);
  assert.equal(storage.code, 'storage_error');
  // 真正"读不到/已过期"才归 expired。
  assert.equal(resolveInference('other-owner', 'x', 'confirm', { store: { get: () => ({ ok: false, code: 'not_found' }) } }).code, 'expired');
});

test('前端三态：过期 → 撤按钮并说已过期；暂时失败 → 才说"可以再点一次"；成功 → 结论句', () => {
  const source = fs.readFileSync(path.join(ROOT, 'public/tomorrow-reflection.js'), 'utf8');
  const start = source.indexOf('  function verdictFailureKind(');
  const end = source.indexOf('  function render(');
  assert.ok(start >= 0 && end > start, '前端把三态归类与呈现抽成可单测的函数');
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(source.slice(start, end), ctx);

  assert.equal(ctx.verdictFailureKind(null), 'retry', '断网 → 可以再点一次');
  assert.equal(ctx.verdictFailureKind({ ok: true }), 'ok');
  assert.equal(ctx.verdictFailureKind({ ok: false, status: 503, code: 'nightly.storage_error' }), 'retry');
  assert.equal(ctx.verdictFailureKind({ ok: false, status: 404, code: 'nightly.expired' }), 'expired');
  assert.equal(ctx.verdictFailureKind({ ok: false, status: 404 }), 'expired', '旧服务端只回 404 时也按永不会成功处理');

  const row = { textContent: '' }, t = { textContent: '我猜的：某某——对吗？' };
  assert.equal(ctx.applyVerdictOutcome({ ok: false, status: 404, code: 'nightly.expired' }, 'confirm', row, t, '某某'), 'expired');
  assert.equal(row.textContent, '这条推断已过期，不能再确认了。');
  assert.equal(t.textContent, '我猜的：某某——对吗？', '过期不改写"我猜的"那句（整行已替换）');

  const row2 = { textContent: '' }, t2 = { textContent: '我猜的：某某——对吗？' };
  assert.equal(ctx.applyVerdictOutcome({ ok: false, status: 503 }, 'confirm', row2, t2, '某某'), 'retry');
  assert.equal(row2.textContent, '');
  assert.match(t2.textContent, /可以再点一次/);

  const row3 = { textContent: '' }, t3 = { textContent: 'x' };
  assert.equal(ctx.applyVerdictOutcome({ ok: true }, 'confirm', row3, t3, '某某'), 'ok');
  assert.match(row3.textContent, /记下了/);
  const row4 = { textContent: '' };
  assert.equal(ctx.applyVerdictOutcome({ ok: true }, 'deny', row4, { textContent: 'x' }, '某某'), 'ok');
  assert.match(row4.textContent, /撤下了/);

  // 接线：点击处理只在 retry 时恢复按钮；过期分支用 EXPIRED_TEXT 替换整行（按钮随之消失）。
  assert.match(source, /verdictFailureKind\(res\)/, '点击回调使用三态归类');
  assert.match(source, /kind === 'retry'/, '只有暂时失败才恢复按钮');
  assert.match(source, /body\.code/, '失败响应要解析 error code');
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML/, '仍然只用 textContent');
});
