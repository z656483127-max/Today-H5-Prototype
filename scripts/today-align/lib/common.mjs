// Today-Align v1 · shared helpers (read-only audit infrastructure)
// 只读：不写 store、不部署、不触碰生产。供 signals/audit/red-proofs/测试共用。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SCRIPTS_DIR = path.resolve(HERE, '..');
export const DEFAULT_ROOT = path.resolve(SCRIPTS_DIR, '..', '..');

// beta05 是内测管理员账号；authn DB 可解析时不写死映射。
export const OWNER_ALIASES = Object.freeze({
  beta05: 'own-29f1a908-8be1-4369-844e-5a1c565869ec',
});

export const P0 = 'p0';
export const P1 = 'p1';

export function sha256(input) {
  return crypto.createHash('sha256').update(typeof input === 'string' ? input : JSON.stringify(input)).digest('hex');
}

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}';
}

export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function exists(file) {
  try { fs.accessSync(file); return true; } catch { return false; }
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function nowMs(now) {
  if (now instanceof Date) return now.getTime();
  if (typeof now === 'number') return now;
  const t = Date.parse(String(now || ''));
  return Number.isFinite(t) ? t : Date.now();
}

export function toIso(now) {
  return new Date(nowMs(now)).toISOString();
}

// ---- owner resolution (owner isolation: every reader filters by actor/owner id) ----
export function resolveOwner(owner = 'beta05', { authnPath = null } = {}) {
  const raw = String(owner || 'beta05').trim();
  if (/^own-[0-9a-z-]+$/i.test(raw)) return { owner: raw, alias: null, source: 'explicit' };
  if (authnPath && exists(authnPath)) {
    try {
      // node:sqlite is available on the pinned Node 24 runtime; read-only, no writes.
      // eslint-disable-next-line global-require
      const { DatabaseSync } = requireSqlite();
      const db = new DatabaseSync(authnPath, { readOnly: true });
      try {
        const row = db.prepare('SELECT owner_id, username, role, status FROM accounts WHERE username = ? LIMIT 1').get(raw);
        if (row && row.owner_id) return { owner: row.owner_id, alias: raw, source: 'authn', role: row.role || null };
      } finally { db.close(); }
    } catch { /* fall through to static alias */ }
  }
  if (OWNER_ALIASES[raw]) return { owner: OWNER_ALIASES[raw], alias: raw, source: 'alias' };
  throw new Error(`无法解析 owner「${raw}」：既非 own-* 也不是已知别名；请用 --authn <sqlite> 或 own-<id>`);
}

let _sqlite = null;
export function requireSqlite() {
  if (_sqlite) return _sqlite;
  // createRequire keeps this working from ESM without changing package type.
  _sqlite = requireModule('node:sqlite');
  return _sqlite;
}
import { createRequire } from 'node:module';
const requireModule = createRequire(import.meta.url);

// ---- time / business day (Asia/Shanghai, fixed UTC+8; no DST) ----
export const BUSINESS_TZ = 'Asia/Shanghai';
export const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;

export function businessDateOf(now, tz = BUSINESS_TZ) {
  const d = new Date(nowMs(now));
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  }
}

export function dayRangeOf(now, tz = BUSINESS_TZ) {
  const businessDate = businessDateOf(now, tz);
  const [y, m, d] = businessDate.split('-').map(Number);
  const start = Date.UTC(y, m - 1, d) - TZ_OFFSET_MS;
  return { businessDate, start, end: start + 24 * 60 * 60 * 1000 };
}

export function weekRangeOf(now, tz = BUSINESS_TZ) {
  const day = dayRangeOf(now, tz);
  const dow = new Date(day.start + TZ_OFFSET_MS).getUTCDay(); // 0=Sun..6=Sat
  const mondayOffset = (dow + 6) % 7;
  const start = day.start - mondayOffset * 24 * 60 * 60 * 1000;
  return { start, end: start + 7 * 24 * 60 * 60 * 1000, businessDate: day.businessDate };
}

// ---- text helpers ----
export function clip(text, n = 88) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export function normText(text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
}

// 测试 / QA / 验收 / 开发元事实 / 助手自夸 —— 不得进入「懂你」层。
export const TEST_FACT_RE = /GA26|验收|虚构事实|回归测试|回归验证|测试员|测试口令|测试|ttfa1c|a5be3a|GR2|的关键码|关键码|关键密码|验证码|演示文稿[^。！？!?]{0,16}11\s*页/;
export const SYSTEM_OUTCOME_RE = /我替你办成了|我替你完成了|已经完成，要不要展开|生成了文件《|生成了文件「|已生成文件/;
export const DEV_META_RE = /开发者|后端(?:如何|怎么)调整|我是你的开发者/;

export function classifyFact(fact) {
  const declared = fact && typeof fact === 'object' ? (fact.factKind || fact.memoryKind || null) : null;
  if (declared === 'system_outcome' || declared === 'meta_test') return declared;
  const text = normText(typeof fact === 'string' ? fact : (fact && (fact.text || fact.topicText)) || '');
  if (SYSTEM_OUTCOME_RE.test(text)) return 'system_outcome';
  if (TEST_FACT_RE.test(text) || DEV_META_RE.test(text)) return 'meta_test';
  if (declared && ['user_fact', 'preference', 'commitment', 'event'].includes(declared)) return declared;
  return 'user_fact';
}

