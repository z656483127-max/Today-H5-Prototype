// dockerfile-secret.test.mjs —— 部署清单⑩（DEPLOY-DOCKER-20261207.md）：
// ① Alpine musl 打包依赖（esbuild/@tailwindcss/node→lightningcss/next-swc）构建期校验步存在，
//    lockfile 已含 musl/linux 平台包；
// ② Dockerfile 会话密钥不硬编码（引用 ${P5_SESSION_SECRET}，未设随机兜底 + 告警），
//    docker-compose 透传、.env.example 有说明。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const dockerfile = read('Dockerfile');
const compose = read('docker-compose.yml');
const envExample = read('.env.example');
const lockfile = read('package-lock.json');

test('⑩-① musl：Dockerfile 有构建期平台二进制校验步（fail-fast）', () => {
  assert.ok(dockerfile.includes("node -e \"require('esbuild')\""), '校验 esbuild 可加载');
  assert.ok(dockerfile.includes("node -e \"require('@tailwindcss/node')\""), '校验 @tailwindcss/node 可加载');
  assert.ok(dockerfile.includes("node -e \"require('lightningcss')\""), '校验 lightningcss 可加载');
  assert.ok(dockerfile.includes('lightningcss-linux-x64-musl/lightningcss.linux-x64-musl.node'), '校验 lightningcss musl 二进制存在');
  assert.ok(dockerfile.includes('@next/swc-linux-x64-musl/swc.linux-x64-musl.node'), '校验 next swc musl 二进制存在');
  assert.ok(dockerfile.includes('@esbuild/linux-x64/bin/esbuild'), '校验 esbuild linux 二进制存在');
  const ciLine = dockerfile.split(/\r?\n/).find((l) => l.trim().startsWith('RUN npm ci'));
  assert.ok(ciLine.includes('npm ci'), 'npm ci 仍是安装入口');
});

test('⑩-① musl：lockfile 已登记 linux/musl 平台包（@esbuild/linux-x64 / lightningcss musl / next-swc musl）', () => {
  assert.ok(lockfile.includes('"node_modules/@esbuild/linux-x64"'), '@esbuild/linux-x64 已登记');
  assert.ok(lockfile.includes('"node_modules/lightningcss-linux-x64-musl"'), 'lightningcss-linux-x64-musl 已登记');
  assert.ok(lockfile.includes('"node_modules/@next/swc-linux-x64-musl"'), '@next/swc-linux-x64-musl 已登记');
});

test('⑩-② 密钥：Dockerfile 不含硬编码 P5_SESSION_SECRET 值，CMD 引用环境变量并有随机兜底+告警', () => {
  assert.ok(!/P5_SESSION_SECRET\s*=\s*[0-9a-f]{8,}/i.test(dockerfile), '不得再硬编码会话密钥');
  assert.ok(!dockerfile.includes('429f70163c8deab5'), '旧硬编码值必须移除');
  assert.ok(dockerfile.includes('${P5_SESSION_SECRET}'), 'CMD 必须引用环境变量');
  assert.ok(dockerfile.includes("randomBytes(16).toString('hex')"), '未注入时必须随机兜底');
  assert.ok(dockerfile.includes('P5_SESSION_SECRET 未设置'), '未注入时必须告警');
  assert.ok(dockerfile.includes('P5_SESSION_SECRET 由部署方注入'), '注释说明注入方式');
});

test('⑩-② 密钥：docker-compose 透传环境变量；.env.example 有说明', () => {
  assert.ok(compose.includes('P5_SESSION_SECRET=${P5_SESSION_SECRET:-}'), 'compose 必须透传');
  assert.ok(envExample.includes('P5_SESSION_SECRET'), '.env.example 必须说明会话密钥');
  assert.ok(envExample.includes('openssl rand -hex 16'), '给出生成固定随机值的命令');
});
