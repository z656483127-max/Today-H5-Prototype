import { NextResponse } from 'next/server';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { store } from '@/server/store';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { detectRisks, RISK_RULE, RISK_CONFIDENCE, RISK_DEFAULTS, RISK_MODEL_PATH_ENABLED, RISK_MODEL_DISABLED_REASON, L4_SUPPORTED } from '@/server/tomorrow/riskL3';

export const dynamic = 'force-dynamic';

// B3 #54 预判 L3 风险预警端点（规则版，只读，非 user_state）：
// GET readForOwner：硬触发规则（miss_due/stale_pending/unknown_outcome/overload）→ 风险清单；
//   每条 warning 必须有 evidence（可追溯）、advisory 恒 null（只给依据不给结论）、含「你怎么看？」；
//   L4 替他决策永不做（响应级 l4.supported=false；warning 内不出现任何 L4/结论字段）。
export function GET(request) {
  return readForOwner(request, (actor) => {
    const tasks = store.tasks.list({ limit: 500 }).filter((t) => t && t.taskType === 'plan');
    const taskStates = defaultFeedbackStore().listTaskStates({ actor });
    const detected = detectRisks({ tasks, taskStates });
    if (!detected.ok) {
      return NextResponse.json(errorBody(detected.error.code, detected.error.message), { status: 400 });
    }
    return {
      object: 'riskWatch',
      mode: 'rule',
      rule: RISK_RULE,
      model: { path: 'rule', enabled: RISK_MODEL_PATH_ENABLED, reason: RISK_MODEL_DISABLED_REASON },
      advisoryPolicy: detected.advisoryPolicy,
      confidence: RISK_CONFIDENCE,
      defaults: { ...RISK_DEFAULTS },
      warnings: detected.warnings,
      counts: detected.counts,
      empty: detected.warnings.length === 0,
      l4: { supported: L4_SUPPORTED, attempted: false, note: 'L4 替他决策永不做（B1:496/1433/1445）' },
      now: detected.now,
    };
  });
}
