// ds-batch4-profile-share.test.mjs —— T4.3 个人档案双向分享（M-20）DSH 冻结反例
// 基线：d5076af（全量 1493 绿 + 12 组绿反例 + 批次3 五组红反例）。本文件只写断言，不改产品代码。
// 当前状态：应「红」= 功能缺失。server/tomorrow/personProfile.js 现在只有单向画像
//           （createProfileStore 只允许 actor 读自己的 observations / selfStatements），
//           没有 shareProfile / listSharedWith / listSharedBy / revokeShare 四个新导出。
// Codex 按本文件头契约接线后，同一命令应「绿」：
//   node --test server/tomorrow/ds-batch4-profile-share.test.mjs
//
// 预期红/绿分布（接线前）：15 条用例 = 13 红（0 / a1 / a2 / b1 / c1 / c2 / d1 / d2 / e1 / e2 / f1 / f2 / g1）
//                         + 2 绿（h1 / h2 回归护栏 —— 现在就该绿，接线后仍须绿）。
// 红的原因必须是断言失败（功能缺失），不得是夹具/语法错误；接线目标：15/15 绿。
//
// ============================== 冻结契约（Codex 按此接线） ==============================
// 【目标行为】个人档案可分享给他人（双向可见）、可撤销；当前只有单向 profile
//   （profileStatePath 指向的 JSON 域里 actor 只能读自己的画像）。本批次不实现路由/前端消费，
//   只把「分享关系」的模块层契约固定下来；路由接线由消费侧任务卡另行冻结，不在本文件断言。
//
// 1) 文件与导出（只扩展 server/tomorrow/personProfile.js，不改既有导出的语义）：
//    新增 4 个命名导出（名字必须精确）：
//      shareProfile({ owner, target, fields })
//      listSharedWith({ owner })
//      listSharedBy({ target })
//      revokeShare({ owner, shareId })
//    既有导出 buildPersonProfile / createProfileStore / DEFAULT_MIN_OBS / profileStatePath
//    必须保留且语义不变（四层推断、actor 分区、状态文件路径解析）。
//    新函数同步/异步均可（测试统一 await）；正常路径与非法输入都不得抛异常，非法输入显式 ok:false。
//
// 2) 角色语义（双向可见；本文件对两个 list 的视角做冻结，Codex 按此实现）：
//    owner = 档案主人（分享者）；target = 接收者。一份 share 只表示 owner 把 fields 授权给 target。
//    · listSharedWith({owner})：owner 视角的「出向清单」—— items 每项 share.owner === owner（我分享给了谁）。
//    · listSharedBy({target})：target 视角的「入向清单」—— items 每项 share.target === target（谁分享给我）。
//    · 一次 shareProfile 之后，同一记录必须同时出现在 owner 的出向清单与 target 的入向清单
//      （同一 id / owner / target / fields / createdAt，双向可见）。
//    · 第三方（既非 owner 也非 target）的这两类清单都不得出现该记录（隔离）。
//    注意：这里不新增「读字段值」的接口；验收面就是分享记录本身的双向可见与隔离。
//
// 3) 返回值形状：
//    · shareProfile 成功：{ ok:true, share:{ id, owner, target, fields, createdAt } }
//        id        : 非空字符串，全局唯一（不同 share 不得复用同一 id）
//        owner     : 入参回显（非空字符串）
//        target    : 入参回显（非空字符串）
//        fields    : 入参数组的快照（同序深相等）；返回之后调用方改入参数组，已存记录不得跟着变
//        createdAt : 创建时间；ISO-8601 字符串（首选）或 epoch ms 数值，可解析且落在调用前后 1 分钟内
//    · shareProfile 非法输入（owner/target 缺失/空串/非字符串；fields 缺失/非数组/空数组/含空串；
//      无参调用）：{ ok:false, ... }，不得抛异常，且不得产生任何 share 记录（清单前后不变）
//    · listSharedWith / listSharedBy 成功：{ ok:true, items:[share...] }（未指定数组顺序；
//      宽容适配：测试也接受直接返回数组）
//    · listSharedWith / listSharedBy 非法输入（owner/target 缺失/空串/非字符串）：{ ok:false, ... }，不抛异常
//    · revokeShare 首次成功：{ ok:true, revoked:true }
//    · revokeShare 幂等/显式二选一：同一 owner 重复撤销同一 shareId —— 允许
//        (a) 幂等真值：再次 { ok:true, revoked:true }；或 (b) 显式失败：{ ok:false, revoked:false, ... }。
//      两者都必须不抛异常；重复撤销之后该记录不得再出现在任何清单里（不复活）。
//    · revokeShare 不存在 shareId：不得抛异常；{ ok:false, ... } 或 { ok:true, revoked:false } 均可。
//    · revokeShare 越权：非 owner（target / 第三方）用同一 shareId 撤销必须「未撤销」
//      （不得 ok:true 且 revoked:true），且记录保持不变（owner/target 清单仍在）。
//
// 4) 持久化：分享记录进入 profile 状态 JSON 域（profileStatePath() 指向的文件内；
//    与既有 observations / selfStatements 共存，写入不得破坏既有画像数据）。
//    进程内重新 import 同一模块（带 query，模拟重启后无内存态）仍能列出已分享/已撤销结果。
//    不得只存进程内 Map：新模块实例必须能从磁盘重建清单。
//
// 5) 隔离与误伤：多 target 时各 target 只见自己那份、fields 不串；撤销只影响指定 shareId，
//    不误伤同一 owner 的其它 share；反向分享（target 也分享给 owner）是两条独立记录，互不覆盖。
//
// 6) 零污染：测试使用临时 STORE_DATA_DIR / TOMORROW_PROFILE_PATH，不写仓库 data/、不联网、不启服务。
// 7) 挂载（接线后）：把本文件加入 package.json 的 test:p5 文件清单（本文件不改 package.json）。
//
// 宽容适配说明：契约没指定的「表示形态」测试放宽（list 返回数组或 {ok:true,items}；createdAt 字符串或数值）；
// 但「语义」不放宽（双向可见、第三方隔离、撤销后不可读、越权失败、持久化、不破坏既有画像）。
// =========================================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// ---------------- 夹具：临时数据目录（不碰仓库 data/；必须在动态 import 产品模块之前设置） ----------------
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
if (process.cwd() !== ROOT) process.chdir(ROOT);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-batch4-profile-share-'));
const STORE_DIR = path.join(TMP, 'store');
const LEGACY_DIR = path.join(TMP, 'legacy');
const STATE_PATH = path.join(TMP, 'tomorrow-state.json');
const PROFILE_PATH = path.join(TMP, 'person-profile.json');

