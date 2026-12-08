import { withBrake } from '../brake.js';
import { entryDeliverySignals } from '../readModels/notificationHold.js';

// A pure preflight check for a notification. It must also work before an owner store is initialized.
export function screenEntry({ entry, rules = [], scene = 'work', hour = null, now = Date.now } = {}) {
  const { suppression: supp, timing } = entryDeliverySignals({ entry, rules, scene, hour, now });
  if (supp.blocked) {
    return withBrake(entry.taskId, { blocked: true, hold: true, code: 'suppressed', reason: '屏蔽链：' + (supp.reason || '命中') + '（可撤回）', suppression: supp });
  }
  if (timing.decision === 'not_now') {
    return withBrake(entry.taskId, { blocked: true, hold: true, code: 'not_now', reason: timing.reason + '（时机不行不推）', timing });
  }
  return { blocked: false, hold: false, code: 'eligible', reason: timing.reason, timing };
}
