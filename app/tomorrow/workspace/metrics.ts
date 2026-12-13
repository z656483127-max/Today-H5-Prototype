import { metricEndpoint } from './metricConfig';

// This public build setting may only name a dedicated same-origin collector.
export type MetricType = 'load' | 'lcp' | 'input' | 'failure' | 'slow_lcp' | 'slow_input';
type Sample = { type: MetricType; value: number; route: '/tomorrow/workspace'; ts: number };

export function createReporter(path: string | undefined) {
  const endpoint = path && /^\/[a-zA-Z0-9_/-]+$/.test(path) && !path.includes('//') ? path : null;
  const key = 'tm.metrics.disabled';
  let enabled = !!endpoint;
  let queue: Sample[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let remaining = 60;
  let active = false;
  const alarms = new Set<MetricType>();

  function clear() {
    clearTimeout(timer);
    timer = undefined;
    queue = [];
  }

  function flush() {
    const batch = queue;
    clear();
    if (!enabled || !endpoint || !batch.length) return;
    // Drop failed batches. Reporting must never generate more error events.
    try {
      void fetch(endpoint, {
        method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
        keepalive: true, referrerPolicy: 'no-referrer', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
        body: JSON.stringify({ metrics: batch }),
      }).catch(() => {});
    } catch { /* no retries */ }
  }

  function record(type: MetricType, value: number) {
    if (!active || !enabled || !remaining || !Number.isFinite(value) || value < 0) return;
    remaining--;
    queue.push({ type, value: Math.round(value), route: '/tomorrow/workspace', ts: Date.now() });
    if (queue.length >= 10) flush();
    else if (!timer) timer = setTimeout(flush, 5000);
    const alert = type === 'lcp' && value > 2500 ? 'slow_lcp' : type === 'input' && value > 100 ? 'slow_input' : null;
    if (alert && !alarms.has(alert)) {
      alarms.add(alert);
      record(alert, value);
    }
  }

  return {
    configured: !!endpoint,
    enabled: () => enabled,
    toggle(on: boolean) {
      enabled = !!endpoint && on;
      if (!enabled) clear();
      try { sessionStorage.setItem(key, enabled ? '0' : '1'); } catch { /* memory only */ }
    },
    record,
    start() {
      try { enabled = !!endpoint && sessionStorage.getItem(key) !== '1'; } catch { /* memory only */ }
      active = true;
      const hide = () => { if (document.visibilityState === 'hidden') flush(); };
      document.addEventListener('visibilitychange', hide);
      window.addEventListener('pagehide', flush);
      return () => {
        active = false;
        window.removeEventListener('pagehide', flush);
        document.removeEventListener('visibilitychange', hide);
        flush();
      };
    },
  };
}

export const reporter = createReporter(metricEndpoint);