process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = STORE_DIR;
process.env.LEGACY_STORE_DIR = LEGACY_DIR;
process.env.TOMORROW_STATE_PATH = STATE_PATH;
process.env.TOMORROW_PROFILE_PATH = PROFILE_PATH;
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(STORE_DIR, { recursive: true });
fs.mkdirSync(LEGACY_DIR, { recursive: true });

test.after(() => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

const PROFILE_URL = pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'personProfile.js')).href;
const profile = await import(PROFILE_URL);

// 进程内重新 import：模拟「重启后新模块实例，只能靠磁盘状态重建清单」。
let freshSeq = 0;
async function freshProfileModule() {
  freshSeq += 1;
  return import(PROFILE_URL + '?ds-b4-profile-share-fresh=' + freshSeq + '-' + Date.now());
}

// ---------------- 通用断言助手 ----------------

// 取模块命名导出；缺失时给 Codex 可执行的「待接线」人话，而不是让整个文件挂成模块加载错误。
function api(moduleNamespace, name, sourceLabel = 'server/tomorrow/personProfile.js') {
  const value = moduleNamespace[name];
  assert.equal(
    typeof value,
    'function',
    '❌ 待接线（功能缺失）：' + sourceLabel + ' 必须新增命名导出 ' + name + '(…)（T4.3 双向档案分享）。\n' +
      '  当前导出=' + JSON.stringify(Object.keys(moduleNamespace).sort()),
  );
  return value;
}

// 调用待接线 API：抛异常翻译成「契约不符」断言失败（正常/非法输入都必须返回结果对象）。
async function call(moduleNamespace, name, args, label) {
  const fn = api(moduleNamespace, name);
  let value;
  try {
    value = await fn(...args);
  } catch (e) {
    assert.fail(
      '❌ ' + label + ' 不得抛异常（正常与非法输入都必须返回结果对象）；实际抛出：' +
        String((e && e.stack) || e),
    );
  }
  return value;
}

