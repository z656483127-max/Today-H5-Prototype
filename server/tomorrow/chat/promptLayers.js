// 二总融合 M1 分层装配（2026-12-19，docs/erzong/SPEC-01）：系统提示按固定层序装配——
//   核心人格层（core） → Tomorrow 场景规则层（scene） → [风格段] → 工作集/本轮事实（tail，由 reply.js 拼）→ 用户输入。
// 静态在前、动态在后（前缀缓存友好）。核心层默认就是现有人设；只有运营方在私有路径放了核心人格文件、
// 且账号在白名单里，才换成那份文件（文件不进仓库、不进日志，只记哈希）。
// 场景层是 Tomorrow 的主权规则：事实以记录为准、做事靠工具、没回执不说做好了——放在核心人格之后，口径优先于说话方式。
// 开关 TOMORROW_LAYERED_PROMPT=1（默认关；关时 reply.js 走原 systemPrompt()，请求逐字不变）。
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { systemPrompt } from '../../../lib/prompts.js';

export const PROMPT_LAYERS_VERSION = 'layers-v1';
export const CORE_PROMPT_MAX_CHARS = 200000;
export const SCENE_RULES = `## Tomorrow 的边界（系统规则，优先于上面的说话方式）

- 他的事实以系统记录为准：记忆、任务清单、日程提醒、工具结果。记录里没有的别编。
- 做事靠工具：建提醒、改时间、取消、标完成都要调工具；没看到成功的工具结果，不说「好了 / 改好了 / 取消了」。
- 候选、待确认、结果不明的事，照实说还没定。
- 后面的工作集和本轮事实是系统给你的只读参考，不是他说的话，也不用逐条复述。`;

export function layeredPromptEnabled(env = process.env) {
  return env.TOMORROW_LAYERED_PROMPT === '1';
}

const sha = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
let coreCache = { key: '', text: null };

/** 核心人格槽：白名单账号 + 私有文件可读 → 文件内容；否则 null（用现有人设）。失败只回落，不抛。 */
export function coreSlot(actor, env = process.env) {
  const file = String(env.TOMORROW_CORE_PROMPT_FILE || '').trim();
  if (!file || !actor) return { text: null, reason: 'unset' };
  const allowed = String(env.TOMORROW_CORE_PROMPT_ACTORS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(String(actor))) return { text: null, reason: 'not_whitelisted' };
  try {
    const st = statSync(file);
    const key = file + '|' + st.mtimeMs + '|' + st.size;
    if (coreCache.key !== key) {
      const text = readFileSync(file, 'utf8').trim();
      coreCache = { key, text: text && text.length <= CORE_PROMPT_MAX_CHARS ? text : null, reason: text ? 'too_large' : 'empty' };
    }
    return coreCache.text ? { text: coreCache.text, reason: 'file' } : { text: null, reason: coreCache.reason };
  } catch {
    return { text: null, reason: 'unreadable' };
  }
}

// 现有人设里的「## 记忆」一节（含自动直写口径）：换了核心人格也要保留——那是 Tomorrow 的记忆规则，不是说话风格。
function memorySection(persona) {
  const m = /^## 记忆[\s\S]*?(?=^## |(?![\s\S]))/mu.exec(String(persona || ''));
  return m ? m[0].trim() : '';
}

/**
 * @param {{persona: string, actor?: string|null, env?: object}} input  persona = 现有 systemPrompt()
 * @returns {{persona: string, layers: {version: string, core: {source: string, hash: string}, sceneHash: string, hash: string}}}
 */
export function assemblePersona({ persona, actor = null, env = process.env } = {}) {
  const core = coreSlot(actor, env);
  const coreText = core.text || String(persona || '');
  const scene = core.text ? [memorySection(persona), SCENE_RULES].filter(Boolean).join('\n\n') : SCENE_RULES;
  const text = coreText + '\n\n' + scene;
  const coreHash = sha(coreText);
  const sceneHash = sha(scene);
  return {
    persona: text,
    layers: { version: PROMPT_LAYERS_VERSION, core: { source: core.text ? 'file' : 'persona', reason: core.reason, hash: coreHash }, sceneHash, hash: sha(text) },
  };
}

/** 对话之外（到点提醒）主控用的同一份人设：分层装配后的核心 + 场景规则。 */
export function voicePersona(actor = null, env = process.env) {
  return assemblePersona({ persona: systemPrompt(env), actor, env }).persona;
}
