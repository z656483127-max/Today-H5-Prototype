// TCK 今日卡的判断/模型端口（读取模型 L3）：应用服务（L4）经此取得
//   ① 判断层 AI 选题 selectCardTopics（L2，规则硬闸 → 模型 → 校验 → 规则兜底）；
//   ② 判断层受控模型入口 modelAccess（L2 → lib/llm L1），供生成层写卡。
// 只做端口转交，不读不写持久状态。
import { selectCardTopics } from '../judge/cardTopics.js';
import * as modelAccess from '../judge/modelAccess.js';

export function tckModelPorts() {
  return { selectTopics: selectCardTopics, llm: { complete: modelAccess.complete } };
}
