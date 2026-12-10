// 「这次聊天不记」开关的服务端存储（cc 2026-12-10 复盘补洞）【L3】：原来只存在浏览器 localStorage，
// 换一台手机/清缓存就失效——那段对话又会被记。改为按账号×会话存在服务端，聊天入口以服务端为准（前端只做缓存显示）。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';

const ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;
export function noMemoryPath(env = process.env) {
  return env.TOMORROW_NOMEMORY_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'nomemory.json');
}
function read(file) { try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); return s && s.version === 1 && Array.isArray(s.items) ? s : { version: 1, items: [] }; } catch { return { version: 1, items: [] }; } }

export function noMemoryConversations(actor, { env = process.env } = {}) {
  if (!actor) return [];
  return read(noMemoryPath(env)).items.filter((x) => x.actor === actor).map((x) => x.conversationId);
}
export function isNoMemory(actor, conversationId, { env = process.env } = {}) {
  return noMemoryConversations(actor, { env }).includes(conversationId || 'main');
}
export function setNoMemory(actor, conversationId, on, { env = process.env, now = Date.now() } = {}) {
  const conv = conversationId || 'main';
  if (!actor || !ID_RE.test(conv)) return { ok: false, code: 'invalid_input', message: '会话编号不合法' };
  const file = noMemoryPath(env);
  try {
    return withFileLock(file, () => {
      const s = read(file);
      s.items = s.items.filter((x) => !(x.actor === actor && x.conversationId === conv));
      if (on) s.items.push({ actor, conversationId: conv, at: new Date(now).toISOString() });
      const w = persistStateAtomic(file, s);
      return w.ok === false ? { ok: false, code: 'storage_error', message: '没存上' } : { ok: true, on: !!on, conversationId: conv };
    });
  } catch { return { ok: false, code: 'storage_error', message: '没存上' }; }
}
