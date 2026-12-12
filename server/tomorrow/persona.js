// O17 助手人格系统（灵魂级功能）——起名/风格/形象五态的后端全链。
// 存储：独立 JSON 域 TOMORROW_PERSONA_PATH || STORE_DATA_DIR/persona.json（版本 1，按 actor 分区）。
//   写：O_EXCL .lock 互斥 + persistStateAtomic（tmp + fsync + rename 原子替换，复用 feedback.js）；
//   读损坏 fail-closed：返回 {ok:false}，绝不静默清空（与 conversations/memory 域同口径）。
// 红线（宪法）：
//   1. 起名必须用户确认才落（不自动）：name 只经显式写端点（ownerWriteSession → setPersona）写入，
//      本模块没有任何自动起名路径；无记录时 getPersona 返回 persona:null，消费侧自行降级为 'Tomorrow'；
//   2. 亲密度不做数字（宪法无评分红线）：persona 无分数/等级/置信度字段，形象只用五态枚举；
//   3. relationshipStartedAt 只落库不做天数展示：首次落库记录一次 ISO 时间戳，之后不再变更，
//      本模块不计算任何天数/时长。
// 冻结契约：persona = {name, style, avatarState, relationshipStartedAt}；
//   name ≤20 字非空；style ∈ 温和/直接/幽默/默认；avatarState ∈ 静默/倾听/思考/回应/欣喜。
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from './feedback.js';

export const PERSONA_STORE_VERSION = 1;
export const PERSONA_NAME_MAX = 20;
export const PERSONA_STYLES = ['温和', '直接', '幽默', '默认'];
export const PERSONA_AVATAR_STATES = ['静默', '倾听', '思考', '回应', '欣喜'];
export const PERSONA_DEFAULT_STYLE = '默认';
export const PERSONA_DEFAULT_AVATAR_STATE = '静默';

const validActor = (actor) => typeof actor === 'string' && !!actor.trim();

export function personaPath(env = process.env) {
  if (env && env.TOMORROW_PERSONA_PATH) return env.TOMORROW_PERSONA_PATH;
  return path.join((env && env.STORE_DATA_DIR) || path.join(process.cwd(), 'data'), 'persona.json');
}

// 纯函数校验（补丁语义）：只接受 name/style/avatarState 字段，各字段按冻结契约校验；
// 空对象/非对象/未知字段一律 false（fail-closed）。setPersona 写前校验 + 测试直接使用。
export function validPersona(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
  const keys = Object.keys(p);
  if (keys.length === 0) return false;
  if (keys.some((k) => !['name', 'style', 'avatarState'].includes(k))) return false;
  if (p.name !== undefined) {
    if (typeof p.name !== 'string' || !p.name.trim() || p.name.trim().length > PERSONA_NAME_MAX) return false;
  }
  if (p.style !== undefined && !PERSONA_STYLES.includes(p.style)) return false;
  if (p.avatarState !== undefined && !PERSONA_AVATAR_STATES.includes(p.avatarState)) return false;
  return true;
}

// 磁盘记录校验（读侧 fail-closed 用）：记录必须完整合法，relationshipStartedAt 必须为可解析时间戳。
function validRecord(r) {
  return !!r && typeof r === 'object' && !Array.isArray(r)
    && typeof r.actor === 'string' && !!r.actor.trim()
    // 修（2026-12-12 DSH）：写侧设计允许未起名 name=null（见 setPersona 新建记录），
    // 读侧原要求 name 必须字符串 → 「只改风格」写入后整个 persona 域 503 锁死（Codex 发现）。
    // 口径：name 为 null（未起名）或 1..20 字非空字符串（已起名）都合法。
    && (r.name === null || (typeof r.name === 'string' && !!r.name.trim() && r.name.trim().length <= PERSONA_NAME_MAX))
    && PERSONA_STYLES.includes(r.style)
    && PERSONA_AVATAR_STATES.includes(r.avatarState)
    && typeof r.relationshipStartedAt === 'string'
    && !Number.isNaN(Date.parse(r.relationshipStartedAt));
}

function emptyState() {
  return { version: PERSONA_STORE_VERSION, personas: [] };
}

