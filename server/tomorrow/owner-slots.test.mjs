import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createSceneStore } from './sceneContext.js';
import { createQuotaStore, quotaKeyOf } from './engagementQuota.js';
import { businessDayKey } from './businessDay.js';
const exec = promisify(execFile);
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-slots-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { scene: path.join(dir, 'scene.json'), quota: path.join(dir, 'quota.json') };
}
test('owner slots migrate legacy scene and quota without dropping the previous owner', t => {
  const files = fixture(t);
  const now = Date.now();
  fs.writeFileSync(files.scene, JSON.stringify({ version: 1, actor: 'A', scene: 'commute', updatedAt: 'old' }));
  const key = quotaKeyOf('weekly report');
  fs.writeFileSync(files.quota, JSON.stringify({ version: 1, actor: 'A', entries: { [key]: { actor: 'A', topic: 'weekly report', count: 2, day: businessDayKey(now) } } }));
  const scene = createSceneStore({ filePath: files.scene });
  const quota = createQuotaStore({ filePath: files.quota, now: () => now });
  scene.set('B', 'rest'); quota.record('B', 'weekly report');
  assert.equal(scene.get('A').scene, 'commute'); assert.equal(scene.get('B').scene, 'rest');
  assert.equal(quota.get('A', 'weekly report').timesAsked, 2); assert.equal(quota.get('B', 'weekly report').timesAsked, 1);
});
test('two owner processes preserve independent scenes and counters concurrently', async t => {
  const files = fixture(t);
  const sceneUrl = new URL('./sceneContext.js', import.meta.url).href;
  const quotaUrl = new URL('./engagementQuota.js', import.meta.url).href;
  const code = `import {createSceneStore} from ${JSON.stringify(sceneUrl)}; import {createQuotaStore} from ${JSON.stringify(quotaUrl)};
    const [scenePath, quotaPath, actor, scene] = process.argv.slice(1);
    for(let i=0;i<12;i++){createSceneStore({filePath:scenePath}).set(actor,scene);createQuotaStore({filePath:quotaPath}).record(actor,'shared-topic');}`;
  await Promise.all(['A', 'B'].map((actor, i) => exec(process.execPath, ['--input-type=module', '-e', code, files.scene, files.quota, actor, i ? 'rest' : 'work'])));
  const scene = createSceneStore({ filePath: files.scene }); const quota = createQuotaStore({ filePath: files.quota });
  assert.equal(scene.get('A').scene, 'work'); assert.equal(scene.get('B').scene, 'rest');
  assert.equal(quota.get('A', 'shared-topic').timesAsked, 12); assert.equal(quota.get('B', 'shared-topic').timesAsked, 12);
});

test('Windows scene write retries transient lock publication before committing', { skip: process.platform !== 'win32' }, t => {
  const files = fixture(t);
  const link = fs.linkSync;
  let attempts = 0;
  t.mock.method(fs, 'linkSync', (source, destination) => {
    if (destination === files.scene + '.lock' && ++attempts === 1) {
      throw Object.assign(new Error('transient lock contention'), { code: 'EPERM' });
    }
    return link(source, destination);
  });
  const scene = createSceneStore({ filePath: files.scene });
  scene.set('A', 'work');
  assert.equal(attempts, 2);
  assert.equal(scene.get('A').scene, 'work');
});
