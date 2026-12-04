import { createHash } from 'node:crypto';
import { store, storeBackend } from '../../store/index.js';
import { authnEnabled } from './index.js';

export function ownedOperationId(actor, operationId) {
  if (!authnEnabled() || typeof operationId !== 'string' || !operationId.trim() || operationId.length > 128 || operationId.includes('\0')) return operationId;
  if (/^(?:op|plan)-[a-f0-9]{64}$/.test(operationId) && store.runs.getByOperation(operationId, actor)) {
    return operationId;
  }
  return 'op-' + createHash('sha256').update(JSON.stringify([actor, operationId])).digest('hex');
}

// Route callers bind the verified actor once. Every list filters before LIMIT.
export function storeForOwner(actor) {
  if (!authnEnabled()) return store;
  if (!actor || storeBackend !== 'sqlite') throw new Error('Owner store unavailable');
  return {
    managementPreferences: {read: () => store.managementPreferences.read(actor), compareAndSet: input => store.managementPreferences.compareAndSet({...input,actor})},
    tasks: {
      ...store.tasks,
      create: (input) => store.tasks.create({ ...input, ownerId: actor }),
      get: (id) => store.tasks.get(id, actor),
      list: (options) => store.tasks.list({ ...options, ownerId: actor }),
      update: (id, patch) => store.tasks.update(id, patch, actor),
      remove: (id) => store.tasks.remove(id, actor),
      claimQueued: (input) => store.tasks.claimQueued({ ...input, ownerId: actor }),
    },
    runs: {
      ...store.runs,
      create: (input) => store.runs.create({ ...input, actor, ownerId: actor }),
      get: (id) => store.runs.get(id, actor),
      getByOperation: (id) => store.runs.getByOperation(id, actor),
      listRecent: (limit) => store.runs.listRecent(limit, actor),
      claimDraft: (input) => store.runs.claimDraft({ ...input, ownerId: actor }),
    },
    explicitPrefs: {
      get: (id) => store.ownerPrefs.get(id, actor),
      listByOwner: () => store.ownerPrefs.listByOwner(actor),
      create: (input) => store.ownerPrefs.create({ ...input, ownerId: actor }),
      updateText: (input) => store.ownerPrefs.updateText({ ...input, ownerId: actor }),
      remove: (input) => store.ownerPrefs.remove({ ...input, ownerId: actor }),
    },
  };
}
