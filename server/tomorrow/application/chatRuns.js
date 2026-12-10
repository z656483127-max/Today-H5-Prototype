// E1 断线续传的 L4 门面（2026-12-11）：路由只经这里用运行缓冲（续看 / 停止），不直接碰 L1 的 runBuffer。
export { detachEnabled, openRun, resumeRun, cancelRun, sseFrame, TERMINAL_EVENTS } from '../runBuffer.js';