// 分享记录形状断言（成功路径）。
function expectShare(result, { owner, target, fields }, label, before = NaN, after = NaN) {
  assert.ok(result && typeof result === 'object', '❌ ' + label + ' 必须返回对象；实际=' + JSON.stringify(result));
  assert.equal(result.ok, true, '❌ ' + label + ' 成功必须 ok:true；实际=' + JSON.stringify(result));
  const share = result.share;
  assert.ok(
    share && typeof share === 'object' && !Array.isArray(share),
    '❌ ' + label + ' 成功必须返回 share 对象；实际=' + JSON.stringify(result),
  );
  assert.ok(
    typeof share.id === 'string' && share.id.trim().length > 0,
    '❌ ' + label + ' share.id 必须是非空字符串；实际=' + JSON.stringify(share.id),
  );
  assert.equal(share.owner, owner, '❌ ' + label + ' share.owner 必须回显 owner；实际=' + JSON.stringify(share.owner));
  assert.equal(share.target, target, '❌ ' + label + ' share.target 必须回显 target；实际=' + JSON.stringify(share.target));
  assert.deepEqual(
    share.fields,
    fields,
    '❌ ' + label + ' share.fields 必须是请求字段的快照（同序深相等）；实际=' + JSON.stringify(share.fields),
  );
  const ts =
    typeof share.createdAt === 'string'
      ? Date.parse(share.createdAt)
      : typeof share.createdAt === 'number'
        ? share.createdAt
        : NaN;
  assert.ok(
    Number.isFinite(ts),
    '❌ ' + label + ' share.createdAt 必须可解析（ISO-8601 字符串或 epoch ms）；实际=' + JSON.stringify(share.createdAt),
  );
  if (Number.isFinite(before) && Number.isFinite(after)) {
    assert.ok(
      ts >= before - 60000 && ts <= after + 60000,
      '❌ ' + label + ' share.createdAt 必须落在分享调用前后 1 分钟内；实际=' + JSON.stringify(share.createdAt),
    );
  }
  return share;
}

// 分享一次（含成功形状断言），返回 share。
async function doShare(owner, target, fields) {
  const label =
    'shareProfile({owner:' + JSON.stringify(owner) + ', target:' + JSON.stringify(target) + ', fields:' + JSON.stringify(fields) + '})';
  const before = Date.now();
  const result = await call(profile, 'shareProfile', [{ owner, target, fields }], label);
  const after = Date.now();
  return expectShare(result, { owner, target, fields }, label, before, after);
}

// listSharedWith / listSharedBy 的宽容适配：接受 {ok:true, items:[...]} 或直接数组。
function itemsOf(result, label) {
  if (Array.isArray(result)) return result;
  assert.ok(
    result && typeof result === 'object',
    '❌ ' + label + ' 必须返回 {ok:true, items:[]} 或数组；实际=' + JSON.stringify(result),
  );
  assert.equal(result.ok, true, '❌ ' + label + ' 成功必须 ok:true；实际=' + JSON.stringify(result));
  assert.ok(Array.isArray(result.items), '❌ ' + label + ' 必须返回 items 数组；实际=' + JSON.stringify(result));
  return result.items;
}

async function sharesWith(owner) {
  const label = 'listSharedWith({owner:' + JSON.stringify(owner) + '})';
  const result = await call(profile, 'listSharedWith', [{ owner }], label);
  return itemsOf(result, label);
}

async function sharesBy(target) {
  const label = 'listSharedBy({target:' + JSON.stringify(target) + '})';
  const result = await call(profile, 'listSharedBy', [{ target }], label);
  return itemsOf(result, label);
}

function findById(items, id) {
  assert.ok(Array.isArray(items), '❌ 清单必须是数组；实际=' + JSON.stringify(items));
  return items.find((x) => x && x.id === id) || null;
}

// 可见断言：清单里必须能找到该 share，且核心字段一致。
function expectVisible(items, share, label, where) {
  const found = findById(items, share.id);
  assert.ok(
    found,
    '❌ ' + where + '：' + label + ' 未包含刚分享的 share id=' + JSON.stringify(share.id) +
      '（当前 ids=' + JSON.stringify(items.map((x) => x && x.id)) + '）',
  );
  assert.deepEqual(found.fields, share.fields, '❌ ' + where + '：' + label + ' 中的 share.fields 与创建时不一致');
  assert.equal(found.owner, share.owner, '❌ ' + where + '：' + label + ' 中的 share.owner 与创建时不一致');
  assert.equal(found.target, share.target, '❌ ' + where + '：' + label + ' 中的 share.target 与创建时不一致');
  return found;
}

// 隔离断言：清单里不得出现该 share id。
function expectHidden(items, id, label, where) {
  const found = findById(items, id);
  assert.equal(
    found,
    null,
    '❌ ' + where + '：' + label + ' 不应出现 share id=' + JSON.stringify(id) +
      '（当前 ids=' + JSON.stringify(items.map((x) => x && x.id)) + '）',
  );
}

