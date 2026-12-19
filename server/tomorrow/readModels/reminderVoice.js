// 二总融合 M4 事件进主控（最小版，2026-12-19，docs/erzong/SPEC-01）——判定与一次模型调用（L3，纯读）。
// 提醒到点时，主控（同一份人设 + 同一份工作集）看一眼，决定要不要在模板提醒之外补一句话：
//   SAY  → 补一句（≤40 字），站内通知和系统推送都带上；
//   PASS → 不补，照原模板提醒；
//   FALLBACK（超时/失败/演示模式/输出不合规）→ 照原模板提醒。
// 不管哪种结果，提醒本身都照发：主控只能「多说一句」，不能「不提醒」（提醒漏发比啰嗦一句代价大得多）。
// 门控（代码判，不靠提示词）：只看提醒/例程/到期任务；已作废（删了/改期/完成）的不问；超过 24 小时的不问；每条只问一次。
// 主控只读：不给工具、不写业务数据；8 秒超时。调用由 application/reminderVoice 经内核作业发起。
import { roleComplete } from '../judge/roleModel.js';
import { voicePersona } from '../chat/promptLayers.js';
import { localTimeText } from '../businessDay.js';

export const VOICE_TIMEOUT_MS = 8000;
export const VOICE_MAX_PER_TICK = 3;
export const VOICE_SAY_MAX = 40;
const VOICE_KINDS = new Set(['reminder', 'routine', 'task_due']);
const DAY_MS = 24 * 3600e3;


/** PolicyGate：返回不该问主控的原因；null = 可以问。 */
export function voiceGate(item, nowMs = Date.now()) {
  if (!item || !VOICE_KINDS.has(item.kind)) return 'kind';
  if (item.revokedAt) return 'revoked';
  if (item.voice) return 'already';
  const fireMs = Date.parse(item.fireAt || '');
  if (!Number.isFinite(fireMs)) return 'no_time';
  if (fireMs > nowMs) return 'not_due';
  if (nowMs - fireMs > DAY_MS) return 'stale';
  return null;
}

export const VOICE_INSTRUCTION = '【到点提醒】下面这条提醒刚到点，系统会照原样提醒他（这一条一定会发）。你只决定要不要在提醒后面补一句话。' +
  '只输出 JSON：{"say":"补的一句话，' + VOICE_SAY_MAX + ' 字以内；没什么值得补就留空字符串","why":"一句理由"}。' +
  '补的话只能基于工作集里写了的事（比如他在意的、跟这件事相关的安排）；不改提醒的时间和事情，不写具体钟点，不说你已经帮他做了什么，不编工作集里没有的事。普通提醒没什么可补的就留空。';

const CLAIM_RE = /已经?(帮|替)你|(帮|替)你(已|把)|已经?(取消|改好|改了|完成|建好|订好|发出|约好|买好|记下|交了|办好)/u;
const CLOCK_RE = /\d{1,2}\s*[点:：时]|[一二三四五六七八九十两]+点/u;
const URL_RE = /https?:|www\./iu;

/** 解析主控输出：合规 → {decision:'SAY'|'PASS', say, why}；不合规 → null（调用方走模板）。 */
export function parseVoice(content) {
  const raw = String(content || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  let obj;
  try { obj = JSON.parse(raw); } catch { return null; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const say = typeof obj.say === 'string' ? obj.say.replace(/\s+/g, ' ').trim() : '';
  const why = typeof obj.why === 'string' ? obj.why.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  if (!say) return { decision: 'PASS', say: '', why };
  if (say.length > VOICE_SAY_MAX || CLAIM_RE.test(say) || CLOCK_RE.test(say) || URL_RE.test(say)) return null;
  return { decision: 'SAY', say, why };
}

function voiceMessages(item, workingSetText, actor) {
  const persona = voicePersona(actor);
  const fire = localTimeText(Date.parse(item.fireAt)) || '';
  const user = '提醒：' + String(item.title || item.text || '提醒').slice(0, 60) + (fire ? '（' + fire + ' 到点）' : '') +
    '\n\n' + (workingSetText || '【工作集】无');
  return [{ role: 'system', content: persona + '\n\n' + VOICE_INSTRUCTION }, { role: 'user', content: user }];
}

/** 问一次主控。永不抛；超时/失败/演示模式 → FALLBACK。 */
export async function voiceForNotification(item, { actor, workingSetText = '', complete = roleComplete('chat', process.env, { task: 'proactive' }), timeoutMs = VOICE_TIMEOUT_MS } = {}) {
  const started = Date.now();
  const ctrl = new AbortController();
  let timer = null;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => { ctrl.abort(); resolve({ __timeout: true }); }, timeoutMs); });
  let res;
  try {
    res = await Promise.race([
      Promise.resolve().then(() => complete({ messages: voiceMessages(item, workingSetText, actor), json: true, temperature: 0.3, maxTokens: 200, signal: ctrl.signal, thinking: false })),
      timeout,
    ]);
  } catch { res = { ok: false }; } finally { clearTimeout(timer); }
  const ms = Date.now() - started;
  if (res && res.__timeout) return { decision: 'FALLBACK', reason: 'timeout', say: '', why: '', ms };
  if (!res || res.ok === false) return { decision: 'FALLBACK', reason: 'model_error', say: '', why: '', ms };
  if (res.mocked) return { decision: 'FALLBACK', reason: 'mock', say: '', why: '', ms };
  const parsed = parseVoice(res.content);
  if (!parsed) return { decision: 'FALLBACK', reason: 'invalid', say: '', why: '', ms };
  return { ...parsed, ms };
}
