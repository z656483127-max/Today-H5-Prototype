import { load, save, hhmm, todayKey } from './store.js';
import { generateBatch } from './cards.js';

let started = false;

function dueTimes(store) {
  const t = hhmm();
  const due = [];
  for (const time of store.settings.briefTimes || []) {
    const key = `${todayKey()}@${time}`;
    const done = store.batches.some((b) => b.date === todayKey() && b.time === time) || store.automation?.lastRuns?.includes(key);
    if (t >= time && !done) due.push(time);
  }
  return due;
}

export async function tick({ force = false } = {}) {
  const store = load();
  store.automation = store.automation || { lastRuns: [], lastTickAt: null, lastError: null };
  store.automation.lastTickAt = new Date().toISOString();
  if (!force && !store.settings.proactive) return { skipped: 'proactive off' };
  const due = force ? ['manual'] : dueTimes(store);
  if (!due.length) return { skipped: 'not due' };
  const results = [];
  for (const time of due) {
    try {
      const r = await generateBatch(store, { reason: time === 'manual' ? 'manual' : 'scheduled', force: true });
      results.push({ time, cards: r.cards.length, source: r.batch.source });
      store.automation.lastRuns = [...(store.automation.lastRuns || []), `${todayKey()}@${time}`].slice(-40);
    } catch (e) {
      store.automation.lastError = e.message;
    }
  }
  save(store);
  return { ran: results };
}

export function startScheduler() {
  if (started) return;
  started = true;
  // 启动 15 秒后先跑一次检查，之后每分钟一次
  setTimeout(() => {
    tick().catch((e) => console.error('[scheduler] tick failed:', e.message));
  }, 15000);
  setInterval(() => {
    tick().catch((e) => console.error('[scheduler] tick failed:', e.message));
  }, 60_000);
  console.log('[scheduler] started (interval 60s)');
}
