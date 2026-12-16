import { createTM } from './core/index.js';
import { registerTodaySchedule } from './modules/today-schedule/index.js';

const TM = createTM();
window.TM = TM;
registerTodaySchedule(TM);
TM.boot();

// TCK（Today 卡片）不在首屏静态加载：默认页是聊天，进入 Today 时再按需加载。
// 失败最多重试 1 次并广播诊断事件，避免一次网络抖动让 Today 永久空白。
let tckState = 'idle';
let tckRetries = 0;
function loadTck() {
  if (tckState === 'loading' || tckState === 'loaded') return;
  tckState = 'loading';
  const s = document.createElement('script');
  s.type = 'module';
  s.src = '/tck/today-tck.js';
  s.onload = () => { tckState = 'loaded'; };
  s.onerror = () => {
    tckState = 'failed';
    if (tckRetries < 1) {
      tckRetries += 1;
      setTimeout(() => { tckState = 'idle'; loadTck(); }, 800);
    } else {
      window.dispatchEvent(new CustomEvent('tm:tck-load-failed'));
    }
  };
  document.head.appendChild(s);
}
  window.__tmLoadTck = loadTck;
if (document.documentElement.getAttribute('data-tab') === 'today') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', loadTck, { once: true });
  else loadTck();
}

// The memory quiz only binds to the memory page. Respect deep links and later navigation.
const memoryRoot = document.documentElement;
let quizLoading = false;
const quizObserver = new MutationObserver(loadQuiz);
function loadQuiz() {
  if (quizLoading || memoryRoot.dataset.tab !== 'memory') return;
  quizLoading = true;
  const script = document.createElement('script');
  script.src = '/tomorrow-memory-quiz.js?v=' + __QUIZ_REV__;
  script.onload = () => quizObserver.disconnect();
  script.onerror = () => {
    quizLoading = false;
    script.remove();
    TM.toast('记忆小测未加载，请重新进入记忆页重试。');
  };
  document.head.appendChild(script);
}
quizObserver.observe(memoryRoot, { attributes: true, attributeFilter: ['data-tab'] });
  loadQuiz();

  // 通用 lazy chunk：HTML 中 data-tm-lazy/data-src 的脚本在 DOMContentLoaded 后按需加载。
  // 先只用于非首屏模块；失败最多重试一次，不阻塞首屏启动。
  const lazyState = {};
  function loadLazyCss() {
    if (document.querySelector('link[data-tm-lazy-css]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/tomorrow-lazy.css?v=' + __LAZY_CSS_REV__;
    link.setAttribute('data-tm-lazy-css', '1');
    document.head.appendChild(link);
  }
  window.__tmLoadLazyCss = loadLazyCss;
  function loadLazyPending() {
    loadLazyCss();
    document.querySelectorAll('script[data-tm-lazy]').forEach((node) => {
      const id = node.getAttribute('data-tm-lazy');
      if (!id || lazyState[id] === 'loading' || lazyState[id] === 'loaded') return;
      lazyState[id] = 'loading';
      const script = document.createElement('script');
      script.src = node.getAttribute('data-src');
      script.onload = () => {
        lazyState[id] = 'loaded';
        document.dispatchEvent(new CustomEvent('tm:lazy-loaded', { detail: { id } }));
      };
      script.onerror = () => {
        if (lazyState[id] === 'retry') {
          lazyState[id] = 'failed';
          try { if (window.TM && TM.telemetry && typeof TM.telemetry.recordError === 'function') TM.telemetry.recordError(new Error('lazy chunk failed: ' + id), { url: node.getAttribute('data-src') || '' }); } catch (_) {}
          try { if (window.TM && typeof TM.toast === 'function') TM.toast('部分功能暂未加载，请检查网络后刷新。'); } catch (_) {}
          document.dispatchEvent(new CustomEvent('tm:lazy-load-failed', { detail: { id } }));
          return;
        }
        lazyState[id] = 'retry';
        setTimeout(loadLazyPending, 800);
      };
      document.head.appendChild(script);
    });
  }
  window.__tmLoadLazy = loadLazyPending;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', loadLazyPending, { once: true });
  else loadLazyPending();
