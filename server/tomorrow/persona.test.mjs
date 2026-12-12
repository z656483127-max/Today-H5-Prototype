// O17 助手人格（persona）测试：validPersona 纯校验（名字长度/枚举/空对象）+ JSON 域 get/set 集成。
// 隔离：mkdtemp + TOMORROW_PERSONA_PATH 指向临时文件，不启服务、不联网、不读写 data/。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-'));
process.env.TOMORROW_PERSONA_PATH = path.join(dir, 'persona.json');

const {
  PERSONA_NAME_MAX, PERSONA_STYLES, PERSONA_AVATAR_STATES,
  validPersona, getPersona, setPersona,
} = await import('./persona.js');

// persona 是独立 JSON 域，store 参数为接口对齐保留（当前不读），测试传占位对象。
const store = {};

test('validPersona：名字长度（1–20 字非空）', () => {
  assert.equal(validPersona({ name: '小今' }), true, '普通名字合法');
  assert.equal(validPersona({ name: '今'.repeat(PERSONA_NAME_MAX) }), true, '恰好 20 字合法');
  assert.equal(validPersona({ name: '今'.repeat(PERSONA_NAME_MAX + 1) }), false, '21 字非法');
  assert.equal(validPersona({ name: '' }), false, '空名非法');
  assert.equal(validPersona({ name: '   ' }), false, '纯空白非法');
  assert.equal(validPersona({ name: 123 }), false, '非字符串非法');
});

test('validPersona：枚举（style 四值 / avatarState 五态）', () => {
  for (const s of PERSONA_STYLES) assert.equal(validPersona({ style: s }), true, 'style=' + s);
  assert.equal(validPersona({ style: '温柔' }), false, '枚举外 style 非法');
  assert.equal(validPersona({ style: 0 }), false, '非字符串 style 非法');
  for (const a of PERSONA_AVATAR_STATES) assert.equal(validPersona({ avatarState: a }), true, 'avatarState=' + a);
  assert.equal(validPersona({ avatarState: '跳舞' }), false, '枚举外 avatarState 非法');
  assert.equal(validPersona({ style: '温和', avatarState: '回应' }), true, '多字段补丁合法');
});

test('validPersona：空对象与非法形状（fail-closed）', () => {
  assert.equal(validPersona({}), false, '空补丁非法（无字段可写）');
  assert.equal(validPersona(null), false, 'null 非法');
  assert.equal(validPersona([]), false, '数组非法');
  assert.equal(validPersona('温和'), false, '字符串非法');
  assert.equal(validPersona({ name: '小今', intimacy: 5 }), false, '未知字段非法（亲密度不做数字）');
});

test('get/set：空态 → 首写（关系起点落一次）→ 合并写 → 按 actor 隔离', () => {
  assert.deepEqual(getPersona(store, 'u1'), { ok: true, persona: null }, '未起名 = null');
  const first = setPersona(store, 'u1', { name: '小今', style: '幽默', avatarState: '回应' });
  assert.equal(first.ok, true);
  assert.equal(first.persona.name, '小今');
  assert.equal(first.persona.style, '幽默');
  assert.equal(first.persona.avatarState, '回应');
  assert.ok(
    typeof first.persona.relationshipStartedAt === 'string' && !Number.isNaN(Date.parse(first.persona.relationshipStartedAt)),
    'relationshipStartedAt 落库为 ISO 时间戳',
  );
  const merged = setPersona(store, 'u1', { avatarState: '欣喜' });
  assert.equal(merged.ok, true);
  assert.equal(merged.persona.name, '小今', '合并保留 name');
  assert.equal(merged.persona.style, '幽默', '合并保留 style');
  assert.equal(merged.persona.avatarState, '欣喜', '合并更新 avatarState');
  assert.equal(merged.persona.relationshipStartedAt, first.persona.relationshipStartedAt, '关系起点只记一次，不随写变更');
  assert.deepEqual(getPersona(store, 'u2'), { ok: true, persona: null }, '其他 actor 无记录');
  const again = getPersona(store, 'u1');
  assert.equal(again.ok, true);
  assert.equal(again.persona.name, '小今', '磁盘回读一致');
});

test('set：非法输入拒绝且不落库', () => {
  assert.equal(setPersona(store, 'u1', { style: '暴躁' }).ok, false, '枚举外 style 拒绝');
  assert.equal(setPersona(store, 'u1', {}).ok, false, '空补丁拒绝');
  assert.equal(setPersona(store, 'u1', { name: 'a'.repeat(PERSONA_NAME_MAX + 1) }).ok, false, '超长名拒绝');
  assert.equal(setPersona(store, 'u1', { name: '   ' }).ok, false, '空白名拒绝');
  assert.equal(setPersona(store, '', { name: 'x' }).ok, false, '空 actor 拒绝');
  assert.equal(setPersona(store, 'u1', { style: '暴躁' }).code, 'invalid_input');
  const cur = getPersona(store, 'u1');
  assert.equal(cur.persona.style, '幽默', '非法写不改已落数据');
});

test('读损坏 fail-closed：get 与 set 均 {ok:false}，不静默清空', () => {
  fs.writeFileSync(path.join(dir, 'persona.json'), '{broken', 'utf8');
  const g = getPersona(store, 'u1');
  assert.equal(g.ok, false, '损坏读返回失败');
  assert.equal(g.code, 'storage_error');
  const s = setPersona(store, 'u1', { style: '温和' });
  assert.equal(s.ok, false, '损坏写返回失败');
  assert.equal(s.code, 'storage_error');
});

// Codex 2026-12-12 发现（DSH 修复）：未起名时只保存交流风格 → 写入 name:null，
// 随后读取 persona 文件报 storage_error（读侧 validRecord 要求 name 必须字符串，写侧设计允许 null）。
// 冻结契约（写侧注释）：未起名 name=null 是合法状态，消费侧降级 'Tomorrow'。
// 因此读侧必须接受 name:null，否则"只改风格"会把整个 persona 域锁死（读/写全 503）。
test('未起名只写风格：name:null 记录必须可读，且之后可补名字', () => {
  // 前置用例「读损坏」故意写了坏文件且未恢复，这里重置为空状态再测（隔离）
  fs.writeFileSync(process.env.TOMORROW_PERSONA_PATH, JSON.stringify({ version: 1, personas: [] }), 'utf8');
  const r = setPersona(store, 'u-name-null', { style: '直接' });
  assert.equal(r.ok, true, '只写 style 应成功');
  assert.equal(r.persona.name, null, '未起名 = name null（写侧设计）');
  const g = getPersona(store, 'u-name-null');
  assert.equal(g.ok, true, 'name:null 记录必须可读（否则 persona 域被锁死）');
  assert.equal(g.persona.name, null);
  assert.equal(g.persona.style, '直接');
  const named = setPersona(store, 'u-name-null', { name: '小满' });
  assert.equal(named.ok, true, '补名字应可合并');
  assert.equal(named.persona.name, '小满');
  const g2 = getPersona(store, 'u-name-null');
  assert.equal(g2.ok, true);
  assert.equal(g2.persona.name, '小满');
});
