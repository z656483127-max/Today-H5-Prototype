// 信息源注册表（采集刀 · collect/facts）：按注册顺序调用所有 enabled 源；单源失败只记录不抛。
// 新增源 = 新文件 + 在 SOURCES 加一行，生成侧零改动。Fact 形状见 DSH 任务卡第一节。
import conversation from './conversation.js';

export const SOURCES = [conversation];
const MAX_TEXT = 2000;

export function normalizeFact(f, sourceName) {
  if (!f || typeof f.id !== 'string' || !f.id || typeof f.text !== 'string' || !f.text.trim()) return null;
  const at = f.occurredAt && Number.isFinite(Date.parse(f.occurredAt)) ? new Date(Date.parse(f.occurredAt)).toISOString() : null;
  return { id: f.id, source: sourceName, kind: String(f.kind || sourceName), text: f.text.trim().slice(0, MAX_TEXT), occurredAt: at, ref: f.ref ?? null, meta: f.meta ?? {} };
}

/** @returns {Promise<{facts:any[], sourceRuns:{name,ok,count,error?,ms}[]}>} */
export async function collectFacts({ actor, now = new Date(), env = process.env, limit = 60, sources = SOURCES } = {}) {
  const facts = []; const sourceRuns = []; const seen = new Set();
  for (const s of sources) {
    let on = false; try { on = !!s.enabled(env); } catch {}
    if (!on) continue;
    const t0 = Date.now();
    try {
      const got = await s.collect({ actor, now, limit, env });
      let count = 0;
      for (const raw of Array.isArray(got) ? got : []) {
        const f = normalizeFact(raw, s.name);
        if (f && !seen.has(f.id)) { seen.add(f.id); facts.push(f); count++; }
      }
      sourceRuns.push({ name: s.name, ok: true, count, ms: Date.now() - t0 });
    } catch (e) {
      sourceRuns.push({ name: s.name, ok: false, count: 0, error: String(e?.code || e?.message || e).slice(0, 200), ms: Date.now() - t0 });
    }
  }
  facts.sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')));
  return { facts: facts.slice(0, limit), sourceRuns };
}
