// M05 三计数：observationCount / evidenceCount / uniqueCount 的读取与热度榜
// 依据：总图 M05 —— 同一个源头被反复看到几次（observation）、有多少证据条目（evidence）、
//       真有几个独立条目（unique）分开记；热度榜按 observation 降序。
// 写入侧：observation_count 由 record.js 幂等命中时 +1（shouldBumpObservation 判定）；
//         evidence_count / unique_count 由来源条目的插入触发器在同一事务维护。

// 纯函数：INSERT OR IGNORE 返回的 changes===0 → 幂等命中已有事件 → 需要把 observation_count+1
// （run().changes 为 number/bigint；null/undefined/NaN 一律不算命中，避免异常输入误 +1）
export function shouldBumpObservation(changes) {
  return changes !== undefined && changes !== null && Number(changes) === 0;
}

// 读单条事件的三计数；事件不存在（或列未迁移）→ null
export function eventCountsOf(db, eventId) {
  if (!db || !eventId) return null;
  try {
    const row = db.prepare(
      'SELECT observation_count, evidence_count, unique_count FROM tomorrow_events WHERE event_id = ?'
    ).get(String(eventId));
    if (!row) return null;
    return {
      observationCount: Number(row.observation_count),
      evidenceEntryCount: Number(row.evidence_count),
      uniqueEvidenceCount: Number(row.unique_count),
      evidenceCount: Number(row.evidence_count),
      uniqueCount: Number(row.unique_count),
    };
  } catch (_) {
    return null;
  }
}

// 文本截断（热度榜列表展示用）：超长截断并加省略号；null 原样保留
export function truncateEventText(text, max = 80) {
  if (text == null) return null;
  const s = String(text);
  const n = Math.max(1, Number(max) || 80);
  return s.length > n ? s.slice(0, n) + '…' : s;
}

// actor 的热度榜：observation_count 降序（同热度按 recorded_at 新在前），默认前 5 条
export function topObserved(db, actor, limit = 5) {
  if (!db || !actor) return [];
  const n = Math.max(1, Math.min(Number(limit) || 5, 100));
  try {
    const rows = db.prepare(
      'SELECT event_id, channel, text, observation_count FROM tomorrow_events WHERE actor = ? ORDER BY observation_count DESC, recorded_at DESC LIMIT ?'
    ).all(String(actor), n);
    return rows.map((r) => ({
      eventId: r.event_id,
      channel: r.channel,
      text: truncateEventText(r.text),
      observationCount: Number(r.observation_count),
    }));
  } catch (_) {
    return [];
  }
}
