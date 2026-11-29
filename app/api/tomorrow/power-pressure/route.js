import { readForOwner } from '@/server/tomorrow/ownerRead';
import { createProfileStore } from '@/server/tomorrow/personProfile';
import { powerPressureOf } from '@/server/tomorrow/powerPressure';

export const dynamic = 'force-dynamic';

// B3 #41 权力-鼓励-压力八格端点：GET 自述映射（readForOwner）。
// 仅 L0 用户自述 → 八格标注；推断路径未接入（llmImplemented:false），空态/不完整自述 cell=null 并注明。
// B3 批3 契约映射：Muse 模块 5 → {cells:[{key,power,encouragement,pressure,label,active,note}]}。
// 八格组合名是定义性枚举（非编造）；cell=null（无自述/推断未接）→ cells:[]（fail-closed 空态）。
const AXIS_KEYS = { power: 'power', encouragement: 'encouragement', pressure: 'pressure' };
function museCells(r) {
  if (!r || !r.cell || !r.cell.label) return [];
  const lv = { '高': 'high', '低': 'low' };
  const active = String(r.cell.label || '');
  const combos = [];
  for (const p of ['高', '低']) for (const e of ['高', '低']) for (const pr of ['高', '低']) {
    const label = p + '权力 · ' + e + '鼓励 · ' + pr + '压力';
    combos.push({
      key: (p === '高' ? 'h' : 'l') + (e === '高' ? 'h' : 'l') + (pr === '高' ? 'h' : 'l'),
      power: lv[p], encouragement: lv[e], pressure: lv[pr],
      label,
      active: label === active,
      note: label === active ? (r.cell.basis || '') : '',
    });
  }
  return combos;
}

export async function GET(request) {
  return readForOwner(request, (actor) => {
    const s = createProfileStore().get(actor);
    const cause = (s.selfStatements && s.selfStatements.cause) || {};
    const r = powerPressureOf({ cause });
    return { ...r, muse: { cells: museCells(r) } };
  });
}