// 「未撤销」判定：revokeShare 的返回值不得同时 ok:true 且 revoked:true。
function notRevoked(result) {
  return !(result && result.ok === true && result.revoked === true);
}

// ================================ 反例清单（15 条） ================================

// 0) 契约存在性
test('0 契约存在性（现在应红）：personProfile.js 新增四个命名导出 shareProfile / listSharedWith / listSharedBy / revokeShare', () => {
  for (const name of ['shareProfile', 'listSharedWith', 'listSharedBy', 'revokeShare']) api(profile, name);
});

// a) 分享成功形状
test('a1 shareProfile 成功形状：{ok:true, share:{id,owner,target,fields,createdAt}}，角色回显、id 唯一、时间可解析', async () => {
  const owner = 'owner-a1';
  const target = 'target-a1';
  const fields = ['userName', 'identity'];
  const first = await doShare(owner, target, fields);

  const second = await doShare(owner, 'target-a1b', ['state']);
  assert.notEqual(second.id, first.id, '❌ 不同 share 不得复用同一 id：' + JSON.stringify([first.id, second.id]));

  const other = await doShare('owner-a1-other', 'target-a1c', ['layers']);
  assert.notEqual(other.id, first.id, '❌ 不同 owner 的 share 也不得复用同一 id：' + JSON.stringify([first.id, other.id]));
  assert.notEqual(other.id, second.id, '❌ 不同 owner 的 share 也不得复用同一 id：' + JSON.stringify([second.id, other.id]));
});

// a2) fields 快照（防别名：分享后改调用方数组不得改已存记录）
test('a2 fields 快照：分享后调用方修改入参数组，已存 share.fields 不变（不得存引用）', async () => {
  const owner = 'owner-a2';
  const target = 'target-a2';
  const fields = ['userName', 'trait'];
  const share = await doShare(owner, target, fields);

  fields.push('cause');
  fields[0] = 'mutated';

  const out = await sharesWith(owner);
  expectVisible(out, share, 'owner 出向清单', 'a2 改入参后');
  const found = findById(out, share.id);
  assert.deepEqual(
    found.fields,
    ['userName', 'trait'],
    '❌ share.fields 必须是分享当时的快照，不得存调用方数组引用（后续改入参不得影响已存记录）',
  );
});

// b) 双向可见（owner 出向 + target 入向）
test('b1 双向可见：同一 share 同时出现在 owner 出向清单与 target 入向清单（id/owner/target/fields 一致）', async () => {
  const owner = 'owner-b1';
  const target = 'target-b1';
  const fields = ['userName', 'structure'];
  const share = await doShare(owner, target, fields);

  const out = await sharesWith(owner);
  const incoming = await sharesBy(target);
  expectVisible(out, share, 'listSharedWith({owner}) 出向清单', 'b1');
  expectVisible(incoming, share, 'listSharedBy({target}) 入向清单', 'b1');

  const fromOut = findById(out, share.id);
  const fromIn = findById(incoming, share.id);
  assert.equal(fromIn.id, fromOut.id, '❌ 双向两清单的 share.id 必须一致');
  assert.deepEqual(fromIn.fields, fromOut.fields, '❌ 双向两清单的 share.fields 必须一致');
  assert.equal(fromIn.owner, fromOut.owner, '❌ 双向两清单的 share.owner 必须一致');
  assert.equal(fromIn.target, fromOut.target, '❌ 双向两清单的 share.target 必须一致');
});

// c) 隔离
test('c1 第三方隔离：既非 owner 也非 target 的第三方，两类清单都不出现该 share（其自有分享不受影响）', async () => {
  const owner = 'owner-c1';
  const target = 'target-c1';
  const third = 'third-c1';
  const share = await doShare(owner, target, ['userName']);

  // 第三方自己也有一份与别人的分享：证明清单非空、是「精确过滤」而不是整体返回空。
  const thirdShare = await doShare(third, 'other-c1', ['state']);

  const thirdOut = await sharesWith(third);
  expectVisible(thirdOut, thirdShare, '第三方出向清单', 'c1');
  expectHidden(thirdOut, share.id, '第三方出向清单', 'c1');

  const thirdIn = await sharesBy(third);
  expectHidden(thirdIn, share.id, '第三方入向清单', 'c1');

  // owner/target 仍双向可见（隔离不得误伤当事人）。
  expectVisible(await sharesWith(owner), share, 'owner 出向清单', 'c1');
  expectVisible(await sharesBy(target), share, 'target 入向清单', 'c1');
});

