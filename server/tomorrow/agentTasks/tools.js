// 任务执行者·工具箱（cc 2026-12-08，AGENT-ROLES §9）【L2：接 L1 联网能力与 L3 只读记忆】
// 执行者只有三样只读工具 + 一个交卷：联网搜索、读网页、查这个人的记忆（只读）、finish（交结果）。
// 没有任何写工具：不能建任务、不能对用户说话、不能改记忆——结果只交给主控，由主控决定怎么跟他说（「只有主控对用户说话」）。
// 2026-12-10（cc 复审第七节 P0）：读网页改 fetchPage()——官方 Fetch 优先、自写直连降级（见 capabilities/web-fetch/index.js）。
import { deepseekSearch } from '../capabilities/search-paid/index.js';
import { fetchPage } from '../capabilities/web-fetch/index.js';
import { searchOwnerMemoryHybrid } from '../memory/searchTool.js';
import { listMemoryTopics } from '../memory/topicBrowse.js';
import { recordUsage } from '../usageLedger.js';

const fn = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });

export const EXECUTOR_TOOLS = Object.freeze([
  fn('web_search', '联网搜索。query 用关键词（中英文都行，128 字内）。返回标题 + 网址（摘要常为空，要细节就用 web_fetch 读原文）。',
    { query: { type: 'string', description: '搜索关键词' } }, ['query']),
  fn('web_fetch', '读一个公开网页的正文（纯文字，最多 6000 字）。只读 web_search 给过的网址或任务说明里给的网址。',
    { url: { type: 'string', description: 'http/https 网址' } }, ['url']),
  fn('memory_search', '查这个人以前说过的话和他的记忆（只读）。任务和他本人情况有关（他住哪、在意什么）时才用。',
    { query: { type: 'string', description: '关键词（与 topic 二选一）' }, topic: { type: 'string', description: '可选：按记忆主题读（如 居住生活、工作；可先 list_memory_topics 看主题）' }, limit: { type: 'integer', description: '可选：topic 模式最多读几条（1–10）' } }, []),
  fn('list_memory_topics', '列出这个人的记忆主题和每个主题的条数（只读）。找不到关键词时先看目录，再用 memory_search 的 topic 参数按主题读。',
    {}, []),
  fn('ask_user', '停下来问他一个问题，等他回答后接着做（对齐 Today 任务「等你回答」）。只在缺了他本人才知道、又会明显改变结果的信息时才问（预算多少、哪天去、两个方向选哪个）；' +
    '能合理假设的就自己假设、在报告里写明假设，别问。一个任务最多问 2 次；问完这一步就结束，他回答了你会接着收到。',
  {
    question: { type: 'string', description: '一句话问题，直接问他（称呼「你」），80 字内' },
    options: { type: 'array', items: { type: 'string' }, description: '可选：2–4 个简短选项' },
  }, ['question']),
  fn('finish', '交结果（只调一次，调完任务就结束）。summary：一两句话的结论；report：原样发给他看的完整结果（称呼他「你」，要点分行，关键数字/日期写清，' +
    '每个事实后面用 [n] 标出出自 sources 的第几条）；sources：用到的来源（只能是本任务里 web_search/web_fetch 真实拿到过的网址）。做不成就照实写做不成和原因，别编。',
  {
    summary: { type: 'string', description: '一两句话的结论' },
    report: { type: 'string', description: '完整结果' },
    sources: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, url: { type: 'string' } }, required: ['url'], additionalProperties: false } },
  }, ['summary', 'report', 'sources']),
]);

// 默认实现；测试/测评可整体替换。fetchers/record 只给测试注入用（{ official, local } / 记账函数），生产不传。
export function defaultExecutorTools({ actor, env = process.env, fetchers = null, record = recordUsage } = {}) {
  return {
    web_search: ({ query }, { signal }) => deepseekSearch({ query, count: 8, env, actor, signal }),
    // 读网页：官方 Fetch 优先、自写直连降级；官方成功按次进 usageLedger（官方 5 元/1000 次成功请求，失败不计费）。
    // 计费放这一层（L2）而不是能力层（L1 不写账本）；记账失败不影响读网页。
    web_fetch: async ({ url }, { signal }) => {
      const out = await fetchPage({
        url, signal, env,
        ...(fetchers ? { official: fetchers.official, local: fetchers.local } : {}),
      });
      if (out && out.ok && out.provider === 'deepseek' && Number(out.requests) > 0) {
        try { record({ actor, kind: 'fetch', model: 'deepseek-fetch', requests: Number(out.requests), env }); } catch { /* 记账失败不挡读网页 */ }
      }
      return out;
    },
    memory_search: (args = {}) => searchOwnerMemoryHybrid(actor, args),
    list_memory_topics: () => listMemoryTopics(actor),
  };
}
