import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import shared from '../lib/contracts/messageReactions.cjs';
import published from '../public/tomorrow-reactions.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const generator = 'scripts/build-muse-reactions.mjs';
const source = 'lib/contracts/messageReactions.cjs';
const target = 'public/tomorrow-reactions.js';
function run(cwd, ...args) {
  const result = spawnSync(process.execPath, [generator, ...args], { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

test('the checked-in static Muse contract matches the shared contract', () => {
  const check = run(root, '--check');
  assert.equal(check.status, 0, check.stderr);
});

test('classic browser script and CommonJS consumers resolve the same seven reactions and aliases', async () => {
  const browser = { window: {} };
  vm.runInNewContext(await readFile(path.join(root, target), 'utf8'), browser);
  const loaded = browser.window.TomorrowReactions;
  assert.deepEqual(published.entries, shared.entries);
  assert.deepEqual(JSON.parse(JSON.stringify(loaded.entries)), shared.entries);
  for (const contract of [shared, published, loaded]) {
    assert.equal(contract.entries.length, 7);
    for (const entry of contract.entries) {
      assert.equal(contract.resolve(entry.code), entry);
      assert.equal(contract.resolve(entry.emoji), entry);
    }
    assert.equal(contract.resolve('❤'), contract.resolve('heart'));
    assert.equal(contract.resolve('unknown'), null);
  }
});

test('check reports drift without writing, and generation restores the static contract', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'muse-reactions-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const file of [generator, source, target]) {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await copyFile(path.join(root, file), path.join(dir, file));
  }
  const stale = '// local edit\n';
  const output = path.join(dir, target);
  await writeFile(output, stale);
  const failed = run(dir, '--check');
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /public\/tomorrow-reactions\.js is stale/);
  assert.equal(await readFile(output, 'utf8'), stale);

  const revision = (text) => text.replace("'赞同'", "'临时标签'");
  const fixtureSource = path.join(dir, source);
  await writeFile(fixtureSource, revision(await readFile(fixtureSource, 'utf8')));
  const generated = run(dir);
  assert.equal(generated.status, 0, generated.stderr);
  const expected = revision((await readFile(path.join(root, target), 'utf8')).replaceAll('\r\n', '\n'));
  assert.match(expected, /临时标签/);
  assert.equal(await readFile(output, 'utf8'), expected);
  await writeFile(output, expected.replaceAll('\n', '\r\n'));
  const checked = run(dir, '--check');
  assert.equal(checked.status, 0, checked.stderr);
});
