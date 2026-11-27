// TaskResult 数据规范化（纯函数，无 React/JSX 依赖，可独立测试）。
// 目的：缺项与异常数据防崩溃——result 异常、数组元素异常、字段类型异常都安全降级，不抛出。
// 如实原则：不编造数据；异常元素被过滤（不计入展示），缺失字段如实标记。

export function normalizeTaskResult(result) {
  // result 为 null/undefined/非普通对象（数组、字符串、数字）→ 视为无成果
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;

  const rawItems = result.items;
  const items = Array.isArray(rawItems)
    ? rawItems
        .filter((it) => it && typeof it === 'object' && !Array.isArray(it))
        .map((it) => ({
          what: typeof it.what === 'string' ? it.what : '',
          when: typeof it.when === 'string' && it.when ? it.when : null,
          sourceQuote: typeof it.sourceQuote === 'string' && it.sourceQuote ? it.sourceQuote : null,
          confirmNeeded: !!it.confirmNeeded,
          note: typeof it.note === 'string' && it.note ? it.note : null,
        }))
        .filter((it) => it.what !== '') // 无 what 的异常条目不计入（不显示空壳）
    : [];

  const rawUncertainties = result.uncertainties;
  const uncertaintiesRecorded = Array.isArray(rawUncertainties);
  const uncertainties = uncertaintiesRecorded
    ? rawUncertainties.filter((u) => typeof u === 'string' && u.trim() !== '').map((u) => u.trim())
    : [];

  const rawEvidence = result.evidence;
  const evidence = rawEvidence && typeof rawEvidence === 'object' && !Array.isArray(rawEvidence) ? rawEvidence : {};
  const evSource = typeof evidence.sourceText === 'string' ? evidence.sourceText : '';
  const topSource = typeof result.sourceText === 'string' ? result.sourceText : '';
  const sourceText = topSource || evSource || '';

  const rawQuotes = evidence.quotes;
  const quotes = Array.isArray(rawQuotes)
    ? rawQuotes.filter((q) => typeof q === 'string' && q.trim() !== '').map((q) => q.trim())
    : [];

  const runId = typeof result.runId === 'string' && result.runId !== '' ? result.runId : null;
  const title = typeof result.title === 'string' && result.title !== '' ? result.title : null;

  return {
    hasResult: true,
    title,
    items,
    uncertainties,
    uncertaintiesRecorded,
    sourceText,
    quotes,
    runId,
  };
}
