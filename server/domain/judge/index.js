// EVIDENCE: C —— 判断打分算法未知，这里只放 Port + 规则占位，默认不启用。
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
