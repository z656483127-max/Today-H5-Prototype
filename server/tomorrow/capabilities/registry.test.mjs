// 能力部件注册表验收（不依赖外网）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listCapabilities, getCapability, probeAll } from './registry.js';

test('注册表：list 返回部件清单（search + embed）', () => {
  const list = listCapabilities();
  assert.ok(list.length >= 2);
  const ids = list.map((c) => c.id);
  assert.ok(ids.includes('search'));
  assert.ok(ids.includes('embed'));
  const s = list.find((c) => c.id === 'search');
  assert.equal(s.enabled, true);
  assert.equal(s.cost, 'free');
});

test('默认路由选择：getCapability 命中/未命中', () => {
  assert.ok(getCapability('search'));
  assert.equal(getCapability('bogus'), null);
});

test('probeAll：不抛，逐部件给 ok/detail（无 key 的 embed 显式未接入）', async () => {
  const r = await probeAll();
  assert.ok(Array.isArray(r.items));
  assert.ok(r.items.length >= 2);
  const embed = r.items.find((x) => x.id === 'embed');
  assert.ok(embed);
  if (!process.env.DASHSCOPE_API_KEY) {
    assert.equal(embed.ok, false);
    assert.ok(String(embed.detail).includes('未配置'));
  }
});
