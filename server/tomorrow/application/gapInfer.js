// 方式：比较同一自然日两个已观测端点的同类信号。
// 类型：临时轨迹假设，区分硬撑、恢复、恶化和证据不足。
// 时间：只比较按时间先后排列的端点，不补写中间事件。
// 权重：至少两类可比信号，反向变化即停止推断，置信度仅表示规则内部支持度。
// 呈现：返回依据和保留意见，不形成事实或风险诊断。
import { localDayKey } from '../events/identity.js';

const DIMENSIONS = ['body', 'emotion', 'activity', 'task'];
const isTime = value => typeof value === 'number' && Number.isFinite(new Date(value).getTime());
const isLevel = value => Number.isFinite(value) && value >= 0 && value <= 1;
const unclear = reason => ({ trajectory: 'unclear', confidence: 0, basis: { reason } });

export function inferSpan({ before, after } = {}) {
  if (!isTime(before?.at) || !isTime(after?.at) || before.at >= after.at ||
      localDayKey(before.at) !== localDayKey(after.at)) return unclear('invalid_span');
  const signals = DIMENSIONS.flatMap(dimension => {
    const from = before.signals?.[dimension], to = after.signals?.[dimension];
    return isLevel(from) && isLevel(to) ? [{ dimension, from, to }] : [];
  });
  if (signals.length < 2) return unclear('insufficient_signals');
  const rising = signals.some(signal => signal.to > signal.from);
  const falling = signals.some(signal => signal.to < signal.from);
  if (rising && falling) return unclear('conflicting_signals');
  const supporting = signals.filter(signal => rising ? signal.to > signal.from : falling ? signal.to < signal.from : signal.to >= 0.75);
  if (supporting.length < 2) return unclear('insufficient_agreement');
  return {
    trajectory: rising ? 'worsening' : falling ? 'recovering' : 'straining',
    confidence: supporting.length === 2 ? 0.55 : 0.65,
    basis: { fromAt: before.at, toAt: after.at, signals },
  };
}
