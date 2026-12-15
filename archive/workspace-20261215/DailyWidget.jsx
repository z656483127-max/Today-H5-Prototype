import { useEffect, useRef, useState } from 'react';
import { RequestState } from './Shared';

let host;
function runtime() {
  if (!host) {
    host = import(/* webpackIgnore: true */ '/tck/host.mjs').then(module => {
      if (!document.querySelector('script[data-workspace-tck]')) {
        const map = document.createElement('script');
        map.type = 'importmap';
        map.dataset.workspaceTck = 'true';
        map.textContent = JSON.stringify(module.importMap('/tck'));
        document.head.appendChild(map);
      }
      return module;
    }).catch(error => { host = null; throw error; });
  }
  return host;
}

// Only the existing verified host can load a bundle. React owns the surrounding UI.
export default function DailyWidget({ hash, title, onAction, seen }) {
  const slot = useRef(null);
  const [error, fail] = useState('');
  const [attempt, retry] = useState(0);
  const [ready, mark] = useState(false);
  const callbacks = useRef({});
  callbacks.current = { onAction, seen };
  useEffect(() => {
    let disposed = false;
    let handle;
    let observer;
    const parent = slot.current;
    const el = document.createElement('div');
    parent.replaceChildren(el);
    const root = el.closest('.tm-workspace');
    const media = matchMedia('(prefers-color-scheme: dark)');
    const theme = () => root.dataset.theme === 'system' ? (media.matches ? 'dark' : 'light') : root.dataset.theme;
    const update = () => handle?.setTheme(theme());
    const watcher = new MutationObserver(update);
    const unavailable = () => { if (!disposed) fail('暂时无法展示卡片正文。'); };
    mark(false);
    fail('');
    runtime().then(async lib => {
      if (disposed) return;
      handle = await lib.mountTck(el, {
        url: '/api/tomorrow/tck/bundle/' + encodeURIComponent(hash), expectHash: hash, theme: theme(),
        onAction: action => { if (!disposed) callbacks.current.onAction(action); },
        onError: unavailable,
      });
      if (disposed) return handle.unmount();
      mark(true);
      watcher.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
      media.addEventListener('change', update);
      if (!callbacks.current.seen) return;
      observer = new IntersectionObserver(entries => {
        if (!disposed && entries.some(e => e.intersectionRatio >= 0.5)) {
          observer.disconnect();
          callbacks.current.seen?.(hash);
        }
      }, { threshold: 0.5 });
      observer.observe(parent);
    }).catch(unavailable);
    return () => {
      disposed = true;
      observer?.disconnect();
      watcher.disconnect();
      media.removeEventListener('change', update);
      if (handle) queueMicrotask(() => handle.unmount());
    };
  }, [hash, attempt]);
  return <>
    <div ref={slot} className="tm-widget"/>
    {error && title && <strong>{title}</strong>}
    <RequestState busy={!error && !ready} error={error} retry={() => retry(i => i + 1)} fallback="正在载入卡片…"/>
  </>;
}
