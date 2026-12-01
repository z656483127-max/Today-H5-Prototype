import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

test('reserved ports stay unavailable when enable flags are set, without import or execution side effects', async (t) => {
  const flags = ['SCHEDULER_ENABLED', 'TOMORROW_SCHEDULER_ENABLED', 'TOMORROW_KNOWLEDGE_SOURCE_ENABLED'];
  const previous = flags.map(key => process.env[key]);
  for (const key of flags) process.env[key] = '1';
  t.after(() => {
    flags.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const attempts = [];
  const refuse = name => () => { attempts.push(name); throw new Error('Unexpected side effect: ' + name); };
  for (const name of ['fetch', 'setInterval', 'setTimeout']) t.mock.method(globalThis, name, refuse(name));
  for (const name of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'createWriteStream']) {
    t.mock.method(fs, name, refuse(name));
  }
  for (const name of ['writeFile', 'appendFile', 'mkdir']) t.mock.method(fs.promises, name, refuse(name));
  // The ESM loader opens the source files read-only while importing them.
  for (const [api, name] of [[fs, 'openSync'], [fs.promises, 'open']]) {
    const original = api[name];
    t.mock.method(api, name, (file, flags, ...args) => {
      if (flags === 'r' || flags === 0 || flags === undefined) return original.call(api, file, flags, ...args);
      return refuse(name)();
    });
  }
  syncBuiltinESMExports();

  const knowledge = (await import('./knowledge-source/index.js')).knowledgeSourceCapability;
  const scheduler = (await import('./scheduler/index.js')).schedulerCapability;
  const unreadable = new Proxy({}, { get() { throw new Error('Reserved port read input'); } });
  for (const part of [knowledge, scheduler]) {
    assert.equal(part.meta.enabled, false);
    for (const input of [undefined, null, unreadable, { action: 'tick' }, { action: 'register' }]) {
      const result = await part.run(input);
      assert.equal(result.ok, false);
      assert.equal(result.code, 'unavailable');
      assert.ok(result.reason);
    }
    const probe = await part.probe();
    assert.equal(probe.ok, false);
    assert.equal(probe.code, 'unavailable');
    assert.equal(probe.detail, probe.reason);
  }
  assert.deepEqual(attempts, []);
});
