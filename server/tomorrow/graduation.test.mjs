// graduation.test.mjs — B4 #59 毕业机制纯函数测试（无副作用）。
// 覆盖：空态/双态派生/阈值边界/cling 与 grow 比较、mutual 归一、无评分红线字段与文案、非法输入。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GRADUATION_PHASES,
  GRADUATION_PHASE_LABEL,
  GRADUATION_MIN_GROW_DEFAULT,
  GRADUATION_NOTE,
  GRADUATION_FORBIDDEN_FIELDS,
  GRADUATION_FORBIDDEN_TEXT,
  graduationOf,
  assertNoScoring,
} from './graduation.js';

test('空态：phase=accompaniment（陪伴期），note 诚实标注，无评分字段', () => {
  const r = graduationOf({});
  assert.equal(r.ok, true);
  assert.equal(r.phase, 'accompaniment');
  assert.equal(r.phaseLabel, '陪伴期');
  assert.equal(r.cling.total, 0);
  assert.equal(r.grow.total, 0);
  assert.match(r.note, /毕业=把能力还给用户，不是挽留指标/);
  assert.deepEqual([...GRADUATION_PHASES], ['accompaniment', 'graduation']);
  assert.deepEqual({ ...GRADUATION_PHASE_LABEL }, { accompaniment: '陪伴期', graduation: '毕业期' });
  assert.equal(assertNoScoring(r), true);
});

test('双态派生：grow 足够且 ≥ cling → graduation（不想走侧占优）', () => {
  const r = graduationOf({ weekOpens: 1, weekQuestions: 1, weekAdoptions: 0, mutual: { adopted: 4, corrected: 2, retracted: 1 } });
  assert.equal(r.phase, 'graduation');
  assert.equal(r.phaseLabel, '毕业期');
  assert.equal(r.cling.total, 2);
  assert.equal(r.grow.total, 7);
  assert.equal(r.grow.adopted, 4);
  assert.equal(r.grow.corrected, 2);
  assert.equal(r.grow.retracted, 1);
  assert.match(r.honesty, /不是评分|不是留存指标/);
});

test('双态派生：cling 占优 → accompaniment（离不开侧占优）', () => {
  const r = graduationOf({ weekOpens: 6, weekQuestions: 5, weekAdoptions: 3, mutual: { adopted: 2, corrected: 0, retracted: 0 } });
  assert.equal(r.phase, 'accompaniment');
  assert.equal(r.cling.total, 14);
  assert.equal(r.grow.total, 2);
});

test('阈值边界：grow.total = minGrow 且 ≥ cling → graduation；差 1 → accompaniment', () => {
  const min = GRADUATION_MIN_GROW_DEFAULT;
  const pass = graduationOf({ weekOpens: min, weekQuestions: 0, weekAdoptions: 0, mutual: { adopted: min, corrected: 0, retracted: 0 } });
  assert.equal(pass.phase, 'graduation', 'grow.total == cling.total == minGrow 应毕业');
  const fail = graduationOf({ weekOpens: 0, weekQuestions: 0, weekAdoptions: 0, mutual: { adopted: min - 1 } });
  assert.equal(fail.phase, 'accompaniment');
  const custom = graduationOf({ mutual: { adopted: 3 }, minGrow: 3 });
  assert.equal(custom.phase, 'graduation');
  assert.equal(custom.thresholds.minGrow, 3);
});

test('mutual 归一（三项分别可见、total 求和；多余键忽略；负数/小数 fail）', () => {
  const r = graduationOf({ mutual: { adopted: 2, corrected: 'x' } });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'graduation.invalid_input');
  const r2 = graduationOf({ mutual: { adopted: 2, corrected: 1, retracted: 1, extra: 9 } });
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.grow, { adopted: 2, corrected: 1, retracted: 1, total: 4 });
});

test('红线：输出不含评分/连续天数/完成率/进度/排名等字段与文案', () => {
  const r = graduationOf({ weekOpens: 1, weekQuestions: 2, weekAdoptions: 3, mutual: { adopted: 6, corrected: 2, retracted: 1 } });
  assert.equal(r.ok, true);
  for (const key of GRADUATION_FORBIDDEN_FIELDS) assert.equal(Object.prototype.hasOwnProperty.call(r, key), false, '顶层不得有 ' + key);
  const flat = JSON.stringify({ phase: r.phase, phaseLabel: r.phaseLabel, cling: r.cling, grow: r.grow, thresholds: r.thresholds });
  for (const text of GRADUATION_FORBIDDEN_TEXT) assert.ok(!flat.includes(text), '数据输出不得含红线文案：' + text);
  // 规则/诚实标注里允许出现「无评分/无连续天数」这类否定式说明
  assert.match(r.rule, /无评分|无连续天数|无完成率|无排名/);
  assert.equal(assertNoScoring(r), true);
  assert.throws(() => assertNoScoring({ ...r, score: 88 }), /红线字段/);
  assert.throws(() => assertNoScoring({ nested: { streakDays: 7 } }), /红线字段/);
});

test('合法 phase 集合固定（只定性不评分、不引入第三态）', () => {
  const inputs = [
    {},
    { mutual: { adopted: 10 } },
    { weekOpens: 99, mutual: { adopted: 10 } },
    { weekOpens: 1, mutual: { adopted: 1 } },
  ];
  for (const i of inputs) {
    const r = graduationOf(i);
    assert.equal(r.ok, true);
    assert.ok(GRADUATION_PHASES.includes(r.phase), 'phase 必须属于固定两态：' + r.phase);
    assert.equal(typeof r.phaseLabel, 'string');
  }
});

test('非法输入 fail-closed（code=graduation.invalid_input）', () => {
  const bad = [
    null, [], 'x',
    { weekOpens: -1 },
    { weekOpens: 1.5 },
    { weekQuestions: 'x' },
    { weekAdoptions: -2 },
    { mutual: 'x' },
    { mutual: [] },
    { mutual: { adopted: -1 } },
    { mutual: { corrected: 1.2 } },
    { mutual: { retracted: 'x' } },
    { minGrow: 0 },
    { minGrow: 1.5 },
  ];
  for (const input of bad) {
    const r = graduationOf(input);
    assert.equal(r.ok, false, JSON.stringify(input));
    assert.equal(r.error.code, 'graduation.invalid_input');
  }
});

test('note 文案固定诚实口径（不是挽留指标）', () => {
  assert.match(GRADUATION_NOTE, /毕业=把能力还给用户，不是挽留指标/);
  const r = graduationOf({ mutual: { adopted: 8 } });
  assert.equal(r.note, GRADUATION_NOTE);
  assert.match(r.rule, /无评分|无连续天数|无完成率|无排名/);
});
