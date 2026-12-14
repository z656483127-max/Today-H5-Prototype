import {setMemoryMode,refreshMemory} from '../readModels/memoryCommands.js';
import { authnEnabled } from '../authn/config.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { createMemoryStore, erasureFingerprint } from '../memory.js';
import { createMessageStore } from '../messageStore.js';
import { erasedBy } from '../memory/episodes.js';
import { deleteMemory, projectWrittenFact, saveSubmittedFact } from '../../store/memoryFacts.js';
import { retireChatTurnEvents } from '../../store/eventCommands.js';

import {requireMemoryEdit} from '../readModels/memoryAuthorization.js';
export {requireMemoryEdit};

// Keep the owner and the fact store bound across validation, CAS and projection.
export function ownerMemory(actor) {
  const store = createMemoryStore();

  const authorize=()=>requireMemoryEdit(actor);
  function update(id, body, command) {
    const denied=authorize();if(denied)return denied;
    const old = store.get(actor,id);
    if (!old.ok) return old;
    if (old.fact.version !== body.version) return {ok:false,object:'error',code:'conflict',message:'fact changed; reload'};
    // R7.1 V2 live 发现：UI 的“更正/设禁忌/恢复”走 legacy PATCH（无 mode）→ 此 update→store.save 重建 fact 时
    // 会丢掉写侧投影的 workRefs。save 后按原真实引用幂等补回（不造新引用；与 memoryTaboo.patchFact 同口径）。
    const oldRefs = Array.isArray(old.fact.workRefs) ? old.fact.workRefs : [];
    const result = command();
    if (result && result.ok && oldRefs.length && typeof store.addWorkRefs === 'function') {
      for (const ref of oldRefs) {
        if (!ref || (ref.type !== 'task' && ref.type !== 'artifact') || !ref.id) continue;
        try { store.addWorkRefs(actor, [old.fact.factId], { type: ref.type, id: ref.id, ...(ref.basis ? { basis: ref.basis } : {}) }); } catch { /* 正文更正优先 */ }
      }
    }
    return result.ok ? projectWrittenFact(store,actor,result,old.fact) : result;
  }

  return {
    setMode: (id,body) => setMemoryMode(store,actor,id,body),
    // 真删（记忆页「删除」）。withRaw = 用户勾了「同时删除聊天里相关的原话」（默认不勾：聊天记录保留，
    // 只靠删除指纹让情景记忆不再捞回）。匹配原话用与删除指纹同一把尺子（erasedBy），挡住的和删掉的是同一批。
    clear: (id, { withRaw = false } = {}) => {
      const denied = authorize(); if (denied) return denied;
      const before = withRaw ? store.get(actor, id) : null;
      const removed = deleteMemory(store, actor, id, { force: true });
      if (!removed.ok || !withRaw) return removed;
      const grams = before && before.ok ? erasureFingerprint(before.fact.text) : [];
      if (grams.length < 2) return { ...removed, raw: { redacted: 0, texts: [] } };
      const r = createMessageStore().redactUserUtterances({ actor, matches: (text) => erasedBy(text, [grams]) });
      // P0-1 配套：勾了「同时删除原话」→ 事件层同一轮的 chat/voice 原文也墓碑（按轮 id 确定性删除）。
      let retiredEvents = 0;
      try {
        for (const hit of (r.ok ? r.redacted || [] : [])) {
          const retired = retireChatTurnEvents({ actor, conversationId: hit.conversationId, messageId: hit.id });
          if (retired.ok) retiredEvents += retired.removed.length;
        }
      } catch { /* 事件墓碑失败不影响原话删除主链 */ }
      // 记忆已删、原话没删成：如实告诉调用方（不回滚记忆删除——用户的删除意图优先，原话可重试）
      return r.ok ? { ...removed, raw: { redacted: r.redacted.length, texts: r.texts, retiredEvents } }
        : { ...removed, raw: { ok: false, code: r.code, message: '记忆已删除，但聊天原话没删成，请重试' } };
    },
    refresh: (id,body) => refreshMemory(store,actor,id,body),
    acceptsTask: id => !(authnEnabled() && id && !storeForOwner(actor).tasks.get(id)),
    get: id => store.get(actor,id),
    list: query => store.list({actor,...query}),
    getMemoryHistory: id => store.getMemoryHistory({actor,factId:id}),
    save: (id,body,project) => authorize()||saveSubmittedFact(store,actor,body,{id,project}),
    correct: (id,body) => update(id,body,() => store.save(actor,{...body,factId:id})),
    insertIntoMemory: (id,body) => update(id,body,() => store.insertIntoMemory({
      actor,factId:id,text:body.text,position:body.position,version:body.version,
    })),
    renameMemory: (id,body) => update(id,body,() => store.renameMemory({
      actor,factId:id,title:body.title,version:body.version,
    })),
    // M1 配套：记忆页「已过时」与「还是旧的对」
    listSuperseded: () => store.listSuperseded(actor),
    restoreSuperseded: id => authorize() || store.restoreSuperseded(actor, id),
    remove: (id,body) => authorize()||deleteMemory(store,actor,id,{version:body.version}),
  };
}
