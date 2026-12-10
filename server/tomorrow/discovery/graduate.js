import {requireMemoryEdit} from '../readModels/memoryAuthorization.js';
// 照见候选「毕业闭环」期三：毕业候选 + 更正候选记忆。
// graduateCandidate：store.decideCandidate(graduate) → 把「照见候选：<candidateId>」的 inferred 记忆更正为 confirmed。
// 红线：候选是推断，不自动写新记忆——只更正已有的候选记忆；仅当 PATCH 拿不到旧版（not_found/conflict）时才退而
//       新建同文本 confirmed（优先走更正）；失败一律返回 ok:false，不抛。
// 取库约定（沿用 candidateStore，本文件不直接开库）：sqlite 文件 = DATA_DIR/app.sqlite，
//   DATA_DIR = process.env.STORE_DATA_DIR || path.join(process.cwd(),'data')；
//   db = globalThis.__todaySqlite 或 process.getBuiltinModule('node:sqlite').DatabaseSync。
import { createMemoryStore } from '../memory.js';
import { decideCandidate } from './candidateStore.js';

const CANDIDATE_MEMORY_PREFIX = '照见候选：';
const SOURCE_GRADUATE = '照见 · 毕业闭环';

// 纯函数：把 facts 里 text === '照见候选：'+candidateId 且 certainty==='inferred' 的候选记忆升为 confirmed。
// 审核修正（E-3）：升全部匹配的候选记忆（不只第一条）；未命中/已 confirmed 原样返回传入数组（同一引用）。
export function upgradeCandidateMemory(facts, candidateId) {
  const list = Array.isArray(facts) ? facts : [];
  const target = CANDIDATE_MEMORY_PREFIX + String(candidateId);
  let changed = false;
  const out = list.map((f) => {
    if (f && f.text === target && f.certainty === 'inferred') {
      changed = true;
      return { ...f, certainty: 'confirmed' };
    }
    return f;
  });
  return changed ? out : facts;
}

// 毕业闭环：先落库 graduate，再更正该候选的记忆（inferred → confirmed）。
// store 可注入（测试用）；缺省用 candidateStore.decideCandidate。
export function graduateCandidate({ actor, candidateId, store } = {}) {
  if (!actor || !candidateId) return { ok: false, error: 'invalid input' };
  const denied=requireMemoryEdit(actor);if(denied)return denied;
  try {
    const decide = store && typeof store.decideCandidate === 'function' ? store.decideCandidate : decideCandidate;
    const decided = decide({ actor, candidateId, decision: 'graduate' });
    if (!decided?.ok) return decided || { ok: false, code: 'store.unavailable', error: 'graduate failed' };

    // 查 actor 的 global 记忆（只认 type=fact），用纯函数找出「照见候选：<candidateId>」且 inferred 的那条 → confirmed
    const corrected = [];
    const memory = createMemoryStore();
    const listed = memory.list({ actor, scope: 'global' });
    const facts = (listed && listed.ok ? listed.items : []).filter((f) => ['fact', 'goal', undefined, null].includes(f.type));
    const next = upgradeCandidateMemory(facts, candidateId);
    for (let i = 0; i < facts.length; i++) {
      if (next !== facts && next[i] !== facts[i]) {
        const prev = facts[i];
        const want = next[i];
        // PATCH 语义：优先更正（传 factId 与 version）
        const patch = memory.save(actor, {
          factId: prev.factId,
          version: prev.version,
          text: want.text,
          scope: 'global',
          certainty: 'confirmed',
          source: prev.source,
        });
        if (patch.ok) {
          corrected.push(patch.fact.factId);
        } else {
          // 拿不到旧版（not_found / conflict）→ 退而新建同文本 confirmed（best-effort，仍不抛）
          const created = memory.save(actor, { text: want.text, scope: 'global', certainty: 'confirmed', source: SOURCE_GRADUATE });
          // 审核修正（E-1）：duplicate 说明已存在同文本仍 inferred 的记忆——再对它 PATCH 更正，如实上报
          if (created.ok && created.duplicate && created.fact) {
            const again = memory.save(actor, { factId: created.fact.factId, version: created.fact.version, text: want.text, scope: 'global', certainty: 'confirmed', source: prev.source });
            if (again.ok) corrected.push(again.fact.factId);
          } else if (created.ok) {
            corrected.push(created.fact.factId);
          }
        }
      }
    }

    // 审核修正（E-2）：memoryCorrected 区分「更正成功」与「无候选记忆/更正失败」
    return { ok: true, candidateId, graduated: true, confirmedFactId: corrected[0] || '', correctedFactIds: corrected, memoryCorrected: corrected.length > 0 };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}
