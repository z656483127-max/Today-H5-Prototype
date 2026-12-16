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