test('c2 多 target 字段隔离：owner 分别分享给 t1/t2，各 target 只见自己那份，fields 不串、不串记录', async () => {
  const owner = 'owner-c2';
  const t1 = 'target-c2-1';
  const t2 = 'target-c2-2';
  const s1 = await doShare(owner, t1, ['userName']);
  const s2 = await doShare(owner, t2, ['identity', 'state']);

  const in1 = await sharesBy(t1);
  assert.equal(in1.length, 1, '❌ target t1 的入向清单应恰好 1 份（不得看到分享给别人的记录）；实际=' + JSON.stringify(in1));
  expectVisible(in1, s1, 't1 入向清单', 'c2');
  assert.deepEqual(findById(in1, s1.id).fields, ['userName'], '❌ t1 只能看到分享给它的字段快照');

  const in2 = await sharesBy(t2);
  assert.equal(in2.length, 1, '❌ target t2 的入向清单应恰好 1 份；实际=' + JSON.stringify(in2));
  expectVisible(in2, s2, 't2 入向清单', 'c2');
  assert.deepEqual(findById(in2, s2.id).fields, ['identity', 'state'], '❌ t2 只能看到分享给它的字段快照');

  const out = await sharesWith(owner);
  expectVisible(out, s1, 'owner 出向清单', 'c2');
  expectVisible(out, s2, 'owner 出向清单', 'c2');
  expectHidden(in1, s2.id, 't1 入向清单', 'c2');
  expectHidden(in2, s1.id, 't2 入向清单', 'c2');
});

// d) 撤销
test('d1 撤销后接收者读不到：target 入向与 owner 出向都不再含该 share，同 owner 其它 share 不被误伤', async () => {
  const owner = 'owner-d1';
  const t1 = 'target-d1-a';
  const t2 = 'target-d1-b';
  const s1 = await doShare(owner, t1, ['userName']);
  const s2 = await doShare(owner, t2, ['identity']);

  const revoked = await call(profile, 'revokeShare', [{ owner, shareId: s1.id }], 'revokeShare({owner, shareId}) 首次');
  assert.ok(revoked && typeof revoked === 'object', '❌ revokeShare 首次必须返回对象；实际=' + JSON.stringify(revoked));
  assert.equal(revoked.ok, true, '❌ revokeShare 首次成功必须 ok:true；实际=' + JSON.stringify(revoked));
  assert.equal(revoked.revoked, true, '❌ revokeShare 首次成功必须 revoked:true；实际=' + JSON.stringify(revoked));

  expectHidden(await sharesBy(t1), s1.id, 't1 入向清单', 'd1 撤销后');
  expectHidden(await sharesWith(owner), s1.id, 'owner 出向清单', 'd1 撤销后');
  // 同 owner 的另一份分享必须保留（撤销只影响指定 shareId）。
  expectVisible(await sharesBy(t2), s2, 't2 入向清单', 'd1 撤销另一份后');
  expectVisible(await sharesWith(owner), s2, 'owner 出向清单', 'd1 撤销另一份后');
  expectHidden(await sharesBy(t2), s1.id, 't2 入向清单', 'd1 撤销后');
});

test('d2 revokeShare 幂等/显式二选一：重复撤销不抛、不复活；不存在 shareId 显式失败不抛', async () => {
  const owner = 'owner-d2';
  const target = 'target-d2';
  const share = await doShare(owner, target, ['userName']);

  const first = await call(profile, 'revokeShare', [{ owner, shareId: share.id }], 'revokeShare 首次');
  assert.equal(first && first.ok, true, '❌ revokeShare 首次必须 ok:true；实际=' + JSON.stringify(first));
  assert.equal(first && first.revoked, true, '❌ revokeShare 首次必须 revoked:true；实际=' + JSON.stringify(first));

  const again = await call(profile, 'revokeShare', [{ owner, shareId: share.id }], 'revokeShare 重复撤销');
  const idempotentTrue = !!(again && again.ok === true && again.revoked === true);
  const explicitFailure = !!(again && again.ok === false);
  assert.ok(
    idempotentTrue || explicitFailure,
    '❌ 重复撤销必须「显式失败 {ok:false}」或「幂等真值 {ok:true,revoked:true}」二选一；实际=' + JSON.stringify(again),
  );
  expectHidden(await sharesBy(target), share.id, 'target 入向清单', 'd2 重复撤销后');
  expectHidden(await sharesWith(owner), share.id, 'owner 出向清单', 'd2 重复撤销后');

  const missing = await call(
    profile,
    'revokeShare',
    [{ owner, shareId: 'share-id-does-not-exist-' + Date.now() }],
    'revokeShare 不存在的 shareId',
  );
  assert.ok(notRevoked(missing), '❌ 撤销不存在的 shareId 不得声称撤销成功；实际=' + JSON.stringify(missing));
});

