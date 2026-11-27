// EVIDENCE: C —— 判断打分算法未知，这里只放 Port + 规则占位，默认不启用。
// VOCAB-C3：本文件是 L1「准入 route」（importance：值不值得看）占位；材料 act 9 态属 L4 投递状态机（规划）。
// 规格：target/VOCAB-判断与呈现状态词汇分层规格-v1.md
// 启用条件：FITTED_PIPELINE=1（默认关闭，主链路不依赖本文件）。
export const JudgePort = {
  enabled: () => process.env.FITTED_PIPELINE === '1',
  // 规则占位：仅做可解释的机械过滤，不做分数拟合
  filter(items, { now = Date.now(), maxItems = 6 } = {}) {
    return items
      .filter((x) => x && x.title)
      .slice(0, maxItems);
  },
};
