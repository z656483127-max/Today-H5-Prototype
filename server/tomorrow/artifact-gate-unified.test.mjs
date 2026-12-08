// server/tomorrow/artifact-gate-unified.test.mjs —— 产物开关统一（task 4 · 第 1 项）验收
// 基线：master 00201de。唯一口径：server/tomorrow/generate/service.js
//   artifactGateEnabled(env, meta)：GENERATE_BYPASS='1' → 全开；否则仅聊天产物（meta.source 以 'chat.' 开头）可用；
//   chatArtifactEnv(env)：聊天入口（已上线）的写入侧调用环境（不再手写 env 注入），不改传入对象。
// 冻结契约：generateArtifact 开关关闭时不得读取 input（poison proxy → {enabled:false}，逐字不变）；
//           读取路由 /api/generate/v1/artifacts/[hash] 的既有行为（BYPASS 开 → 200；鉴权/404 顺序）不变。
// 运行（仓库根）：node --test server/tomorrow/artifact-gate-unified.test.mjs
// 注：已登记进 p5 清单（package.json p5TestFiles + scripts/p5-manifest.json）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { artifactGateEnabled, chatArtifactEnv, generateArtifact, readArtifact } from './generate/service.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-gate-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('artifactGateEnabled 唯一口径矩阵：BYPASS 全开；关闭时仅聊天产物可用；缺 meta/source 一律关', () => {
  assert.equal(artifactGateEnabled({ GENERATE_BYPASS: '1' }, null), true);
  assert.equal(artifactGateEnabled({ GENERATE_BYPASS: '1' }, { source: 'documents.render' }), true);
  assert.equal(artifactGateEnabled({}, { source: 'chat.visual' }), true, '聊天产物是已上线入口，恒可用');
  assert.equal(artifactGateEnabled({}, { source: 'chat.document' }), true);
  assert.equal(artifactGateEnabled({}, { source: 'documents.render' }), false);
  assert.equal(artifactGateEnabled({}, { source: 'generate.card' }), false);
  assert.equal(artifactGateEnabled({}, null), false);
  assert.equal(artifactGateEnabled({}, { mime: 'application/pdf' }), false, '缺 source 不得误开');
  assert.equal(artifactGateEnabled(undefined, { source: 'chat.visual' }), true);
  assert.equal(artifactGateEnabled(undefined, { source: 'x' }), false);
  /* source 必须是字符串：对象/空串不视为聊天产物 */
  assert.equal(artifactGateEnabled({}, { source: { startsWith: () => true } }), false);
});

test('冻结契约：generateArtifact 开关关闭时不读 input（poison proxy → enabled:false 逐字不变）', async () => {
  assert.deepEqual(await generateArtifact(new Proxy({}, { get() { throw Error('read'); } }), { env: {} }), { enabled: false });
});

test('chatArtifactEnv：聊天入口调用环境 = 原 env + GENERATE_BYPASS=1，不改传入对象', () => {
  const input = { STORE_DATA_DIR: 'x', GENERATE_BYPASS: '0' };
  const out = chatArtifactEnv(input);
  assert.equal(out.GENERATE_BYPASS, '1');
  assert.equal(out.STORE_DATA_DIR, 'x');
  assert.equal(input.GENERATE_BYPASS, '0', '传入对象不得被改写');
  assert.notEqual(out, input);
  /* 默认 env=process.env 时同样不破坏进程环境 */
  const before = process.env.GENERATE_BYPASS;
  const def = chatArtifactEnv();
  assert.equal(def.GENERATE_BYPASS, '1');
  assert.equal(process.env.GENERATE_BYPASS, before, '进程环境不得被改写');
});

test('写入侧统一：chat 来源经 chatArtifactEnv 持久化（无需全局 GENERATE_BYPASS），读回可用', async () => {
  const result = await generateArtifact({
    format: 'pdf',
    payload: { title: 'ChatDoc', markdown: '# Hello\n统一开关' },
    labels: { kind: 'unknown' },
    owner: 'u1',
    source: 'chat.document',
    turnId: null,
    nowMs: Date.now(),
  }, { root, env: chatArtifactEnv({}) });
  assert.equal(result.ok, true, JSON.stringify(result));
  const saved = readArtifact('u1', result.artifact.hash, { root });
  assert.equal(saved.ok, true);
  assert.equal(saved.meta.source, 'chat.document');
  /* 同一调用在没有 chatArtifactEnv 时（普通 env 无 BYPASS）仍走开关关闭 */
  const off = await generateArtifact({ source: 'generate.card', owner: 'u1', turnId: null, nowMs: Date.now() }, { root, env: {} });
  assert.deepEqual(off, { enabled: false });
});

test('读取路由用唯一口径：关闭时聊天产物 200、非聊天产物 404 generate.disabled、开启时全 200', async () => {
  /* 与冻结路由测试同款再托管：剥 import 行 → 路由内 artifactGate 兜底（同口径内联），
     注入 verifyOwnerRequest/gateOwnerRequest/readArtifact 三端口。 */
  let source = fs.readFileSync(new URL('../../app/api/generate/v1/artifacts/[hash]/route.js', import.meta.url), 'utf8');
  source = source.replace(/import[^;]+;/g, '');
  const injected = `const verifyOwnerRequest=()=>({actor:'u1'});const gateOwnerRequest=()=>globalThis.__gateOk;const readArtifact=()=>globalThis.__metaRead;`;
  const { GET } = await import('data:text/javascript;base64,' + Buffer.from(injected + source).toString('base64'));
  const previous = process.env.GENERATE_BYPASS;
  try {
    globalThis.__gateOk = { ok: true };
    const invoke = () => GET(new Request('https://fixture/a'), { params: Promise.resolve({ hash: 'a'.repeat(64) }) });

    delete process.env.GENERATE_BYPASS;
    globalThis.__metaRead = { ok: true, buffer: Buffer.from('x'), artifact: { mime: 'text/html', previewUrl: null }, meta: { filename: 'a.html', source: 'chat.visual' } };
    assert.equal((await invoke()).status, 200, '聊天产物不随开关启停');
    globalThis.__metaRead = { ok: true, buffer: Buffer.from('x'), artifact: { mime: 'application/pdf', previewUrl: null }, meta: { filename: 'a.pdf', source: 'documents.render' } };
    assert.equal((await invoke()).status, 404, '非聊天产物开关关闭 → 404');
    assert.equal((await (await invoke()).json()).code, 'generate.disabled');

    process.env.GENERATE_BYPASS = '1';
    assert.equal((await invoke()).status, 200, '开关开启 → 全量可读');
  } finally {
    if (previous === undefined) delete process.env.GENERATE_BYPASS;
    else process.env.GENERATE_BYPASS = previous;
    delete globalThis.__gateOk;
    delete globalThis.__metaRead;
  }
});
