// 导出补全（cc 2026-12-10，数据地图 docs/plan/DATA-MAP-20261210.md）【L4】：
// 原导出缺了几样他自己的数据——人格设定、问答卡里他的回答、日历、例程、语音笔记、他给回复/卡片的反馈（原因与评论）、他设的「别再提」。
// 读不了就整份导出失败（fail-closed，与其它域一致：不静默给空）。
import fs from 'node:fs';
import { storeForOwner } from '../authn/ownerStore.js';
import { getPersona } from '../persona.js';
import { asksStorePath } from '../askStore.js';
import { createCalendarStore } from '../calendarStore.js';
import { createRoutineStore } from '../routines/store.js';
import { readVoiceNotes, resolveVoiceNotesPath } from '../voiceNoteStore.js';
import { defaultFeedbackStore } from '../feedback.js';
import { suppressionRulesFor } from '../readModels/pushInputs.js';

const failed = (code) => { throw Object.assign(new Error(code), { code }); };
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));

export function exportExtrasFor(actor, { env = process.env } = {}) {
  // 人格设定
  let persona = null;
  try { const p = getPersona(storeForOwner(actor), actor); persona = p && p.ok ? p.persona || null : null; } catch { failed('persona.storage_error'); }
  // 问答卡：他被问的问题和他的回答（全对话）
  let asks = [];
  try {
    const file = asksStorePath(env);
    if (fs.existsSync(file)) {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      asks = (Array.isArray(s.asks) ? s.asks : []).filter((x) => x && x.actor === actor)
        .map((x) => pick(x, ['askId', 'conversationId', 'status', 'questions', 'answers', 'createdAt', 'answeredAt']));
    }
  } catch { failed('asks.storage_error'); }
  // 日历 / 例程 / 语音笔记
  let calendar = [], routines = [], voiceNotes = [];
  try { const r = createCalendarStore().list({ actor }); calendar = Array.isArray(r) ? r : (r && r.items) || []; } catch { failed('calendar.storage_error'); }
  try { const r = createRoutineStore().list({ ownerId: actor }); routines = Array.isArray(r) ? r : (r && r.items) || []; } catch { failed('routines.storage_error'); }
  try { const r = readVoiceNotes({ actor, filePath: resolveVoiceNotesPath(env) }, 1000); if (!r.ok) failed('voice_notes.storage_error'); voiceNotes = r.items; } catch (e) { if (e && e.code) throw e; failed('voice_notes.storage_error'); }
  // 反馈：他点的有帮助/不对（原因、补充的话）、表情、卡片不想看
  let feedback = [];
  try {
    feedback = (defaultFeedbackStore().listFeedback({ actor }) || [])
      .map((f) => pick(f, ['feedbackId', 'kind', 'rating', 'reasons', 'comment', 'emoji', 'msgId', 'taskId', 'theme', 'createdAt']));
  } catch { failed('feedback.storage_error'); }
  // 他设的「别再提」/屏蔽规则（含已撤销，标状态）
  let suppression = [];
  try { suppression = suppressionRulesFor(actor); } catch { failed('suppression.storage_error'); }
  return { persona, asks, calendar, routines, voiceNotes, feedback, suppression };
}