function readState() {
  const filePath = personaPath();
  if (!fs.existsSync(filePath)) return { ok: true, state: emptyState(), filePath };
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    return { ok: false, error: 'persona store 读取失败：' + String((e && e.message) || e), filePath };
  }
  let s;
  try {
    s = JSON.parse(raw);
  } catch (_) {
    return { ok: false, error: 'persona store 损坏（JSON 解析失败）', filePath };
  }
  const actors = (Array.isArray(s && s.personas) ? s.personas : []).map((p) => (p && p.actor));
  if (!s || s.version !== PERSONA_STORE_VERSION || !Array.isArray(s.personas)
      || s.personas.some((p) => !validRecord(p))
      || new Set(actors).size !== s.personas.length) {
    return { ok: false, error: 'persona store 损坏（版本/结构不合法）', filePath };
  }
  return { ok: true, state: s, filePath };
}

// 与 memory.js transaction 同模式：O_EXCL 锁内「读最新 → 变换 → 原子写」；EEXIST=busy，不丢更新。
function transaction(fn) {
  const filePath = personaPath();
  const lockPath = filePath + '.lock';
  let fd = null;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fd = fs.openSync(lockPath, 'wx');
    const cur = readState();
    if (!cur.ok) return { ok: false, code: 'storage_error', message: cur.error };
    const r = fn(cur.state);
    if (!r.ok) return r;
    const w = persistStateAtomic(filePath, cur.state);
    return w.ok ? r : { ok: false, code: 'storage_error', message: w.message };
  } catch (e) {
    return { ok: false, code: 'storage_error', message: (e && e.code === 'EEXIST') ? 'persona store busy' : String((e && e.message) || e) };
  } finally {
    // 审核修正（F）：只在自己真正拿到锁（fd 有效）时才删锁文件——EEXIST 时 fd 为 null，
    // 原 fd !== undefined 恒真会把别人的锁删掉。
    if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} try { fs.unlinkSync(lockPath); } catch (_) {} }
  }
}

const toPersona = (rec) => ({ name: rec.name, style: rec.style, avatarState: rec.avatarState, relationshipStartedAt: rec.relationshipStartedAt });

// 读某 actor 的人格：无记录 → {ok:true, persona:null}（消费侧降级为 'Tomorrow'）；损坏 → {ok:false}（fail-closed）。
// store 参数为接口对齐保留（调用方传 appStore）：persona 是独立 JSON 域，当前不读 store。
export function getPersona(store, actor) {
  if (!validActor(actor)) return { ok: false, code: 'invalid_input', message: 'actor required' };
  const cur = readState();
  if (!cur.ok) return { ok: false, code: 'storage_error', message: cur.error };
  const rec = cur.state.personas.find((p) => p.actor === actor);
  return { ok: true, persona: rec ? toPersona(rec) : null };
}

// 写某 actor 的人格（合并写）：先 validPersona 校验补丁，锁内「读最新 → 合并 → 原子写」。
// 首次落库（用户确认的首次写入）记录 relationshipStartedAt，之后不再变更（红线 3）；
// name 落库前 trim；未传字段用默认（新记录）或保留现值（合并）。返回 {ok, persona}。
export function setPersona(store, actor, patch) {
  if (!validActor(actor)) return { ok: false, code: 'invalid_input', message: 'actor required' };
  if (!validPersona(patch)) {
    return {
      ok: false,
      code: 'invalid_input',
      message: '补丁非法：name 需为 1–' + PERSONA_NAME_MAX + ' 字非空文本；style ∈ ' + PERSONA_STYLES.join('/')
        + '；avatarState ∈ ' + PERSONA_AVATAR_STATES.join('/') + '；且至少含一个字段、无未知字段',
    };
  }
  return transaction((state) => {
    let rec = state.personas.find((p) => p.actor === actor);
    if (!rec) {
      rec = {
        actor,
        // 审核修正（G 观察）：未起名时 name=null（与「名叫 Tomorrow」区分）；呈现名降级在消费侧
        name: null,
        style: PERSONA_DEFAULT_STYLE,
        avatarState: PERSONA_DEFAULT_AVATAR_STATE,
        relationshipStartedAt: new Date(Date.now()).toISOString(),
      };
      state.personas.push(rec);
    }
    if (patch.name !== undefined) rec.name = patch.name.trim();
    if (patch.style !== undefined) rec.style = patch.style;
    if (patch.avatarState !== undefined) rec.avatarState = patch.avatarState;
    return { ok: true, persona: toPersona(rec) };
  });
}
