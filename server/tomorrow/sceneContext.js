// B1a #38 场景判定（规则版，OWN）——四值场景枚举 + 呈现变换纯函数 + 场景状态 JSON 域落库。
// 诚实口径：本模块的 scene 是演示面板/显式通道传入的"场景参数"，不是真实环境感知
// （无传感器/定位/系统日历推断）；rule 一律标注「场景（规则版）· 非真实环境感知」。
// 与 contextDecision.js（纯规则变换）协作：本模块提供完整
// B2 四值枚举（工作/通勤/居家/休息）+ 场景状态落库，为 feed 决策链的情境数据源（x-tomorrow-context 演示头已摘除）。
import fs from 'node:fs';
import path from 'node:path';

import { SCENES } from './contracts/scenes.js';
export { SCENES, SCENE_LABEL } from './contracts/scenes.js';

// 纯函数：{scene, decision, reason} → 新的 {decision, reason}（不改输入对象，无副作用，不读写状态）。
// 规则（位于决策链最末，只作用于 give_now，与四态优先级口径一致）：
//   work/home → 保持（give_now 或 give_brief 按原决策，不作变换）
//   commute + give_now → give_brief，reason 追加「情境=通勤，只能读短」
//   rest + give_now → later，reason 追加「情境=休息，稍后再给」
//   非法/缺省 scene → 不改变；give_brief/later/skip 不被任何场景覆盖
export function applyScene({ scene, decision, reason } = {}) {
  const base = typeof reason === 'string' ? reason : '';
  if (!SCENES.includes(scene)) return { decision, reason: base };
  if (scene === 'work' || scene === 'home') return { decision, reason: base };
  if (decision !== 'give_now') return { decision, reason: base };
  if (scene === 'commute') return { decision: 'give_brief', reason: base + '；情境=通勤，只能读短' };
  return { decision: 'later', reason: base + '；情境=休息，稍后再给' }; // rest
}

// ---------- 场景状态 JSON 域落库（actor 级单值；与 feedback/memory 状态文件同构） ----------
// 路径：TOMORROW_SCENE_PATH || STORE_DATA_DIR/scene-state.json；写为临时文件 + rename 原子替换；
// 读损坏 fail-closed（抛错，路由层 503）。
const STATE_VERSION = 1;

export function sceneStatePath(env = process.env) {
  return env.TOMORROW_SCENE_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'scene-state.json');
}

// ---------- 并发写锁 + 原子写（与 feedback.js 同模式：O_EXCL 锁 + PID/stale 清理 + tmp/fsync/rename） ----------
function isStaleLock(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    const pid = parseInt(raw, 10);
    if (!Number.isInteger(pid) || pid <= 0) return true; // 旧格式锁（无 PID）→ stale
    try { process.kill(pid, 0); return false; } catch (e) { return e && e.code === 'ESRCH'; }
  } catch (_) {
    return true;
  }
}

function withWriteLock(filePath, fn) {
  const lockPath = filePath + '.lock';
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let fd = null;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      break;
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      if (isStaleLock(lockPath)) {
        try { fs.unlinkSync(lockPath); } catch (_) {}
        continue;
      }
      const until = Date.now() + 5;
      while (Date.now() < until) { /* 短暂等待锁释放 */ }
    }
  }
  if (fd === null) throw new Error('state store busy (lock held)');
  try {
    try { fs.writeFileSync(fd, String(process.pid), 'utf8'); } catch (_) {}
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
    try { fs.unlinkSync(lockPath); } catch (_) {}
  }
}

function atomicWrite(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx');
    fs.writeFileSync(fd, JSON.stringify(value), 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { if (fd !== null) fs.closeSync(fd); } catch (_) {}
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

export function createSceneStore({ filePath = sceneStatePath(), now = Date.now } = {}) {
  const ts = () => (typeof now === 'function' ? now() : now);
  const read = () => {
    if (!fs.existsSync(filePath)) return { version: STATE_VERSION, actors: {} };
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!saved || saved.version !== STATE_VERSION) throw new Error('invalid scene state');
    if (saved.actors !== undefined) {
      if (!saved.actors || typeof saved.actors !== 'object' || Array.isArray(saved.actors)) throw new Error('invalid scene owners');
      for (const [owner, entry] of Object.entries(saved.actors)) {
        if (!entry || entry.actor !== owner || !(entry.scene === null || SCENES.includes(entry.scene))) throw new Error('invalid scene owner');
      }
      return saved;
    }
    if (!(saved.scene === null || SCENES.includes(saved.scene))) throw new Error('invalid scene state');
    return { version: STATE_VERSION, actors: typeof saved.actor === 'string' ? { [saved.actor]: saved } : {} };
  };
  const get = (actor) => {
    const saved = read();
    return Object.hasOwn(saved.actors, actor) ? saved.actors[actor] : { actor, scene: null, updatedAt: null };
  };
  const set = (actor, scene) => {
    if (typeof actor !== 'string' || !actor.trim() || !(scene === null || SCENES.includes(scene))) throw new Error('invalid scene input');
    return withWriteLock(filePath, () => {
      const saved = read();
      const next = { actor, scene, updatedAt: new Date(ts()).toISOString() };
      atomicWrite(filePath, { version: STATE_VERSION, actors: { ...saved.actors, [actor]: next } });
      return { ok: true, ...next };
    });
  };
  return { get, set };
}
