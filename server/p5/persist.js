import path from 'node:path';
import { openStore } from './store.js';

// P5 持久隔离库：P5_STORE_PATH 显式注入（默认 data/p5.sqlite，与主库 data/app.sqlite 分离）
let cached = null;
export function p5StorePath(env = process.env) {
  return env.P5_STORE_PATH || path.join(process.cwd(), 'data', 'p5.sqlite');
}
export function openP5Store() {
  if (!cached) cached = openStore(p5StorePath());
  return cached;
}
export function closeP5Store() {
  if (cached) { try { cached.close(); } catch (e) {} cached = null; }
}