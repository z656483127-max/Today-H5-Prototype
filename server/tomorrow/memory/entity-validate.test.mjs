// KG-06 实体校验器单测：规则版/模型版共用的"这能不能当一个人"判定。
// 借 Cognee GraphPruner（类型白名单/停用词）与 research §4-问题1 的入口黑名单：英文词/类别词/ID/占位名一律拒，原因可见。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePersonName, isTestActor, normalizePersonName, CATEGORY_WORDS, FAMILY_APPELLATIONS } from './entityValidate.js';

test('KG-06：英文单词 / 类别词 / 测试号 / 联系方式 / 占位名 → 拒，原因正确', () => {
  const rejects = [
    ['Rust', 'english'], ['Meeting', 'english'], ['Business', 'category'],
    ['客户', 'category'], ['同事', 'category'], ['朋友', 'category'],
    ['张三', 'placeholder'],
    ['test-user', 'id'], ['own-test-001', 'id'], ['13800138000', 'id'], ['a@b.com', 'id'],
    ['https://example.com', 'id'], ['总', 'suffix_only'], ['哥', 'too_short'], ['王丽丽丽丽', 'too_long'],
  ];
  for (const [name, reason] of rejects) {
    const verdict = validatePersonName(name);
    assert.equal(verdict.ok, false, name + ' 应被拒');
    assert.equal(verdict.reason, reason, name + ' 的拒绝原因');
  }
});

test('KG-06：中文人名 / 常见叫法 / 家人原称呼 → 过（规则版与现有关系页不能被误杀）', () => {
  for (const name of ['王丽', '李总', '老王', '小李', '李经理', '张老师', '陈浩', '朵朵', '刘亦菲', '阿依古丽']) {
    assert.equal(validatePersonName(name).ok, true, name + ' 应通过');
  }
  for (const kin of ['我爸', '我妈', '妈妈', '爸爸', '老婆', '老公', '女儿', '孩子']) {
    assert.equal(validatePersonName(kin).ok, true, kin + ' 应通过');
    assert.ok(FAMILY_APPELLATIONS.has(kin), kin + ' 在家人原称呼表里');
  }
});

test('KG-06：knownAliases 白名单优先放行（用户明确说过的英文名）', () => {
  assert.equal(validatePersonName('Rust').ok, false);
  assert.equal(validatePersonName('Rust', { knownAliases: new Set(['Rust']) }).ok, true);
  assert.equal(validatePersonName(' rust ', { knownAliases: new Set(['Rust']) }).ok, true, '空白/大小写归一后仍命中白名单');
  assert.equal(validatePersonName('Alice', { knownAliases: ['alice'] }).ok, true, '大小写不敏感');
  assert.equal(validatePersonName('Kelly', { knownAliases: new Set() }).ok, false);
});

test('KG-06：类别词是"只做 role 证据、不做节点名"的集合（含 business 这类规则版历史噪声）', () => {
  for (const word of ['business', 'social', 'family', '客户', '同事', '朋友', '领导', '老板']) {
    assert.ok(CATEGORY_WORDS.has(word), word + ' 在类别词表里');
  }
});

test('KG-06：测试账号 own-test-* 识别（不写关系图）；普通 actor 不受影响', () => {
  assert.equal(isTestActor('own-test-001'), true);
  assert.equal(isTestActor('OWN-TEST_9'), true);
  assert.equal(isTestActor('own-87132'), false);
  assert.equal(isTestActor('demo-operator'), false);
  assert.equal(isTestActor(''), false);
  assert.equal(isTestActor(null), false);
});

test('KG-06：名字归一（空白/大小写）口径稳定', () => {
  assert.equal(normalizePersonName(' 王 丽 '), '王丽');
  assert.equal(normalizePersonName('Rust'), 'rust');
  assert.equal(normalizePersonName(null), '');
});