// e) 越权 / 反向分享
test('e1 越权撤销被拒：target / 第三方用同一 shareId 撤销必须无效，记录保持不变', async () => {
  const owner = 'owner-e1';
  const target = 'target-e1';
  const third = 'third-e1';
  const share = await doShare(owner, target, ['userName']);

  for (const who of [target, third]) {
    const attempt = await call(
      profile,
      'revokeShare',
      [{ owner: who, shareId: share.id }],
      'revokeShare 越权（owner=' + JSON.stringify(who) + '）',
    );
    assert.ok(
      notRevoked(attempt),
      '❌ 越权撤销必须无效：非 owner ' + JSON.stringify(who) + ' 不得把你分享的 share 撤销成功；实际=' + JSON.stringify(attempt),
    );
    // 记录必须保持双向可见。
    expectVisible(await sharesBy(target), share, 'target 入向清单', 'e1 越权撤销后');
    expectVisible(await sharesWith(owner), share, 'owner 出向清单', 'e1 越权撤销后');
  }
});

test('e2 反向分享独立：target 反向分享给 owner 是两条独立记录，互不覆盖；撤销一份不影响另一份', async () => {
  const a = 'owner-e2';
  const b = 'target-e2';
  const ab = await doShare(a, b, ['userName']);
  const ba = await doShare(b, a, ['identity']);

  expectVisible(await sharesWith(a), ab, 'a 出向清单', 'e2');
  expectHidden(await sharesWith(a), ba.id, 'a 出向清单', 'e2');
  expectVisible(await sharesBy(a), ba, 'a 入向清单', 'e2');
  expectHidden(await sharesBy(a), ab.id, 'a 入向清单', 'e2');

  expectVisible(await sharesWith(b), ba, 'b 出向清单', 'e2');
  expectHidden(await sharesWith(b), ab.id, 'b 出向清单', 'e2');
  expectVisible(await sharesBy(b), ab, 'b 入向清单', 'e2');
  expectHidden(await sharesBy(b), ba.id, 'b 入向清单', 'e2');

  const revoked = await call(profile, 'revokeShare', [{ owner: a, shareId: ab.id }], 'revokeShare 反向场景');
  assert.equal(revoked && revoked.ok, true, '❌ 撤销反向场景中的 ab 必须成功；实际=' + JSON.stringify(revoked));
  expectHidden(await sharesBy(b), ab.id, 'b 入向清单', 'e2 撤销 ab 后');
  expectVisible(await sharesBy(a), ba, 'a 入向清单', 'e2 撤销 ab 后');
  expectVisible(await sharesWith(b), ba, 'b 出向清单', 'e2 撤销 ab 后');
});

// f) 非法输入 / 持久化
test('f1 非法输入显式失败：shareProfile / listSharedWith / listSharedBy 对缺失/空串/错类型入参 ok:false 且不抛、不产生记录', async () => {
  const target = 'target-f1';
  const invalidShares = [
    [[], 'shareProfile() 无参'],
    [[{}], 'shareProfile({})'],
    [[{ owner: '', target, fields: ['userName'] }], 'owner 空串'],
    [[{ owner: 'owner-f1', target: '', fields: ['userName'] }], 'target 空串'],
    [[{ owner: 42, target, fields: ['userName'] }], 'owner 非字符串'],
    [[{ owner: 'owner-f1', target }], 'fields 缺失'],
    [[{ owner: 'owner-f1', target, fields: 'userName' }], 'fields 非数组'],
    [[{ owner: 'owner-f1', target, fields: [] }], 'fields 空数组'],
    [[{ owner: 'owner-f1', target, fields: ['userName', ''] }], 'fields 含空串'],
  ];
  for (const [args, label] of invalidShares) {
    const result = await call(profile, 'shareProfile', args, label);
    assert.ok(result && typeof result === 'object', '❌ ' + label + ' 必须返回结果对象；实际=' + JSON.stringify(result));
    assert.equal(result.ok, false, '❌ ' + label + ' 非法输入必须显式 ok:false（不得静默成功）；实际=' + JSON.stringify(result));
  }

  const invalidLists = [
    ['listSharedWith', [], 'listSharedWith() 无参'],
    ['listSharedWith', [{}], 'listSharedWith({})'],
    ['listSharedWith', [{ owner: '' }], 'listSharedWith owner 空串'],
    ['listSharedWith', [{ owner: 42 }], 'listSharedWith owner 非字符串'],
    ['listSharedBy', [], 'listSharedBy() 无参'],
    ['listSharedBy', [{}], 'listSharedBy({})'],
    ['listSharedBy', [{ target: '' }], 'listSharedBy target 空串'],
  ];
  for (const [name, args, label] of invalidLists) {
    const result = await call(profile, name, args, label);
    assert.ok(result && typeof result === 'object', '❌ ' + label + ' 必须返回结果对象；实际=' + JSON.stringify(result));
    assert.equal(result.ok, false, '❌ ' + label + ' 非法输入必须显式 ok:false；实际=' + JSON.stringify(result));
  }

  // 非法调用不得留下记录。
  assert.deepEqual(await sharesBy(target), [], '❌ shareProfile 非法输入不得产生 share 记录（target 入向清单应为空）');
  assert.deepEqual(await sharesWith('owner-f1'), [], '❌ shareProfile 非法输入不得产生 share 记录（owner 出向清单应为空）');
});

