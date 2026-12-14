// 照见应用服务（L4）：事实回溯 + 风险护栏；入口只调本服务。
// A5/G3：读口质量闸 —— 回溯只吃「用户主题/行为」素材：question/greeting/meta_test/
// system_outcome/指令回声/内部主题在进入聚合前剔除（A2 分型合并后 kind=system_outcome|meta_test 直接排除）；
// 过滤后不足 2 个有效来源的主题自然不出现；全被滤掉时如实返回空数组。
import {
  buildFactRetrospective as buildFactRetrospectiveBase,
  applyInsightGuards,
} from '../readModels/insights.js';
import { classifyInsightNoise, insightTextOfTask, factNoiseOf } from '../insightQuality.js';

export { applyInsightGuards } from '../readModels/insights.js';

export function buildFactRetrospective({ tasks = [], memories = [], now = Date.now, ...rest } = {}) {
  const keptTasks = (Array.isArray(tasks) ? tasks : []).filter((t) => {
    if (!t || typeof t !== 'object') return false;
    return classifyInsightNoise(insightTextOfTask(t)) === null;
  });
  const keptMemories = (Array.isArray(memories) ? memories : []).filter((m) => factNoiseOf(m) === null);
  return buildFactRetrospectiveBase({ tasks: keptTasks, memories: keptMemories, now, ...rest });
}