export function isSystemOrTestText(text, { includeLowQuality = false } = {}) {
  const s = normText(text);
  if (!s) return false;
  if (TEST_FACT_RE.test(s) || SYSTEM_OUTCOME_RE.test(s) || DEV_META_RE.test(s)) return true;
  if (includeLowQuality && isLowQualityText(s)) return true;
  return false;
}

// question / greeting / meta 噪声：照见「反复提到…」与重要发现都不该出现。
export const GREETING_RE = /^(?:你好|您好|在吗|嗨|hi|hello|哈喽|早上好|晚上好)[\s!！。.~～]*$/i;
export const QUESTION_RE = /什么|怎么|为什么|哪个|哪里|哪一|好不好|几点|几个|多少|吗[？?]?$|[？?]/;
export const META_NOISE_RE = /被检索的记忆|说法变过|身份|测试|GA26|验收|虚构|回归|开发者|我替你办成了|你好吗/;

export function isLowQualityText(text) {
  const s = normText(text);
  if (!s) return false;
  if (GREETING_RE.test(s)) return true;
  if (META_NOISE_RE.test(s)) return true;
  if (QUESTION_RE.test(s)) return true;
  return false;
}

export function quotedTopics(text) {
  const out = [];
  const re = /「([^」]{1,80})」/g;
  let m;
  while ((m = re.exec(String(text || '')))) out.push(m[1]);
  return out;
}

// ---- task helpers ----
export function taskTitle(t) {
  if (!t) return '';
  if (t.title) return String(t.title);
  if (t.name) return String(t.name);
  if (t.result && t.result.title) return String(t.result.title);
  return '';
}

export function isTestTitle(title) {
  return /回归测试|回归验证|验收|GA26|测试|虚构|GR2|ttfa1c|链\d+任务|a5be3a|6d05|14d0|一分钟后|A3\s*verify|任务6d05|任务14d0/i.test(String(title || ''));
}

export function normalizeTaskTitle(title) {
  let s = normText(title);
  s = s.replace(/^[【\[（(]?\s*(?:提醒|待办|任务)\s*[：:]\s*/i, '');
  s = s.replace(/^[【\[（(]?\s*(?:帮我|请)\s*/, '');
  s = s.replace(/^(?:去|提醒我|记一下|记一件事|记个待办)\s*/, '');
  s = s.replace(/[\s。.!！?？,，、;；:：~～\-—_（）()【】\[\]「」《》"'“”‘’]+/g, '');
  return s.toLowerCase();
}

export function isOpenTask(t) {
  if (!t) return false;
  const status = String(t.status || '').toLowerCase();
  if (status === 'canceled' || status === 'cancelled') return false;
  const disp = String(t.disposition || '').toLowerCase();
  if (['done', 'cancelled', 'canceled', 'ignored', 'archived', 'merged', 'completed'].includes(disp)) return false;
  if (t.boardStatus === 'done' || t.board_status === 'done') return false;
  if (t.completedAt || t.completed_at) return false;
  return true;
}

// 中文 bigram 重叠（用于无关源判定；英文词按长度>=2 的 token 计）。
const STOP_BIGRAMS = new Set(['用户', '的是', '一个', '这个', '那个', '我的', '你的', '他的', '我们', '你们', '他们', '可以', '已经', '如果', '因为', '所以', '但是', '而且', '就是', '还是', '不是', '没有', '什么', '怎么', '这样', '那样', '以及', '关于', '进行', '需要', '自己', '现在', '今天', '明天', '一下', '一些', '然后', '之后', '之前', '时候', '东西', '事情']);

export function bigramSet(text) {
  const s = normText(text).toLowerCase();
  const out = new Set();
  const cjk = s.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of cjk) {
    for (let i = 0; i + 1 < run.length; i++) {
      const bg = run.slice(i, i + 2);
      if (!STOP_BIGRAMS.has(bg)) out.add(bg);
    }
  }
  for (const w of s.match(/[a-z0-9]{2,}/g) || []) out.add(w);
  return out;
}

export function overlaps(a, b) {
  const A = a instanceof Set ? a : bigramSet(a);
  const B = b instanceof Set ? b : bigramSet(b);
  let n = 0;
  for (const x of A) if (B.has(x)) n += 1;
  return n;
}

// ---- allowlist (明示豁免；每条必须写 reason；不允许把未修项塞进来) ----
export function loadAllowlist(root = DEFAULT_ROOT) {
  const candidates = [
    path.join(root, 'scripts/today-align/allowlist.json'),
    path.join(SCRIPTS_DIR, 'allowlist.json'),
  ];
  for (const p of candidates) {
    const j = readJson(p, null);
    if (j && Array.isArray(j.entries)) return { path: p, version: j.version || 1, entries: j.entries, note: j.note || '' };
  }
  return { path: null, version: 0, entries: [], note: 'no allowlist file found (default deny)' };
}

export function pathInside(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}