test('f2 持久化：新模块实例（模拟重启）仍能列出已分享记录；撤销后新实例也读不到', async () => {
  const owner = 'owner-f2';
  const target = 'target-f2';
  const share = await doShare(owner, target, ['userName', 'layers']);

  assert.ok(
    fs.existsSync(PROFILE_PATH),
    '❌ 分享记录必须持久化进 profile 状态 JSON 域：profileStatePath() 指向的文件不存在（' + PROFILE_PATH + '）',
  );
  let parsed = null;
  try {
    parsed = JSON.parse(fs.readFileSync(PROFILE_PATH, 'utf8'));
  } catch (e) {
    assert.fail('❌ profile 状态文件必须是合法 JSON（分享记录不得写坏状态文件）：' + String((e && e.message) || e));
  }
  assert.ok(parsed && typeof parsed === 'object', '❌ profile 状态文件解析结果必须是对象');

  const fresh1 = await freshProfileModule();
  const freshIn = itemsOf(
    await call(fresh1, 'listSharedBy', [{ target }], 'fresh listSharedBy(' + target + ')'),
    'fresh listSharedBy(' + target + ')',
  );
  expectVisible(freshIn, share, '新模块实例入向清单', 'f2 重启后');

  const revoked = await call(profile, 'revokeShare', [{ owner, shareId: share.id }], 'revokeShare（f2）');
  assert.equal(revoked && revoked.ok, true, '❌ f2 撤销必须成功；实际=' + JSON.stringify(revoked));

  const fresh2 = await freshProfileModule();
  const freshIn2 = itemsOf(
    await call(fresh2, 'listSharedBy', [{ target }], 'fresh2 listSharedBy(' + target + ')'),
    'fresh2 listSharedBy(' + target + ')',
  );
  expectHidden(freshIn2, share.id, '新模块实例入向清单', 'f2 重启后（已撤销）');
});

// g) 同域写入不破坏既有画像
test('g1 同域写入不破坏既有画像：share / revoke 前后 owner 的 observations 与 selfStatements 原样可读', async () => {
  const owner = 'owner-g1';
  const target = 'target-g1';
  const store = profile.createProfileStore();
  store.appendObservation(owner, { signals: { tone: 'mild', length: 'long', abstraction: 'concrete', rhythm: null } });
  const written = store.setSelfStatements(owner, { fourSelf: '真我', cause: { power: '权力' } });
  assert.equal(written && written.ok, true, '❌ g1 前置：既有画面自述写入必须成功；实际=' + JSON.stringify(written));

  const share = await doShare(owner, target, ['structure', 'cause']);

  const check = (where) => {
    const got = profile.createProfileStore().get(owner);
    assert.equal(got.observations.length, 1, '❌ ' + where + '：分享写入不得丢失既有 observations；实际=' + JSON.stringify(got.observations));
    assert.equal(got.observations[0].signals.tone, 'mild', '❌ ' + where + '：既有 observations 内容被改写');
    assert.equal(got.selfStatements.fourSelf, '真我', '❌ ' + where + '：分享写入不得丢失既有 selfStatements.fourSelf');
    assert.equal(got.selfStatements.cause.power, '权力', '❌ ' + where + '：分享写入不得丢失既有 selfStatements.cause');
  };
  check('shareProfile 之后');

  const revoked = await call(profile, 'revokeShare', [{ owner, shareId: share.id }], 'revokeShare（g1）');
  assert.equal(revoked && revoked.ok, true, '❌ g1 撤销必须成功；实际=' + JSON.stringify(revoked));
  check('revokeShare 之后');
});

