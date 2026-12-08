import { NextResponse } from 'next/server';
// 调度内核（AGENT-ROLES §6.3）：打开页面即调模型的洞察是 content.insight 作业（即时车道：预算闸/超时/审计；不过闸或超时 → 照旧回落规则）
import { runJob } from '@/server/tomorrow/kernel/scheduler';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { inferPatterns, l2Profile, PATTERN_CONFIDENCE, PATTERN_MIN_OBSERVATIONS, PATTERN_MODEL_PATH_ENABLED, PATTERN_MODEL_DISABLED_REASON, PATTERN_RULE } from '@/server/tomorrow/patternL2';

export const dynamic = 'force-dynamic';

// B3 #53 预判 L2 模式识别端点（规则版，只读，非 user_state）：
// GET readForOwner：由已保存 plan 任务的主题×时段序列做共现（同主题+同时段≥3 次）→ 低置信模式清单；
//   只陈述「你通常在 X 时段处理 Y」，不加建议/不给结论；真实模型路径默认禁用（不静默 mock）。
// B1C 契约映射（仅返回形状映射层，不动 patternL2 纯函数）：
// Muse 批1 形状数组 [{t,n,conf,nullDesc}] 以 muse 字段附加（顶层保持对象，旧字段兼容）。
// conf 枚举只用「低置信」/「样本不足」（规则版最高只到低置信）；样本不足条目带 nullDesc。
function patternsMuseItems(patterns) {
  return (Array.isArray(patterns) ? patterns : []).map((p) => {
    const insufficient = !p || !(Number(p.observations) >= (p.threshold || 0));
    const item = {
      t: (p && p.patternKey ? p.topicText || p.topic || p.patternKey : (p && p.t)) || '共现模式',
      n: p ? (Number(p.observations) || 0) : 0,
      conf: insufficient ? '样本不足' : '低置信',
    };
    if (insufficient) item.nullDesc = '样本不足，先不下结论。';
    return item;
  });
}

export async function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const tasks = storeForOwner(session.actor).tasks.list({ limit: 500 }).filter((t) => t && t.taskType === 'plan' && t.result);
  const inferred = inferPatterns({ tasks });
  if (!inferred.ok) {
    return NextResponse.json(errorBody(inferred.error.code, inferred.error.message), { status: 400 });
  }
  // 模型路径：PATTERN_L2_MODEL=1 时推断（附加 modelPatterns，不动规则基线 patterns）
  let modelPatterns = [];
  let modelMode = 'rule';
  if (process.env.PATTERN_L2_MODEL === '1') {
    const eventsText = tasks.map((t) => (t.description || '') + ' ' + ((t.result && t.result.title) || '')).join('\n').slice(0, 6000);
    const mp = await runJob('content.insight', { actor: session.actor, trigger: 'patterns', timeoutMs: 90e3 }, () => l2Profile({ eventsText }));
    if (mp && mp.ok) {
      modelMode = mp.mode;
      if (mp.patterns && mp.patterns.length) modelPatterns = mp.patterns;
    }
  }
  return Response.json({
    object: 'patterns',
    mode: 'rule',
    rule: PATTERN_RULE,
    model: { path: 'rule', enabled: PATTERN_MODEL_PATH_ENABLED, reason: PATTERN_MODEL_DISABLED_REASON },
    confidencePolicy: '固定 low：样本≥' + PATTERN_MIN_OBSERVATIONS + ' 的共现只作为模式记录，不推断动机、不给建议',
    confidence: PATTERN_CONFIDENCE,
    threshold: inferred.threshold,
    patterns: inferred.patterns,
    muse: patternsMuseItems(inferred.patterns),
    counts: inferred.counts,
    empty: inferred.patterns.length === 0,
    l4: { supported: false, attempted: false, note: 'L4 替他决策永不做（B1:496/1445）' },
    modelPatterns,
    modelMode,
    now: inferred.now,
  }, { headers: session.headers });
}
