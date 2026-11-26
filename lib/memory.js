import { complete } from './llm.js';
import { memoryExtractionPrompt } from './prompts.js';
import { addMemory } from './store.js';

/** 从一条用户消息里抽取记忆（异步、失败静默） */
export async function extractMemories(store, text) {
  if (!text || text.length < 4) return [];
  try {
    const res = await complete({
      messages: [
        { role: 'system', content: memoryExtractionPrompt() },
        { role: 'user', content: text },
      ],
      json: true,
      temperature: 0.1,
    });
    const obj = JSON.parse(res.content.replace(/```json|```/g, '').trim());
    const out = [];
    for (const m of (obj.memories || []).slice(0, 2)) {
      if (!m?.content) continue;
      const saved = addMemory(store, { content: String(m.content).slice(0, 160), domain: m.domain || 'life', kind: m.kind || 'fact' });
      if (saved) out.push(saved);
    }
    return out;
  } catch {
    return [];
  }
}

/** 简易启发式兜底：像"我住在…/我是…/我喜欢…"这类直接记 */
export function heuristicExtract(store, text) {
  const m = text.match(/(我(?:住在|在|是|喜欢|习惯|每天|一般)[^，。！？\n]{2,40})/);
  if (!m) return null;
  return addMemory(store, { content: m[1], domain: 'life', kind: 'preference', confidence: 0.6 });
}
