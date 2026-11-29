import { readForOwner } from '@/server/tomorrow/ownerRead';
import { createProfileStore } from '@/server/tomorrow/personProfile';
import { powerPressureOf } from '@/server/tomorrow/powerPressure';

export const dynamic = 'force-dynamic';

// B3 #41 权力-鼓励-压力八格端点：GET 自述映射（readForOwner）。
// 仅 L0 用户自述 → 八格标注；推断路径未接入（llmImplemented:false），空态/不完整自述 cell=null 并注明。
export async function GET(request) {
  return readForOwner(request, (actor) => {
    const s = createProfileStore().get(actor);
    const cause = (s.selfStatements && s.selfStatements.cause) || {};
    return powerPressureOf({ cause });
  });
}
