// 事件身份：eventId 派生 + identityKey 判定（含规则 5 细化链接）
// 依据：定稿《宪法与架构定稿》§1.4 + §一①裁定。
// 契约：eventId = 'evt-' + sha256('evt|'+actor+'|'+identityKey)[:16]，与 runId/taskId 同风格。
// identityKey = [topicKey, personKey, dayKey, intentKey] 过滤空后 '|' 连接。
// 退化规则（防误并）：
//   1) 四项全空 → 'misc|'+recordedDay+'|'+序号（各自独立，不合并）
//   2) 只有 topicKey → topic|recordedDay（当天限定；跨天不算同一件事）
//   3) 有 dayKey → 不加 recordedDay（dayKey 是绝对日历日，已足够唯一）
//   4) intentKey 参与但不单独成键（intent 不同但 topic/person/day 相同仍是同一件事）
// 规则 5（细化链接，定稿 §一①补充）：新事件 identityKey 是 14 天内已有事件的「真超集」
//   （topicKey 与 personKey 相同，新事件多出 dayKey 或 intentKey）→ supersedes 指向旧事件；
//   反之（旧更精确、新更模糊）→ 只给旧事件 revision+1，不新建。
import { createHash } from 'node:crypto';

export function hash16(s) {
  return createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
}

export function eventIdOf(actor, identityKey) {
  return 'evt-' + hash16('evt|' + String(actor || '') + '|' + String(identityKey || ''));
}

// 本地日历日 YYYY-MM-DD（绝对，不是相对锚；用本地时区）
// 防御修正（本轮抓出 NaN 事件根因）：非法 ms（undefined/null/NaN）不得产出 "NaN-NaN-NaN"，
// 按「记录时刻」取 now（语义：recordedDay 就是记录当下那天）。
export function localDayKey(ms) {
  const n = Number(ms);
  const d = new Date(Number.isFinite(n) ? n : Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function recordedDayKey(ms) {
  return localDayKey(ms);
}

// personKey：人物标签排序 join（顺序无关）；支持 {name} 对象（tagger.personsOf 的 resolved 形态）
export function personKeyOf(personNames) {
  const arr = Array.isArray(personNames) ? personNames : [];
  const norm = arr.map((n) => {
    if (n && typeof n === 'object' && n.name) return String(n.name).trim();
    return String(n || '').trim();
  }).filter(Boolean);
  return [...new Set(norm)].sort().join(',');
}

// identityKey 主函数
// 入参：{ topicKey, personKey, dayKey, intentKey, recordedDay, seq }
// 返回：identityKey 字符串（可为空字符串表示无锚 → 调用方用 misc 退化规则）
export function identityKeyOf({ topicKey = '', personKey = '', dayKey = '', intentKey = '', recordedDay = '', seq = '' } = {}) {
  const t = String(topicKey || '').trim();
  const p = String(personKey || '').trim();
  const d = String(dayKey || '').trim();
  const i = String(intentKey || '').trim();

  // 规则 1：四项全空 → misc|recordedDay|序号（各自独立，绝不合并——合并会把一天所有「嗯」变成一条）
  if (!t && !p && !d && !i) {
    return 'misc|' + (recordedDay || 'nodate') + '|' + (seq || '0');
  }
  // 规则 3：有 dayKey（绝对日历日）→ 不带 recordedDay
  const dayPart = d ? d : '';
  const parts = [t, p, dayPart, i].filter(Boolean);
  let key = parts.join('|');
  // 规则 2：只有 topicKey（无 person/day/intent）→ 当天限定
  if (t && !p && !d && !i) {
    key = t + '|' + (recordedDay || 'nodate');
  }
  return key;
}

// identityKey 分段（宪法审核 F-c03：分段解析上收，供 midLoop 等消费者复用，避免手写 '|' 分段与形状脱节）
// 段序：0=主题 1=人物 2=dayKey 3=intentKey；退化规则 misc|day|seq 时主题段='misc'。
export function identitySegments(identityKey) {
  return String(identityKey || '').split('|');
}
export function identityTopic(identityKey) {
  return identitySegments(identityKey)[0] || '';
}
export function identityPerson(identityKey) {
  return identitySegments(identityKey)[1] || '';
}

// Sparse legacy keys omit empty segments, so the second segment can be a date or intent.
export function eventPersonKey(event) {
  const people = event?.tags?.T2?.value;
  if (Array.isArray(people)) return personKeyOf(people);
  const candidate = identityPerson(event?.identity_key);
  return /^(?:\d{4}-\d\d-\d\d|nodate|warn|mood|ask|task|inform)$/.test(candidate) ? '' : candidate;
}

export function eventGroupingKey(event) {
  return eventPersonKey(event) || event?.tags?.T1?.value || event?.topicKey || identityTopic(event?.identity_key);
}

// 规则 5：细化链接判定。
// 新事件 identityKey 是 14 天内已有事件 identityKey 的「真超集」？
// 真超集判据：两者 topicKey 与 personKey 相同，且新 key 多出 dayKey 或 intentKey（旧 key 没有）。
// 返回：{ supersedes: eventId|null, mode: 'supersede'|'noop'|null }
export function refineLink({ newKey, existingEvents, now = Date.now(), topicKey, personKey } = {}) {
  const t = String(topicKey || '').trim();
  const p = String(personKey || '').trim();
  if (!t && !p) return { supersedes: null, mode: null }; // 无主题无人，不链接

  const two = existingEvents
    .filter((e) => e && e.identity_key)
    .filter((e) => {
      // 14 天内
      const at = Date.parse(e.recorded_at || '');
      if (Number.isFinite(at) && (Number(now) - at) > 14 * 86400000) return false;
      // topic+person 相同
      const oldParts = String(e.identity_key).split('|');
      const oldTopic = oldParts[0] || '';
      const oldPerson = oldParts[1] || '';
      const oldDay = oldParts[2] || '';
      const oldIntent = oldParts[3] || '';
      if (oldTopic !== t) return false;
      if (oldPerson !== p) return false;
      return true;
    })
    .sort((a, b) => (Date.parse(b.recorded_at || '0') || 0) - (Date.parse(a.recorded_at || '0') || 0));

  if (!two.length) return { supersedes: null, mode: null };
  const latest = two[0];

  const newHasDay = String(newKey || '').split('|')[2] || '';
  const newHasIntent = String(newKey || '').split('|')[3] || '';
  const oldParts = String(latest.identity_key).split('|');
  const oldHasDay = oldParts[2] || '';
  const oldHasIntent = oldParts[3] || '';

  // 新事件更精确（真超集：旧缺的，新有）→ supersede 旧
  if ((!oldHasDay && newHasDay) || (!oldHasIntent && newHasIntent)) {
    return { supersedes: latest.event_id, mode: 'supersede' };
  }
  // 旧的更精确或相同 → noop（不新建，revision+1）
  return { supersedes: null, mode: 'noop' };
}
