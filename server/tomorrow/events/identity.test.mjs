// 事件身份纯函数验收（identityKey 规则 1-5 + eventId 确定性）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventIdOf, identityKeyOf, localDayKey, personKeyOf, refineLink, hash16 } from './identity.js';

test('eventId 确定性：同 actor+identityKey → 同 id；契约 evt- 前 16 位', () => {
  const a = eventIdOf('u1', 'topic|person|2026-12-09');
  const b = eventIdOf('u1', 'topic|person|2026-12-09');
  assert.equal(a, b);
  assert.match(a, /^evt-[0-9a-f]{16}$/);
  assert.equal(hash16('x').length, 16);
});

test('dayKey = 绝对日历日（本地时区），不是相对锚', () => {
  const d1 = new Date(2026, 11, 9, 15, 0, 0); // 2026-12-09 15:00 本地
  assert.equal(localDayKey(d1.getTime()), '2026-12-09');
});

test('规则1：四项全空 → misc|recordedDay|序号（各自独立，绝不合并）', () => {
  const k1 = identityKeyOf({ recordedDay: '2026-12-09', seq: 'a1b2c3d4' });
  const k2 = identityKeyOf({ recordedDay: '2026-12-09', seq: 'e5f6g7h8' });
  assert.match(k1, /^misc\|2026-12-09\|/);
  assert.notEqual(k1, k2, '不同序号 = 不同 identityKey（不合并）');
});

test('规则2：只有 topicKey → topic|recordedDay（当天限定）', () => {
  const k = identityKeyOf({ topicKey: '工作', recordedDay: '2026-12-09' });
  assert.equal(k, '工作|2026-12-09');
});

test('规则3：有 dayKey → 不带 recordedDay（同一天内多次说=同一件事）', () => {
  const k1 = identityKeyOf({ topicKey: '妈妈复查', personKey: '妈妈', dayKey: '2026-12-09' });
  const k2 = identityKeyOf({ topicKey: '妈妈复查', personKey: '妈妈', dayKey: '2026-12-09', recordedDay: '2026-12-01' });
  assert.equal(k1, k2, 'dayKey 相同则 identityKey 相同，不受 recordedDay 影响');
});

test('personKey 顺序无关', () => {
  assert.equal(personKeyOf(['王总', '妈妈']), personKeyOf(['妈妈', '王总']));
});

test('规则5：新事件是真超集（14天内，topic+person 相同，多出 dayKey）→ supersedes 旧', () => {
  const existing = [{ event_id: 'evt-old', identity_key: '妈妈复查|妈妈', recorded_at: new Date(Date.now() - 86400000).toISOString() }];
  const r = refineLink({ newKey: '妈妈复查|妈妈|2026-12-09', existingEvents: existing, topicKey: '妈妈复查', personKey: '妈妈' });
  assert.equal(r.mode, 'supersede');
  assert.equal(r.supersedes, 'evt-old');
});

test('规则5：旧的更精确、新的更模糊 → noop（不新建）', () => {
  const existing = [{ event_id: 'evt-old', identity_key: '妈妈复查|妈妈|2026-12-09', recorded_at: new Date(Date.now() - 86400000).toISOString() }];
  const r = refineLink({ newKey: '妈妈复查|妈妈', existingEvents: existing, topicKey: '妈妈复查', personKey: '妈妈' });
  assert.equal(r.mode, 'noop');
  assert.equal(r.supersedes, null);
});

test('规则5：超过 14 天不链接', () => {
  const existing = [{ event_id: 'evt-old', identity_key: '妈妈复查|妈妈', recorded_at: new Date(Date.now() - 15 * 86400000).toISOString() }];
  const r = refineLink({ newKey: '妈妈复查|妈妈|2026-12-09', existingEvents: existing, topicKey: '妈妈复查', personKey: '妈妈' });
  assert.equal(r.supersedes, null);
});
