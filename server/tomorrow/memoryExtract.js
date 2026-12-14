// B3 #45 记忆抽取（gateway · 2026-11-30 接线）
// 双路径：① 真模型（TOMORROW_EXTRACT_MODEL=1 + DeepSeek key → memoryExtractionPrompt → JSON 候选）
//         ② 规则模板（默认；显式模板句「记住/提醒我/以后/别再提」）
// 诚实红线：候选 confirmed:false，绝不自动落库；模型失败→显式回落模板并如实标注（不静默、不伪装成功）。
import { judgeMemoryWorth, screenMemoryWorth } from './memory/judgeModel.js';
import { requestModelJson } from '../ports/structuredModel.js';
import { anchorAudit, checkModelAnchors } from './anchorCheck.js';
import { memoryExtractionPrompt } from '../../lib/prompts.js';
import { modelNowText } from './businessDay.js';
import { documentPart } from './memory/dsFiles.js';
import { refineGoal, goalFactType } from './memory/goal.js';
import { normalizeMemoryTheme } from '../../lib/memory-themes.js';
import { memoryExtractSuffix } from './prompts/maintenance.js';
import { attachTimeContext } from './memory/timeContext.js';

export const EXTRACT_RULE_NOTE = '规则基线抽取（真实模型路径默认禁用）；候选需用户确认后落库（POST /api/tomorrow/memory）';
export const EXTRACT_MODEL_NOTE = '模型抽取（DeepSeek · memoryExtractionPrompt）；候选需用户确认后落库，不自动写入';

const TEMPLATES = [
  { re: /记住[:：]?\s*([^。！!？?\n]+)/, type: 'fact', label: '记住' },
  // 「别/不要/不用提醒我」是相反的意思，不算（12-08 抽取测评 w20：曾把「别提醒我，我自己记得住」抽成「，我自己记得住」）
  { re: /(?<![别不要用])提醒我[:：]?\s*([^。！!？?\n]+)/, type: 'fact', label: '提醒我' },
  // 假设句/问句里的「以后」不是他立的规矩（12-08 抽取测评 h02：「如果我以后去北京工作，你觉得怎么样」曾被当成事实）
  { re: /以后([^。！!？?\n]+)/, type: 'fact', label: '以后', unless: /如果|要是|假如|万一|是不是|会不会|能不能|[？?]|怎么样|吗$/ },
  { re: /别再提\s*([^。！!？?\n]+)/, type: 'taboo', label: '别再提（转禁忌候选）' },
  { re: /不要(?:再)?提\s*([^。！!？?\n]+)/, type: 'taboo', label: '不要再提（转禁忌候选）' },
];

// 命中位置所在的那一句（按句号/叹号/换行切）
function sentenceAt(s, i) {
  const start = Math.max(...['。', '！', '!', '\n'].map((c) => s.lastIndexOf(c, i))) + 1;
  const rel = s.slice(i).search(/[。！!\n]/);
  return s.slice(start, rel < 0 ? s.length : i + rel).trim();
}

// 规则基线模板抽取（纯函数）：文本 → 候选 facts（confirmed:false，不落库）。
// priorTexts（可选）：已有记忆正文，用于「反复提及」这一路目标判定（记忆架构补强 #2）。
export function extractTemplateFacts(text = '', { priorTexts = [], now = Date.now() } = {}) {
  const s = String(text || '').trim();
  const out = [];
  for (const t of TEMPLATES) {
    const m = s.match(t.re);
    if (!m) continue;
    if (t.unless && t.unless.test(sentenceAt(s, m.index))) continue;
    const body = m[1].trim().replace(/^[，,、；;：:\s]+/, '').replace(/[，。！!？?\s]+$/, '');
    // 「嗯嗯，记住了」里「记住」后面只剩语气词：不是要记的内容（12-09 交叉验证真机抓到：直写记下了一条「了」）
    if (!body || body.length > 1000 || [...body.replace(/[了啊哦吧呀嘛呢的吗哈～~\s]/gu, '')].length < 2) continue;
    const judged = t.type === 'taboo' ? { goal: false, reasons: [] } : refineGoal(false, body, { priorTexts });
    out.push(attachTimeContext({
      text: body,
      scope: 'global',
      type: goalFactType(t.type, judged.goal),
      // 模板句是用户亲口说 → stated；主体 self（规则模板抽不出 agent/other）
      subject: 'self',
      certainty: 'stated',
      ...(judged.goal ? { goal: true, goalReason: judged.reasons.join('·') || '目标词' } : {}),
      source: '对话抽取（待确认）· 模板「' + t.label + '」',
      confirmed: false,
    }, { anchorAt: now }));
  }
  return out;
}

