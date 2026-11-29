import { NextResponse } from 'next/server';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { store } from '@/server/store';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { inferPatterns, PATTERN_CONFIDENCE, PATTERN_MIN_OBSERVATIONS, PATTERN_MODEL_PATH_ENABLED, PATTERN_MODEL_DISABLED_REASON, PATTERN_RULE } from '@/server/tomorrow/patternL2';

export const dynamic = 'force-dynamic';

// B3 #53 预判 L2 模式识别端点（规则版，只读，非 user_state）：
// GET readForOwner：由已保存 plan 任务的主题×时段序列做共现（同主题+同时段≥3 次）→ 低置信模式清单；
//   只陈述「你通常在 X 时段处理 Y」，不加建议/不给结论；真实模型路径默认禁用（不静默 mock）。
export function GET(request) {
  return readForOwner(request, () => {
    const tasks = store.tasks.list({ limit: 500 }).filter((t) => t && t.taskType === 'plan' && t.result);
    const inferred = inferPatterns({ tasks });
    if (!inferred.ok) {
      return NextResponse.json(errorBody(inferred.error.code, inferred.error.message), { status: 400 });
    }
    return {
      object: 'patterns',
      mode: 'rule',
      rule: PATTERN_RULE,
      model: { path: 'rule', enabled: PATTERN_MODEL_PATH_ENABLED, reason: PATTERN_MODEL_DISABLED_REASON },
      confidencePolicy: '固定 low：样本≥' + PATTERN_MIN_OBSERVATIONS + ' 的共现只作为模式记录，不推断动机、不给建议',
      confidence: PATTERN_CONFIDENCE,
      threshold: inferred.threshold,
      patterns: inferred.patterns,
      counts: inferred.counts,
      empty: inferred.patterns.length === 0,
      l4: { supported: false, attempted: false, note: 'L4 替他决策永不做（B1:496/1445）' },
      now: inferred.now,
    };
  });
}