// ============================ 回归护栏（现在应绿，接线后仍须绿） ============================

test('h1 回归护栏（现在应绿）：既有四层画像纯函数与 createProfileStore 契约不因分享接线而改变', () => {
  for (const name of ['buildPersonProfile', 'createProfileStore']) {
    assert.equal(typeof profile[name], 'function', '❌ 既有导出 ' + name + ' 必须保留为函数');
  }
  assert.equal(typeof profile.profileStatePath, 'function', '❌ 既有导出 profileStatePath 必须保留为函数');
  assert.equal(profile.DEFAULT_MIN_OBS, 5, '❌ DEFAULT_MIN_OBS 基线值必须仍为 5');

  const p = profile.buildPersonProfile({});
  assert.equal(p.rule, '规则版推断·样本不足为 null 不猜测', '❌ buildPersonProfile rule 文案不得变化');
  assert.equal(p.minObs, 5, '❌ buildPersonProfile 空态 minObs 必须为 5');
  assert.deepEqual(p.state, { emotion: null, context: null, energy: null, focus: null }, '❌ 状态层空态必须全 null');
  assert.deepEqual(
    p.trait,
    { cognitiveNeed: null, openness: null, conscientiousness: null, rhythm: null },
    '❌ 表现层空态必须全 null（样本不足不猜）',
  );
  assert.equal(p.structure.fourSelf, null, '❌ 结构层空态必须 null');
  assert.deepEqual(p.cause, { power: null, encouragement: null, pressure: null }, '❌ 成因层空态必须全 null');

  // 既有 store：actor 分区 + 上限裁剪 + 自述写入（独立文件，不干扰分享状态）。
  const subFile = path.join(TMP, 'regression-profile.json');
  const store = profile.createProfileStore({ filePath: subFile, now: () => 1700000000000, maxObservations: 3 });
  assert.deepEqual(store.get('u1').observations, [], '❌ 新 store 空态 observations 必须为空');
  for (let i = 0; i < 4; i += 1) store.appendObservation('u1', { signals: { tone: 'mild' } });
  assert.equal(store.get('u1').observations.length, 3, '❌ 既有观察累计上限裁剪不得变化');
  assert.equal(store.get('u2').observations.length, 0, '❌ 既有 actor 隔离不得变化（异 actor 读不到）');
  const selfWritten = store.setSelfStatements('u1', { fourSelf: '真我' });
  assert.equal(selfWritten && selfWritten.ok, true, '❌ 既有自述写入不得变化');
  assert.equal(store.get('u1').selfStatements.fourSelf, '真我', '❌ 既有自述回读不得变化');
});

test('h2 回归护栏（现在应绿）：profileStatePath 尊重 TOMORROW_PROFILE_PATH / STORE_DATA_DIR，无文件时读取为空态不抛', () => {
  assert.equal(
    profile.profileStatePath(),
    PROFILE_PATH,
    '❌ profileStatePath() 必须优先使用 TOMORROW_PROFILE_PATH（临时隔离目录）',
  );

  const saved = process.env.TOMORROW_PROFILE_PATH;
  try {
    delete process.env.TOMORROW_PROFILE_PATH;
    assert.equal(
      profile.profileStatePath(),
      path.join(STORE_DIR, 'person-profile.json'),
      '❌ 未设 TOMORROW_PROFILE_PATH 时必须回落到 STORE_DATA_DIR/person-profile.json',
    );
  } finally {
    if (saved === undefined) delete process.env.TOMORROW_PROFILE_PATH;
    else process.env.TOMORROW_PROFILE_PATH = saved;
  }

  const emptyStore = profile.createProfileStore({ filePath: path.join(TMP, 'does-not-exist-yet.json') });
  const empty = emptyStore.get('anyone');
  assert.deepEqual(empty.observations, [], '❌ 状态文件不存在时 observations 必须为空数组（不抛错）');
  assert.deepEqual(empty.selfStatements, {}, '❌ 状态文件不存在时 selfStatements 必须为空对象（不抛错）');
});

// 运行（仓库根）：node --test server/tomorrow/ds-batch4-profile-share.test.mjs
