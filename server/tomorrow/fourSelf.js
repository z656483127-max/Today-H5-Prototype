// B3 #40 四我卡位（gateway 设计，规则基线，OWN）——诚实红线：真实模型路径默认禁用（llmImplemented:false），
// 规则基线只产 null/低置信候选，绝不静默回退 mock 冒充真实推断。
// 四我（A0 三 四我模型）：自我（具体务实倾向）/ 真我（情绪表达充分）/ 超我（概念与规范倾向）/ 无我（不落框）。
// 规则基线：minObs≥5 才允许产出候选（confidence 恒 'low' + basis 说明），样本不足 null（红线4）；
// 单一模式占比 ≥60% 才给出候选，无主导模式仍 null。用户自述（L1）优先于任何候选。
export const FOUR_SELF_VALUES = ['自我', '真我', '超我', '无我'];
export const FOUR_SELF_MODEL = { llmImplemented: false };

export const FOUR_SELF_RULE = '四我卡位（规则基线）· 样本不足为 null 不猜测；真实推断未接入（llmImplemented:false）';

// 纯函数：fourSelfOf({observations, selfStatedFourSelf, minObs}) → 快照（不改输入，无副作用）
//   observations: [{date, signals:{tone,abstraction,...}}]（personProfile 观察序列）
//   selfStatedFourSelf: L1 自述（优先；自述非推断，confidence:'self-stated'）
export function fourSelfOf({ observations = [], selfStatedFourSelf = null, minObs = 5 } = {}) {
  const n = Number.isFinite(minObs) && minObs > 0 ? minObs : 5;
  const obs = Array.isArray(observations) ? observations.filter((o) => o && o.signals && typeof o.signals === 'object') : [];

  if (typeof selfStatedFourSelf === 'string' && selfStatedFourSelf.trim()) {
    return {
      object: 'fourSelf',
      rule: FOUR_SELF_RULE,
      llmImplemented: FOUR_SELF_MODEL.llmImplemented,
      fourSelf: { value: selfStatedFourSelf.trim(), confidence: 'self-stated', basis: '用户自述（L1）' },
      sampleCount: obs.length,
      minObs: n,
    };
  }
  if (obs.length < n) {
    return {
      object: 'fourSelf',
      rule: FOUR_SELF_RULE,
      llmImplemented: FOUR_SELF_MODEL.llmImplemented,
      fourSelf: null,
      sampleCount: obs.length,
      minObs: n,
    };
  }
  // 规则基线候选：单一信号模式占比 ≥60% 才产出；恒低置信
  const ratio = (pred) => obs.filter(pred).length / obs.length;
  let value = null;
  let basis = null;
  if (ratio((o) => o.signals.abstraction === 'abstract') >= 0.6) { value = '超我'; basis = '弱先验：表达高度抽象（概念/规范倾向）'; }
  else if (ratio((o) => o.signals.tone === 'strong') >= 0.6) { value = '真我'; basis = '弱先验：情绪表达充分'; }
  else if (ratio((o) => o.signals.abstraction === 'concrete') >= 0.6) { value = '自我'; basis = '弱先验：表达具体务实'; }
  return {
    object: 'fourSelf',
    rule: FOUR_SELF_RULE,
    llmImplemented: FOUR_SELF_MODEL.llmImplemented,
    fourSelf: value ? { value, confidence: 'low', basis } : null,
    sampleCount: obs.length,
    minObs: n,
  };
}
