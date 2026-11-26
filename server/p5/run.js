import { tag } from './tagger.js';
import { route } from './router.js';

// P5-1 dry-run：事件 → 打标 → 路由 → 仅 proposal；零外部动作
export function runDryRun(events) {
  const results = [];
  for (const e of events) {
    const t = tag(e);
    if (!t.ok) { results.push({ eventId: e && e.id, ok: false, errors: t.errors }); continue; }
    if (t.result.abstain) { results.push({ eventId: e.id, ok: true, abstained: true, reason: t.result.abstainReason }); continue; }
    const r = route(t.result);
    if (!r.ok) { results.push({ eventId: e.id, ok: false, errors: r.errors }); continue; }
    if (r.abstained) { results.push({ eventId: e.id, ok: true, abstained: true, reason: r.reason }); continue; }
    results.push({ eventId: e.id, ok: true, tag: t.result, proposal: r.proposal });
  }
  return results;
}