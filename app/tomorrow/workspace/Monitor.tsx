import { reporter } from './metrics';
import { Component, useEffect, type ReactNode } from 'react';

type Metric = { type: 'failure' | 'load' | 'lcp' | 'input', value: number };

// Only aggregate timings and counts. Never include message text, URLs or user IDs.
function report(type: Metric['type'], value: number) {
  const metric = { type, value: Math.round(value) };
  try {
    const key = 'tm.metric.' + type;
    sessionStorage.setItem(key, String(type === 'failure' ? Number(sessionStorage.getItem(key)) + 1 : metric.value));
  } catch { /* Storage may be unavailable in private browsing. */ }
  reporter.record(type, metric.value);
  window.dispatchEvent(new CustomEvent<Metric>('tomorrow:metric', { detail: metric }));
}

export function Monitor() {
  useEffect(() => {
    const stop = reporter.start();
    const fault = () => report('failure', 1);
    window.addEventListener('error', fault);
    window.addEventListener('unhandledrejection', fault);
    report('load', performance.now());
    const observers: PerformanceObserver[] = [];
    for (const type of ['largest-contentful-paint', 'first-input']) {
      if (!window.PerformanceObserver?.supportedEntryTypes.includes(type)) continue;
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          if (type === 'first-input') report('input', (entry as PerformanceEventTiming).processingStart - entry.startTime);
          else report('lcp', entry.startTime);
        }
      });
      observer.observe({ type, buffered: true });
      observers.push(observer);
    }
    return () => {
      stop();
      observers.forEach(o => o.disconnect());
      window.removeEventListener('error', fault);
      window.removeEventListener('unhandledrejection', fault);
    };
  }, []);
  return null;
}

export class Boundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { report('failure', 1); }
  render() {
    return this.state.failed
      ? <div role="alert">页面加载失败。<a href="/tomorrow/workspace">重新加载</a> · <a href="/tomorrow.html">返回经典版</a></div>
      : this.props.children;
  }
}
