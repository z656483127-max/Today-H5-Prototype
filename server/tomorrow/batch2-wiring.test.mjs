import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-batch2-wiring-'));
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'feedback.json');
process.env.STORE_BACKEND = 'sqlite';
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
process.env.P5_SESSION_SECRET = 'batch2-isolated-test-session-secret';
delete process.env.TOMORROW_DEMO_ACTOR;

module.registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') return { url: pathToFileURL(path.join(root, 'node_modules/next/server.js')).href, shortCircuit: true };
    if (specifier.startsWith('@/')) {
      const base = path.join(root, specifier.slice(2));
      for (const file of [base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
});

const { admitCandidate, listCandidates } = await import('./admission.js');
const { routeCandidates, createRouteQueue } = await import('./router.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const { issueSession } = await import('../p5/auth.js');
const capabilityRoute = await import('../../app/api/tomorrow/capabilities/route.js');
after(() => {
  globalThis.__todaySqlite?.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('admission → owner readback → L1 route → queue keeps rejected candidates out of downstream storage', async () => {
  const now = Date.parse('2035-01-01T00:00:00Z');
  const payload = {
    fact: '候选源原文',
    evidences: [{ text: '用户明确提供的来源原文', observedAt: new Date(now - 1000).toISOString() }],
    freshUntil: new Date(now + 1000).toISOString(),
  };
  const a = await admitCandidate({ actor: 'batch2-a', source: 'explicit-note', payload });
  const b = await admitCandidate({ actor: 'batch2-b', source: 'explicit-note', payload });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  const rejected = await admitCandidate({ actor: 'batch2-a', source: 'explicit-note', payload: { ...payload, evidences: [] } });
  assert.equal(rejected.reasonCode, 'no_evidence');
  const readback = await listCandidates({ actor: 'batch2-a' });
  assert.deepEqual(readback.items.map(c => c.id), [a.candidate.id]);
  assert.deepEqual((await listCandidates({ actor: 'batch2-b' })).items.map(c => c.id), [b.candidate.id]);
  const db = ensureSqlite();
  const tasksBefore = db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n;
  const queue = createRouteQueue();
  const result = routeCandidates(readback.items, { now, queue });
  assert.equal(result[0].lane, 'queue');
  assert.deepEqual(queue.list(), result);

  for (const changes of [{ taboo: true }, { suppressed: true }, { duplicateOf: b.candidate.id }, { freshUntil: now }]) {
    const denied = routeCandidates([{ ...readback.items[0], score: 100, ...changes }], { now, queue });
    assert.equal(denied[0].lane, 'refuse');
  }
  const fast = routeCandidates([{ ...readback.items[0], score: 95 }], { now, queue });
  assert.equal(fast[0].lane, 'fast');
  assert.deepEqual(queue.list(), result);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n, tasksBefore);
  assert.deepEqual(await listCandidates({ actor: 'batch2-a' }), readback);
});

test('owner capabilities HTTP handler exposes both unavailable ports with reasons and keeps the authentication gate', async () => {
  const noSession = await capabilityRoute.GET(new Request('http://local/api/tomorrow/capabilities'));
  assert.equal(noSession.status, 401);
  const response = await capabilityRoute.GET(new Request('http://local/api/tomorrow/capabilities', {
    headers: { 'x-p5-session': issueSession('demo-operator') },
  }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.object, 'capabilities');
  assert.equal(body.allOk, false);
  assert.deepEqual(body.items.map(x => x.id), ['search', 'embed', 'search-paid', 'knowledge-source', 'scheduler', 'connector', 'health-source', 'executor', 'nightly-runner']);
  for (const id of ['knowledge-source', 'scheduler']) {
    const port = body.items.find(x => x.id === id);
    assert.equal(port.enabled, false);
    assert.equal(port.probe.ok, false);
    assert.ok(port.probe.detail.trim());
  }
  assert.match(body.items.find(x => x.id === 'scheduler').probe.detail, /scheduler disabled\/manual trigger only/);
});
