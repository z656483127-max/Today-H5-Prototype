// TCK 信息源：voiceNotes —— 语音速记（voice-notes.json 只读投影）【L4 采集刀 · ⑦ 今天卡片补信息源】。
// 默认关：TCK_SOURCE_VOICENOTES=1 才进采集（注册表 sourcesFor 过滤 + enabled 同口径双保险）；
// 关 = 不读（记 skipped 运行），与既有 3 源口径逐字一致。
// 读失败抛错：注册表统一捕获 → 记 sourceRuns（ok:false），不拖垮整体采集。
// 数据来源：server/tomorrow/voiceNotes.js 的 listVoiceNotes（readVoiceNotes 读口，损坏 fail-closed）。
import { listVoiceNotes } from '../../tomorrow/voiceNotes.js';
import { sourceFlag } from './contract.mjs';

export const VOICE_NOTES_SOURCE = 'voiceNotes';
export const VOICE_NOTES_FLAG = sourceFlag(VOICE_NOTES_SOURCE);
export const FACT_TEXT_MAX = 2000;

function occurredAtOf(note, now) {
  if (Number.isFinite(note.at)) return new Date(note.at).toISOString();
  if (typeof note.at === 'string' && Number.isFinite(Date.parse(note.at))) return note.at;
  return now instanceof Date ? now.toISOString() : new Date().toISOString();
}

export default {
  name: VOICE_NOTES_SOURCE,
  enabled: (env = process.env) => env[VOICE_NOTES_FLAG] === '1',
  async collect({ actor, now = new Date(), limit = 50, env = process.env, stores } = {}) {
    const target = Number.isSafeInteger(limit) && limit > 0 ? limit : 50;
    const read = stores?.voiceNotes?.list
      ? stores.voiceNotes.list({ actor, limit: target })
      : listVoiceNotes({ actor, limit: target, env });
    if (!read || read.ok !== true || !Array.isArray(read.items)) throw new Error('语音速记存储不可读');
    return read.items
      .filter((note) => note && typeof note.text === 'string' && note.text.trim())
      .slice(0, target)
      .map((note) => ({
        id: 'voice:' + note.id,
        source: VOICE_NOTES_SOURCE,
        kind: 'message',
        text: String(note.text).slice(0, FACT_TEXT_MAX),
        occurredAt: occurredAtOf(note, now),
        ref: { voiceNoteId: note.id },
        meta: { source: note.source ?? null },
      }));
  },
};
