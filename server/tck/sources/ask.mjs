// TCK 信息源：ask —— QA 卡 v2 提问-答复记录（任务卡 11b 协议第五节 2）【L4 采集刀】。
// answered → kind 'qa_answer'（问题+答案）；skipped/expired → kind 'qa_unanswered'（提了没解决的强信号）。
// 开关 QA_CARD_V2 关 = 不读（记 skipped 运行）；读失败抛错（注册表统一捕获 → sourceRuns）。
import { askFacts } from '../../tomorrow/collect/facts/ask.js';

export const ASK_SOURCE = 'ask';

export default {
  name: ASK_SOURCE,
  enabled: (env = process.env) => env.QA_CARD_V2 === '1',
  async collect({ actor, now = new Date(), limit = 50, env = process.env, stores } = {}) {
    return askFacts({ actor, now, limit, env, store: stores && stores.askStore ? stores.askStore : null });
  },
};
