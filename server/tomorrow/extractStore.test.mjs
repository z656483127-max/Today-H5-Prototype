import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-store-test-'));
const file = path.join(dir, 'pending.json');
const actor = 'queue-owner';
Object.assign(process.env, {
  TOMORROW_EXTRACT_PATH: file, LEGACY_STORE_DIR: dir, STORE_DATA_DIR: dir, STORE_BACKEND: 'json',
  P5_SESSION_SECRET: 'isolated-test-secret', TOMORROW_DEMO_ACTOR: actor,
  TOMORROW_AUTHN_ENABLED: '0', TOMORROW_EXTRACT_MODEL: '0',
});
const root = fileURLToPath(new URL('../../', import.meta.url));
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier.startsWith('@/')) return { url: pathToFileURL(path.join(root, specifier.slice(2) + '.js')).href, shortCircuit:true };
  if (specifier === 'next/server') return next('next/server.js', context);
  return next(specifier, context);
} });
after(() => { hooks.deregister(); fs.rmSync(dir, {recursive:true, force:true}); });
const {addPending, listPending, removePending, clearPending} = await import('./extractStore.js');
const route = await import('../../app/api/tomorrow/extract/route.js');
const { issueSession } = await import('../p5/auth.js');

test('每个账号独立保留最新 100 条，其他账号写入不驱逐本人的待确认候选', () => {
  const rows = n => Array.from({length:n}, (_, i) => ({text:'note-' + i}));
  assert.equal(addPending(actor, rows(100)).ok, true);
  assert.equal(addPending('other', rows(101)).added, 101);
  assert.equal(listPending(actor, {limit:100}).at(-1).text, 'note-0');
  assert.equal(listPending('other', {limit:100}).at(-1).text, 'note-1');
  addPending(actor, [{text:'new'}]);
  assert.deepEqual(listPending(actor).map(p => p.text).slice(0,2), ['new','note-99']);
  assert.equal(listPending(actor, {limit:100}).at(-1).text, 'note-1');
});

test('候选文件损坏时 GET、入队、移除、清空都失败并保全字节，修复后恢复写入', async () => {
  assert.equal(addPending(actor, [{text:'备份样例'}]).ok, true);
  const backup = fs.readFileSync(file);
  const headers = { 'x-p5-session':issueSession(actor), 'content-type':'application/json' };
  const sameId = {id:'candidate-1',actor};
  const conflicting = JSON.stringify({version:1, pending:[{...sameId,text:'第一条'},{...sameId,text:'第二条'}]});
  for (const raw of ['{', '{"version":3,"pending":[]}', '{"version":1,"pending":[null]}', conflicting]) {
    fs.writeFileSync(file, raw);
    assert.throws(() => listPending(actor));
    for (const [method, body] of [['GET'],['POST',{text:'记住本轮测试'}],['PATCH',{id:'candidate-1'}]]) {
      const request = new Request('http://local/api/tomorrow/extract', {method,headers,body:body && JSON.stringify(body)});
      const result = await route[method](request);
      assert.equal(result.status, 503);
      assert.deepEqual(await result.json().then(({ok,code})=>({ok,code})), {ok:false, code:'extract.storage_error'});
    }
    assert.equal(clearPending(actor).ok, false);
    assert.equal(fs.readFileSync(file,'utf8'), raw);
  }
  fs.writeFileSync(file, backup);
  assert.equal(addPending(actor, [{text:'恢复后新增'}]).ok, true);
  const record = listPending(actor)[0];
  assert.equal(record.text, '恢复后新增');
  assert.equal(removePending(actor, record.id).removed, true);
});

test('先抽到普通事实再抽到同文禁提：确认前保留最新限制，普通重放不冲掉禁提', () => {
  const owner = 'preference-writer';
  const fact = {text:'样例主题', type:'fact'};
  addPending(owner, [fact]);
  const original = listPending(owner)[0];
  addPending(owner, [{...fact, type:'taboo'}], {originText:'别再提样例主题'});
  addPending(owner, [fact]);
  const items = listPending(owner);
  assert.equal(items.length, 1);
  assert.equal(items[0].type, 'taboo');
  assert.equal(items[0].id, original.id);
  assert.equal(items[0].originText, '别再提样例主题');
});
