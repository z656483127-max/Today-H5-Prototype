// 他能直接看到、直接改的几个开关（cc 2026-12-10）【L4 应用层门面】：「这次聊天不记」（按会话）、打扰预算（看档位 / 恢复正常）
import { noMemoryConversations, setNoMemory } from '../noMemoryStore.js';
import { setOwnerFlags } from '../ownerFlags.js';
import { interruptBudgetFor } from '../readModels/pushInputs.js';

export const listNoMemory = (actor) => noMemoryConversations(actor);
export const toggleNoMemory = (actor, conversationId, on) => setNoMemory(actor, conversationId, on);
export const readInterruptBudget = (actor) => interruptBudgetFor(actor);
export const resetInterruptBudget = (actor) => setOwnerFlags(actor, { interruptResetAt: new Date().toISOString() });