// 模型抽取（异步）：文本 → 候选 facts；失败返回 ok:false（调用方决定是否回落模板，绝不静默伪装成功）。
// 「2026-12-09 周三」（业务时区；modelNowText 去掉时分与时区尾巴）
const todayText = (now) => { const m = /^(\S+) \S+ (\S+?)（/.exec(modelNowText(now)); return m ? m[1] + ' ' + m[2] : modelNowText(now); };

// maxItems：对话一句话最多 3 条；文件（他上传的自我介绍/简历）一段最多 8 条（application/memoryFiles）
// document：官方 Files API 的 file content part（Chat Completions：{type:'file',file_id}；也兼容旧 document 形状与裸 id）——
//   文件由官方解析、模型直接读，本地不必先解析成文本；此时没有原文可做锚点核对，如实标 anchors:'unverified'（不冒充已核对）。
export async function extractFactsWithModel({ text, document, documentName, signal, now = Date.now(), maxItems = 3, priorTexts = [] } = {}, request = requestModelJson) {
  const input = String(text || '').trim().slice(0, 2000);
  const doc = document && typeof document === 'object'
    ? ((document.type === 'file' || document.type === 'document') ? document : (document.fileId || document.file_id ? documentPart(document.fileId || document.file_id) : null))
    : null;
  if (!input && !doc) return { ok: false, code: 'empty_input', message: 'text required' };
  // 官方文件引用：文本部分只放一句任务说明（文件内容由官方解析后随引用一起给模型）。
  const userContent = doc
    ? [
        { type: 'text', text: (input ? input + '\n\n' : '') + '请阅读这份文件「' + String(documentName || '文件') + '」，按系统提示的要求抽取关于这个人的记忆候选；文件里没有写的不要编。' },
        doc,
      ]
    : input;
  const r = await request({
    messages: [
      // 系统提示末尾带「今天是哪天」（只到日，一天内不变，前缀缓存照样命中；用户消息仍是他的原话，契约不变）：
      // 相对时间要落成具体日期再记（cc 12-09 真机：「下周五是她生日」被原样记成「生日在下周五」，过一周就错了）
      { role: 'system', content: memoryExtractionPrompt({ requireEvidence: true, ...(maxItems !== 3 ? { maxItems } : {}) }) + memoryExtractSuffix(todayText(now)) },
      { role: 'user', content: userContent },
    ],
    mockMessage: '真实模型未启用（mock 结果不作为记忆候选）',
    temperature: 0.2,
    signal,
  });
  if (!r.ok) return r;
  const parsed = r.value;
  if (!Array.isArray(parsed?.memories)) return { ok: false, code: 'bad_shape', message: '模型输出缺少候选清单' };
  const arr = parsed.memories;
  const facts = arr
    .map((m) => {
      const text = typeof m?.content === 'string' ? naturalAgeYear(m.content.trim()) : '';
      // 记忆架构补强 #1/#2：抽取时就写主题与目标类——不再只靠事后「归类」那一轮补；
      // 模型没给/给了词表外的主题时留空（下次维护再归），不瞎猜。目标判定模型 true 为准，
      // 模型没判时由规则按「反复提及/长期期限/目标词」兜底（见 memory/goal.js）。
      const topic = normalizeMemoryTheme(m?.theme);
      const judged = refineGoal(m?.goal === true, text, { priorTexts });
      return attachTimeContext({
        text,
        evidence: typeof m?.evidence === 'string' ? m.evidence : '',
        scope: 'global',
        type: goalFactType('fact', judged.goal),
        ...(topic ? { topic } : {}),
        ...(judged.goal ? { goal: true, goalReason: judged.reasons.join('·') || '目标词' } : {}),
        domain: (m && typeof m.domain === 'string') ? m.domain : null,
        subject: ['self', 'agent', 'other'].includes(m && m.subject) ? m.subject : 'self',
        // 原话是证据、推断要确认（MEMORY-PLAN-V3）：模型标 said 且下面原文锚点校验通过 = 他亲口说的（stated）；
        // 其余（guess / 缺省 / 乱填）一律按推断。cc 12-09：此前一律 inferred，连「我住在杭州」也进待确认队列。
        certainty: m && m.basis === 'said' ? 'stated' : 'inferred',
        source: '对话抽取（模型 · 待确认）',
        confirmed: false,
      }, { anchorAt: now });
    })
    .filter((f) => f.text && f.text.length <= 1000)
    .slice(0, Math.max(5, maxItems));
  if (doc) {
    // 原文在官方侧，本地没有可核对的文本：不伪装成已核对，来源如实标「文件（官方解析）」
    return {
      ok: true,
      facts: facts.map((f) => ({ ...f, source: '文件抽取（模型 · 官方解析 · 待确认）' })),
      anchorCount: { missingAnchorCount: 0, acceptedCount: facts.length, rejectedCount: 0, verified: false },
      anchors: 'unverified',
      llmImplemented: true,
    };
  }
  const checked = checkModelAnchors(facts, input, 'evidence');
  if (!checked.ok) return checked;
  return { ok: true, facts: checked.items, anchorCount: checked.anchorCount, llmImplemented: true };
}

