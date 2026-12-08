import { ownerSession } from '@/server/tomorrow/ownerRead';
// 调度内核（AGENT-ROLES §6.3）：打开页面即调模型的洞察是 content.insight 作业（即时车道：预算闸/超时/审计；不过闸或超时 → 照旧回落规则）
import { runJob } from '@/server/tomorrow/kernel/scheduler';
import { createProfileStore, powerPressureOf, ppProfile } from '@/server/tomorrow/application/powerPressure';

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
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  let s;
  try {
    s = createProfileStore().get(session.actor);
  } catch {
    return Response.json({ object: 'error', code: 'store.unavailable', message: '档案读取失败，请稍后重试' }, { status: 503, headers: session.headers });
  }
  const cause = (s.selfStatements && s.selfStatements.cause) || {};
  const r = powerPressureOf({ cause });
  // 模型路径（自述优先：有自述走自述；无自述且 POWER_PRESSURE_MODEL=1 → 推断，失败回落规则基线）
  let modelCells = [];
  let modelMode = 'rule';
  if (process.env.POWER_PRESSURE_MODEL === '1' && (!r || !r.cell)) {
    const memText = ((s && s.observations) || []).map((o) => (o && Array.isArray(o.signals) ? o.signals.join(' ') : '')).filter(Boolean).join(' ').slice(0, 4000);
    const mp = await runJob('content.insight', { actor: session.actor, trigger: 'power-pressure', timeoutMs: 90e3 }, () => ppProfile({ memories: [], text: memText }));
    if (mp && mp.ok) {
      modelMode = mp.mode;
      if (mp.cells && mp.cells.length) modelCells = mp.cells;
      if (mp.llmImplemented) r.llmImplemented = true;
    }
  }
  return Response.json({ ...r, muse: { cells: museCells(r) }, modelCells, modelMode }, { headers: session.headers });
}
