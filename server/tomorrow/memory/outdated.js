// M1 事实层「新说法换掉旧记忆」（cc 2026-12-08，对齐 Today identityKey/mergeTarget：同一件事只有一个当前值；
// Mem0 UPDATE；Graphiti 失效不删除）。规则槽（memory/slots.js）只认十几个固定类别，认不出的更替——
// 「出差都坐国航」→「公司统一改签东航了」——要靠模型判断。R2 基线：用「记住」写下的旧事实 4/4 仍生效。
// 本模块只放纯函数：挑哪些事实可被取代、拼提示词、解析并校验模型输出。模型调用由 chat/admission 经 modelAccess 发起。
// 提示词文案已集中到 prompts/maintenance.js（文本逐字未改）；这里 re-export 保持既有调用方与测试不变。
import { outdatedPrompt } from '../prompts/maintenance.js';

export { outdatedPrompt };

const MAX_FACTS = 40;

// 可被用户新说法取代的：本人关于自己的、仍生效的全局事实（不含禁忌、否认、夜间推断、助手自己的承诺）
export function replaceableFacts(facts, now = Date.now()) {
  return (Array.isArray(facts) ? facts : []).filter((f) => f && f.factId && typeof f.text === 'string' &&
    ['fact', 'goal', undefined, null].includes(f.type) && (f.scope || 'global') === 'global' && (f.subject || 'self') === 'self' &&
    ['stated', 'confirmed'].includes(f.certainty || 'stated') && f.provenance !== 'nightly_inference' &&
    (f.expiresAt == null || f.expiresAt > now)).slice(-MAX_FACTS);
}

// 问句、太短的话不可能是「情况变了」的陈述，省一次模型调用
export function mightRestate(text) {
  const t = String(text || '').trim();
  if (t.length < 4) return false;
  if (/[?？]\s*$|吗\s*$|呢\s*$/u.test(t)) return false;
  return true;
}

// 每轮最多取代几条：默认不限（0）；TOMORROW_MEMORY_OUTDATED_MAX=正整数 时可限量。
// 旧实现硬编码 3 条（防模型一次清空），真机实测 PF-04：用户说「我不喝美式了，改喝拿铁」时，
// 3 条测试事实被取代、真正生效的美式事实仍在，回复却像全部翻篇。安全性不靠这个数字兜：
// 清单只含 replaceableFacts 的最近 40 条、只接受提示词里存在的编号并逐条去重，模型无法凭空造事实。
export const OUTDATED_MAX_ENV = 'TOMORROW_MEMORY_OUTDATED_MAX';
export function outdatedMaxOf(env = process.env) {
  const raw = env ? env[OUTDATED_MAX_ENV] : undefined;
  if (raw === undefined || raw === null || raw === '') return 0;
  const limit = Number(raw);
  return Number.isSafeInteger(limit) && limit > 0 ? limit : 0;
}

// 只接受清单里存在的编号；默认不截断（max=0），max>0 时按可配上限截断（防一次清空由部署方选择）。
export function parseOutdated(value, facts, { max = 0 } = {}) {
  const rows = value && Array.isArray(value.outdated) ? value.outdated : [];
  const limit = Number.isSafeInteger(max) && max > 0 ? max : 0;
  const out = [];
  for (const r of rows) {
    const m = r && typeof r.id === 'string' ? r.id.trim().match(/^m(\d{1,3})$/) : null;
    const f = m ? facts[Number(m[1]) - 1] : null;
    if (f && !out.some((x) => x.factId === f.factId)) out.push({ factId: f.factId, reason: typeof r.reason === 'string' ? r.reason.slice(0, 200) : '' });
    if (limit && out.length >= limit) break;
  }
  return out;
}