// C4（12-10）：年龄这类会变的说法统一成「今年（2026 年）八岁」——读着像人话，明年再看也知道是哪年的岁数。
// 模型偶尔还写「2026年八岁」「八岁（2026 年）」「2026年时八岁」，这里确定性改写（只动「年份 + 几岁/几年级」这一种组合）。
const AGE = '[一二三四五六七八九十两百\\d]+(?:岁|周岁|年级)';
export function naturalAgeYear(text) {
  return String(text ?? '')
    .replace(new RegExp('(?:今年)?(\\d{4})\\s*年(?:时|的时候)?\\s*(' + AGE + ')', 'gu'), '今年（$1 年）$2')
    .replace(new RegExp('(' + AGE + ')\\s*[（(](\\d{4})\\s*年[）)]', 'gu'), '今年（$2 年）$1')
    .replace(/今年（(\d{4}) 年）今年（\1 年）/gu, '今年（$1 年）')
    .replace(/今年今年/gu, '今年');
}

// gateway 入口：模型启用则走模型（失败显式回落模板）；未启用走模板。
async function extractUnchecked({ text, turn, env = process.env, signal, priorTexts = [] } = {}, request = requestModelJson) {
  const turnId = turn && typeof turn === 'object' && typeof turn.requestId === 'string' ? turn.requestId : null;
  const modelOn = env.TOMORROW_EXTRACT_MODEL === '1';
  if (modelOn) {
    const m = await extractFactsWithModel({ text, signal, priorTexts }, request);
    if (m.ok) {
      return {
        ok: true, llmImplemented: true, mode: 'model',
        anchorCount: m.anchorCount,
        rule: EXTRACT_MODEL_NOTE,
        facts: m.facts.map((f) => ({ ...f, turnId })),
        note: '候选不自动落库：需用户确认后经 POST /api/tomorrow/memory 写入',
      };
    }
    // 模型失败：显式回落规则模板，如实标注原因（不静默 mock、不伪装成功）
    const facts = extractTemplateFacts(text, { priorTexts });
    return {
      ok: true, llmImplemented: true, mode: 'rule-fallback',
      fallbackReason: m.message,
      fallbackCode: m.code,
      anchorCount: m.anchorCount || anchorAudit(),
      rule: EXTRACT_RULE_NOTE,
      facts: facts.map((f) => ({ ...f, turnId })),
      note: '模型抽取不可用，已回落规则模板（如实标注）；候选仍需确认才落库',
    };
  }
  const facts = extractTemplateFacts(text, { priorTexts });
  return {
    ok: true, llmImplemented: false, mode: 'rule',
    anchorCount: anchorAudit(),
    rule: EXTRACT_RULE_NOTE,
    facts: facts.map((f) => ({ ...f, turnId })),
    note: '候选不自动落库：需用户确认后经 POST /api/tomorrow/memory 写入',
  };
}

