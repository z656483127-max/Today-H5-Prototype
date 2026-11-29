import { NextResponse } from 'next/server';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { estimateRun, costTable, defaultChainSteps, COST_OPS, COST_RULE } from '@/server/tomorrow/costModel';

export const dynamic = 'force-dynamic';

// B4 #64 成本模型端点（规则版预算，只读）：
// GET readForOwner：单操作预算常量表（env 可覆盖）+ 默认演示链（plan→confirm→chat）汇总；
//   可选 ?steps=plan,chat 指定步骤汇总；非法操作 400。
//   标注「预算模型·非实际计费」：不代表真实价格/账单；voice-asr/voice-tts 只估时间预算。
export function GET(request) {
  return readForOwner(request, () => {
    let steps = null;
    try {
      const url = new URL(request.url);
      const raw = url.searchParams.get('steps');
      if (raw !== null) {
        steps = raw.split(',').map((s) => s.trim()).filter(Boolean);
        if (!steps.length) return NextResponse.json(errorBody('demo.invalid_input', 'steps 不能为空（支持 ' + COST_OPS.join('/') + '）'), { status: 400 });
      }
    } catch {
      steps = null;
    }
    const tableRes = costTable();
    const def = estimateRun({ steps: defaultChainSteps() });
    if (!def.ok) return NextResponse.json(errorBody(def.error.code, def.error.message), { status: 400 });
    const estimate = estimateRun({ steps: steps || defaultChainSteps() });
    if (!estimate.ok) return NextResponse.json(errorBody(estimate.error.code, estimate.error.message), { status: 400 });
    return {
      object: 'cost',
      mode: 'budget',
      rule: COST_RULE,
      ops: COST_OPS.slice(),
      table: tableRes.table,
      envOverrides: tableRes.overrides,
      warnings: tableRes.warnings,
      defaultChain: { steps: defaultChainSteps(), totals: def.totals, byOp: def.byOp },
      requestedSteps: steps,
      estimate: { steps: estimate.steps, byOp: estimate.byOp, totals: estimate.totals },
      note: '预算模型·非实际计费：常量来自规则版档位（非实测、非账单）；voice-asr/voice-tts 只估时间预算；env 覆盖前缀 TOMORROW_COST_<OP>_IN_TOKENS / _OUT_TOKENS / _TIME_MS',
      l4: { supported: false, attempted: false, note: '成本模型只做预算估计，不接入真实计费/不替用户决策' },
    };
  });
}
