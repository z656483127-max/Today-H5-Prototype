// B2 #42 自主发问（规则版）：模板库按信号字段挑问题 + 拒答 4 类路径 + engagementQuota 联动。
// 诚实口径：规则版发问——模板 + 信号规则 + 配额说明，非真实 AI 判断（输出 rule 字段如实标注）。
// 信号规则：抽象词多 → 用概念模板；时间词 → 问时机；主张句 → 问依据；句长短 → 不问深挖（轻量跟进）；兜底 → 确认理解。
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from './feedback.js';
import { quotaKeyOf } from './engagementQuota.js';

export const ASK_TEMPLATES = {
  concept: { id: 'concept', label: '用概念澄清', make: (t) => `你说的「${t}」有点抽象——能举个具体例子吗？` },
  timing: { id: 'timing', label: '问时机', make: (t) => `「${t}」这件事，你希望什么时候前有结果？` },
  evidence: { id: 'evidence', label: '问依据', make: (t) => `关于「${t}」，有具体的依据或出处吗？` },
  followup: { id: 'followup', label: '轻量跟进（不问深挖）', make: (t) => `刚才那句比较短——「${t}」背后还想让我知道什么？` },
  confirm: { id: 'confirm', label: '确认理解', make: (t) => `我理解成「${t}」，对吗？` },
};

const ABSTRACT_WORDS = ['尽快', '大概', '差不多', '还行', '都行', '随便', '可能', '也许', '感觉', '应该可以'];
const TIME_WORDS = ['今天', '明天', '后天', '下周', '本周', '尽快', '月底', '几点', '什么时候'];
const CLAIM_WORDS = ['我认为', '应该', '肯定', '绝对', '必须', '一定'];

export function detectSignals(text = '') {
  const s = String(text || '').trim();
  const compact = s.replace(/\s+/g, '');
  return {
    short: compact.length > 0 && compact.length <= 8,
    abstract: ABSTRACT_WORDS.some((w) => s.includes(w)),
    timeWord: TIME_WORDS.some((w) => s.includes(w)),
    claim: CLAIM_WORDS.some((w) => s.includes(w)),
  };
}

// 纯函数：挑模板 + 生成问题 + quota 联动（truth 阶段附「第 N 次」说明）。
export function pickQuestion({ text = '', topic = '', quota = null } = {}) {
  const t = String(topic || text || '').trim() || '这件事';
  const signals = detectSignals(String(text || ''));
  let template;
  if (signals.abstract) template = ASK_TEMPLATES.concept;
  else if (signals.timeWord) template = ASK_TEMPLATES.timing;
  else if (signals.claim) template = ASK_TEMPLATES.evidence;
  else if (signals.short) template = ASK_TEMPLATES.followup; // 句长短 → 不问深挖
  else template = ASK_TEMPLATES.confirm;
  const question = template.make(t);
  let phase = 'accommodate';
  let note = '';
  if (quota && typeof quota === 'object') {
    phase = quota.phase === 'truth' ? 'truth' : 'accommodate';
    if (phase === 'truth') note = '第 ' + (Number.isFinite(quota.timesAsked) ? quota.timesAsked : 'N') + ' 次问同一主题：必须说真话';
  }
  return { ok: true, question, templateId: template.id, signals, phase, note, rule: '规则版发问（模板+信号规则，非真实 AI 判断）' };
}

// 拒答 4 类路径 → 处理动作（记住边界/换角度/记位置/换时机），纯函数。
export const REFUSAL_PATHS = {
  direct: { action: 'remember_boundary', note: '直接拒：已记住边界线，该主题不再主动碰' },
  polite: { action: 'rephrase_angle', note: '委婉拒：已换角度，原问法不再使用' },
  distract: { action: 'save_position_no_followup', note: '打岔：已记住位置，该点不追问' },
  silent: { action: 'reschedule_not_repeat', note: '沉默：已换时机，下次不重复原问' },
};
export function handleRefusal({ type, topic = '' } = {}) {
  const p = REFUSAL_PATHS[type];
  if (!p) return { ok: false, object: 'error', code: 'invalid_input', message: 'type 必须为 direct|polite|distract|silent' };
  return { ok: true, type, topic: String(topic || ''), action: p.action, note: p.note, rule: '规则版拒答处理（非真实 AI 判断）' };
}

// 提问/拒答日志（JSON 追加台账，与 022 迁移的 SQLite 表并列）。
export function askLogPath(env = process.env) {
  return env.TOMORROW_ASK_LOG_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'ask-log.json');
}
// ---------- 并发写锁（与 feedback.js 同模式：O_EXCL 锁 + PID/stale 清理；写入复用 persistStateAtomic 的 tmp+fsync+rename） ----------
function isStaleLock(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    const pid = parseInt(raw, 10);
    if (!Number.isInteger(pid) || pid <= 0) return true;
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
  if (fd === null) throw new Error('ask log busy (lock held)');
  try {
    try { fs.writeFileSync(fd, String(process.pid), 'utf8'); } catch (_) {}
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
    try { fs.unlinkSync(lockPath); } catch (_) {}
  }
}

export function createAskLog({ filePath = askLogPath() } = {}) {
  function read() {
    if (!fs.existsSync(filePath)) return { version: 1, entries: [] };
    const x = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (x.version !== 1 || !Array.isArray(x.entries)) throw Error('invalid ask log');
    return x;
  }
  function append(actor, entry) {
    try {
      return withWriteLock(filePath, () => {
        const state = read();
        const rec = { id: 'ask-' + state.entries.length, actor, createdAt: new Date().toISOString(), ...entry };
        state.entries.push(rec);
        const w = persistStateAtomic(filePath, state);
        return w.ok ? { ok: true, entry: rec } : { ok: false, object: 'error', code: 'storage_error', message: w.message };
      });
    } catch (e) {
      return { ok: false, object: 'error', code: 'storage_error', message: String((e && e.message) || e) };
    }
  }
  return {
    append,
    list() { try { return { ok: true, entries: read().entries }; } catch (e) { return { ok: false, object: 'error', code: 'storage_error', message: e.message }; } },
  };
}