// Chat supplies an actor. Other extraction callers retain their existing contract.
export async function extractFacts(args = {}, request = requestModelJson) {
  if (!args.actor) return extractUnchecked(args, request);
  const { actor, text, signal, env = process.env, priorTexts = [] } = args;
  const templates = extractTemplateFacts(text, { priorTexts });
  // judgeMemoryWorth 只回笼统的 memory.judge_model_unavailable；在 llm.run 内记录真实失败码，
  // 供回落标注 fallbackCode（不静默、可追溯来源）。
  let llmFailureCode = null;
  const llm = { async run({ prompt, input }) {
    if (env.TOMORROW_EXTRACT_MODEL !== '1') {
      llmFailureCode = 'model_not_enabled';
      return { ok: false, code: 'model_not_enabled' };
    }
    const response = await request({ messages: [
      { role: 'system', content: prompt },
      { role: 'user', content: input.text },
    ], temperature: 0, signal, mockMessage: '记忆判定模型未启用' });
    if (!response.ok) llmFailureCode = response.code || 'judge_model_request_failed';
    return response.ok ? { ok: true, text: JSON.stringify(response.value) } : response;
  } };
  // Explicit memory/taboo instructions already have a deterministic parser.
  const explicitTemplate = templates.length && !/^(不要记|别记|不用记|不要保存)/u.test(String(text).trim());
  // 单次抽取（AGENT-ROLES §8，12-08 抽取测评 54 句 k=2：判定+抽取两次调用 与 只调一次抽取 准确率相同（该记 72/72），
  // 单次调用少 40%、p50 1.7s→0.9s）：规则筛不出结论的话直接交给抽取，抽取提示词本身在不值得记时给空清单。
  // TOMORROW_EXTRACT_JUDGE=1 恢复先判定再抽取。模型没开时仍走原判定链路（同样的「判定不可用」回落口径）。
  if (!explicitTemplate && env.TOMORROW_EXTRACT_MODEL === '1' && env.TOMORROW_EXTRACT_JUDGE !== '1' && screenMemoryWorth(text) === null) {
    return { ...await extractUnchecked(args, request), judgment: { ok: true, decision: { worth: true, basis: 'extract', confidence: null, reason: 'single_call' } } };
  }
  const judgment = explicitTemplate ? null : await judgeMemoryWorth({ actor, text, llm });
  if (judgment && !judgment.ok) {
    // judge 不可用（TOMORROW_EXTRACT_MODEL≠1 或模型请求失败）：与手动端点 extractUnchecked 对齐——
    // 显式回落规则模板基线并标注 fallbackCode 来源（不静默、不伪装成功）。
    // 冻结口径保留 ok:false + code='memory.judge_model_unavailable'（chat admission 反例 ds-wire-d1-chat 仍绿）；
    // 其余失效码（如 invalid_input）原样透传，不掩盖调用方错误。
    if (judgment.code !== 'memory.judge_model_unavailable') return judgment;
    const fallbackCode = llmFailureCode || judgment.code;
    const fallbackFacts = extractTemplateFacts(text, { priorTexts });
    const turnId = typeof args.turn?.requestId === 'string' ? args.turn.requestId : null;
    return {
      ok: false, code: judgment.code, message: judgment.message || '记忆判定模型不可用',
      llmImplemented: env.TOMORROW_EXTRACT_MODEL === '1', mode: 'rule-fallback',
      fallbackReason: judgment.message || ('判定模型不可用（' + fallbackCode + '）'),
      fallbackCode,
      anchorCount: anchorAudit(),
      rule: EXTRACT_RULE_NOTE,
      facts: fallbackFacts.map(fact => ({ ...fact, turnId })),
      judgment,
      note: '判定模型不可用，已回落规则模板基线（如实标注）；候选需用户确认后落库',
    };
  }
  if (!judgment || judgment.decision.basis === 'rule') {
    const ruleJudged = refineGoal(false, text, { priorTexts });
    const facts = judgment?.decision.worth === false ? [] : templates.length ? templates : [attachTimeContext({
      text: text.trim(), scope: 'global', type: goalFactType('fact', ruleJudged.goal), subject: 'self', certainty: 'stated',
      ...(ruleJudged.goal ? { goal: true, goalReason: ruleJudged.reasons.join('·') || '目标词' } : {}),
      source: '对话抽取（规则判定 · 待确认）', confirmed: false,
    }, { anchorAt: args.now ?? Date.now() })];
    const turnId = typeof args.turn?.requestId === 'string' ? args.turn.requestId : null;
    return { ok: true, mode: 'rule', llmImplemented: false,
      facts: facts.map(fact => ({ ...fact, turnId })), anchorCount: anchorAudit(), judgment,
      rule: EXTRACT_RULE_NOTE, note: '候选需用户确认后落库' };
  }
  if (!judgment.decision.worth) return { ok: true, mode: 'model', llmImplemented: true, facts: [], judgment };
  return { ...await extractUnchecked(args, request), judgment };
}
