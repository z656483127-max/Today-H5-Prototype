// P1-5 注入审计读口（L4 门面，对齐总纲「审计即功能」）：把「记忆注入：#…」事件聚合成可读视图。
// 只读、只查本人：L5 health 不能直连 L3 discovery/eventReader（架构护栏），由本 L4 门面收口。
// 解析口径与 memory/injectionSnapshot.parseInjectionFactIds 一致；隐私：只回 id/哈希/计数，不回用户原文。
import { listEventsFor } from '../discovery/eventReader.js';
import { INJECT_EVENT_PREFIX, parseInjectionFactIds } from '../memory/injectionSnapshot.js';

export function readInjectionAudit(actor, { limit = 20, scan = 500 } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return { ok: false, code: 'invalid_actor' };
  try {
    const events = listEventsFor(actor, { limit: scan }) || [];
    const rows = events
      .filter((e) => e && typeof e.text === 'string' && e.text.startsWith(INJECT_EVENT_PREFIX))
      .slice(0, Math.max(1, limit))
      .map((e) => {
        const m = /#([0-9a-f]{16})/.exec(e.text);
        return {
          hash: m ? m[1] : '',
          ids: parseInjectionFactIds(e.text),
          text: String(e.text).slice(0, 220),
          at: e.occurred_at || null,
        };
      });
    return { ok: true, recent: rows };
  } catch (error) {
    return { ok: false, code: 'storage_error', error: String((error && error.message) || error).slice(0, 120) };
  }
}
