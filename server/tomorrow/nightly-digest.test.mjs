// 凌晨反思对用户可见（cc 2026-12-07）：夜间整理后，第二天记忆页能用人话看到"昨晚动了什么"。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nightly-digest-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_NIGHTLY_RUNS_PATH = path.join(dir, 'nightly-runs.json');

const { createMemoryStore } = await import('./memory.js');
const { runNightlyReflection, nightlyDigest } = await import('./nightlyRunner.js');

const NOW = new Date(2026, 11, 1, 23).getTime();

test('合并 + 过期：摘要说人话、列出合并后的正文与移走的过期条，不露令牌/哈希', () => {
  const actor = 'digest-owner';
  const store = createMemoryStore({ now: () => NOW - 3 * 86400000 });
  for (const t of ['喜欢跑步', '喜欢游泳', '喜欢骑车', '喜欢爬山', '喜欢瑜伽']) store.save(actor, { text: t, scope: 'theme', theme: '运动' });
  assert.ok(store.save(actor, { text: '这周住西湖边', scope: 'global' }).ok);
  // 存储层不收已过期的写入；直接把落盘那条的期限改到"昨晚之前"（模拟一条到期的有时效记忆）
  const raw = JSON.parse(fs.readFileSync(process.env.TOMORROW_MEMORY_PATH, 'utf8'));
  raw.facts.find((f) => f.actor === actor && f.text === '这周住西湖边').expiresAt = NOW - 3600000; // 存储口径：毫秒数
  fs.writeFileSync(process.env.TOMORROW_MEMORY_PATH, JSON.stringify(raw));
  assert.equal(nightlyDigest({ actor, now: NOW }).digest, null, '还没整理过 → 不显示');
  const r = runNightlyReflection({ actor, now: NOW, window: 'night' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const d = nightlyDigest({ actor, now: NOW + 8 * 3600000 }).digest;
  assert.ok(d, '早上能看到');
  assert.match(d.line, /^昨晚我整理了一遍记忆：/);
  assert.equal(d.merged.length, r.run.build.compressed ? 1 : 0);
  if (r.run.build.compressed) assert.match(d.merged[0], /；/, '合并后的正文');
  assert.equal(r.run.build.expired, 1, '前提：确有一条过期被移走');
  assert.deepEqual(d.expired, ['这周住西湖边']);
  assert.equal(r.run.build.compressed, 2, '前提：五条同主题并了两条');
  assert.match(d.line, /合并了 1 处/);
  assert.match(d.line, /移走了 1 条已过期的/);
  const json = JSON.stringify(d);
  assert.ok(!/rollback|sha256|memorySha/i.test(json), '不露回滚令牌与哈希');
  assert.equal(nightlyDigest({ actor, now: NOW + 40 * 3600000 }).digest, null, '超过 36 小时是旧闻');
  assert.equal(nightlyDigest({ actor: 'someone-else', now: NOW + 3600000 }).digest, null, '只看自己的');
});

test('没东西可改的夜里也有一句交代', () => {
  const actor = 'quiet-owner';
  createMemoryStore({ now: () => NOW }).save(actor, { text: '我对花生过敏', scope: 'global' });
  assert.equal(runNightlyReflection({ actor, now: NOW + 5, window: 'night' }).ok, true);
  const d = nightlyDigest({ actor, now: NOW + 3600000 }).digest;
  assert.ok(d && /^昨晚我/.test(d.line), JSON.stringify(d));
});

test('接线：读路由 + 推断对/不对写口 + 记忆页独立脚本（textContent，不拼 HTML；不涨 tomorrow.html 行数）', () => {
  const root = new URL('../../', import.meta.url);
  const route = fs.readFileSync(new URL('app/api/tomorrow/nightly/latest/route.js', root), 'utf8');
  assert.match(route, /readForOwner/);
  assert.doesNotMatch(route, /export (async )?function (PUT|DELETE|PATCH)/);
  assert.match(route, /export async function POST[\s\S]*ownerWriteSession[\s\S]*resolveInference/, '唯一写口：对推断点对/不对，走写会话');
  const js = fs.readFileSync(new URL('public/tomorrow-reflection.js', root), 'utf8');
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML/);
  assert.match(js, /\/api\/tomorrow\/nightly\/latest/);
  const html = tomorrowPageSource();
  // B2：旧 defer 脚本已同序打成 hashed bundle；反射脚本仍需随页面加载（直连标签或 defer bundle 包含其 API）。
  if (!html.includes('<script src="tomorrow-reflection.js" defer></script>')) {
    const bundleRefs = [
      /data-tm-bundle="defer" src="(\/build\/classic\/classic-defer-[^"]+\.js)"/.exec(html)?.[1],
      /data-tm-lazy="defer-lazy" data-src="(\/build\/classic\/classic-defer-lazy-[^"]+\.js)"/.exec(html)?.[1],
    ].filter(Boolean);
    assert.ok(bundleRefs.length, 'tomorrow-reflection.js 未接线（缺少 defer / defer-lazy bundle）');
    const bundle = bundleRefs.map((ref) => fs.readFileSync(new URL('public' + ref, root), 'utf8')).join('\n');
    assert.ok(bundle.includes('/api/tomorrow/nightly/latest'), 'defer/defer-lazy bundle 必须包含 tonight reflection 接线');
  }
});
