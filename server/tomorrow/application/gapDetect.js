// 方式：请求、计划或决策原话和本任务的明确补充。类型：六个可核对缺件。
// 时间：每次补充重新判，同一字段以用户最后一次更新为准。权重：标准、执行与验收优先。
// 呈现：缺件全集与最多三问。
import { gapDetectPrompt } from '../../../lib/prompts.js';

const fieldOf = {
  标准: 'standard', 验收标准: 'standard', 预算: 'standard', 上限: 'standard',
  执行人: 'executor', 负责人: 'executor', 验收人: 'acceptor',
  需求方: 'need', 使用人: 'need', 使用者: 'need', 受益人: 'need',
  问题: 'problem', 痛点: 'problem', 想解决的: 'problem',
  现状: 'context', 情况: 'context', 约束: 'context', 目前: 'context',
  顾虑: 'subtext', 隐含要求: 'subtext', 优先顺序: 'subtext', 特别在意: 'subtext',
};
const label = new RegExp('^(' + Object.keys(fieldOf).join('|') + ')\\s*[:：为是]\\s*(.*)$', 'u');
const supplement = /^补充\s*[:：]\s*/u;
const unresolved = /^(?:待定|未知|不清楚|不知道|不确定|没有|暂无|未定|没定|(?:暂时?|还|尚)?(?:未|没|没有)(?:明确|确定|决定|敲定)[呀啊吧呢]?|[？?]+)$/u;

const slots = [
  ['standard', '什么样才算合格，有预算或必须满足的标准吗？'],
  ['owner', '谁负责推进，最后由谁验收？'],
  ['need', '这个结果主要给谁用？'],
  ['problem', '要解决谁遇到的什么问题？'],
  ['context', '现在已经做到哪里，有哪些限制？'],
  ['subtext', '有没有没说出来的顾虑或要兼顾的要求？'],
];
// 产出类指令（做 PPT/写报告/整理表格/生成文档）：用户要的是"文件"而不是"执行一件事"。
// 缺件规则应窄化——已给标题/内容时直接产出，不再追问验收人/预算/顾虑。
const artifactIntent = /(?:pptx?|PPTX?|幻灯片|演示(?:稿|文件)?|表格|xlsx?|excel|Excel|报告|文档|docx?|word|Word|pdf|PDF|周报|月报|清单|汇总|总结|摘要|纪要|简报|汇总一下|整理一下)/u;
// 12-10 实测：「做一份季度报告的PPT」「做个Excel表格，列一下下周要做的事」被追问「给谁用/预算/谁验收」——要文件的话说了要做/生成就直接产出
const artifactContent = /(?:标题|内容|主题|大纲|要点|：|:|这周|本周|上周|下周|今天|昨天|最近|这些|上面|下面|已经|工作|进展|季度|年度|关于|(?:做|生成|写|出|弄|整|来)(?:一份|一个|个|份|一下)|列一下|列个)/u;

const evidenceRules = {
  standard: /不超过\s*[\d一二三四五六七八九十百千万两]|(?:没有|不设)预算上限/u,
  executor: /(?:我|你|由[^。；，,\n]{1,12})负责/u,
  acceptor: /(?:我|你|由[^。；，,\n]{1,12})验收/u,
  need: /(?:是|要)给[^，。；]{1,20}(?:用|使用)/u,
  problem: /(?:需要解决|要解决)[^，。；]{2,}/u,
  context: /目前已经\S/u,
  subtext: /没有(?:额外要求|其他顾虑)/u,
};
const action = /(?:安排|计划|决定|装修|改造|推进|筹备|交付|制定|落地|整理|写|做|处理|定|修|换|买|跳槽|创业|验收|方案)/u;
const requestPrefix = /^(?:请(?:你|帮我)?|帮我|麻烦(?:你)?|能不能帮我|可否帮我)/u;
const decisions = /(?:要不要|该不该)(?:去|做|卖|买|换|继续|跳槽|创业|再忍忍|推迟|确认)|^(?:(?:我|你|我们)(?:想|该|得|要)|给[^。；！\n]{1,12})(?:管管|换|创业|跟.{1,12}说清楚|买|装修|定|安排)/u;
const imperative = /^(?:把.{1,24}(?:装一下|装修|弄一下|做一下|改一下|推进|整理|定下来)|.{0,18}(?:推进|安排|处理|整理|规划|筹备)(?:一下|起来|吧)$|.{0,15}(?:得重新弄弄|定高一点))|^如何(?:做|推进|安排)/u;
const contracted = /^(?:(?:现在|接下来|明天|下周|明年)\s*)?(?:我们|我|你)?(?:要|想|准备|计划|打算)(?:推进|安排|装修|写|做|制定|开始|换|跳槽|创业|完成)/u;

function clauses(text) {
  return text.split(/[，,。；;！!\n]+/u).map(part => part.trim()).filter(Boolean);
}

export function isTaskSupplement(text) {
  if (typeof text !== 'string') return false;
  const first = clauses(text)[0] || '';
  return supplement.test(first) || label.test(first);
}

export function isTaskRequest(text) {
  return clauses(text).some(part => {
    const phrase = part.replace(/[？?]+$/u, '').trimEnd();
    if (label.test(phrase) || supplement.test(phrase) || /^(?:请(?:你)?|麻烦你?)\s*(?:别|不要|先别)/u.test(phrase)) return false;
    // 「聊聊/说说周末安排吧」是想聊天，不是派活：不触发验收人/预算等六缺件追问（cc 2026-12-06 真机）
    if (/^(?:我们|咱们|咱|我|你)?(?:先)?(?:聊聊|聊一聊|说说|讲讲|谈谈|唠唠)/u.test(phrase)) return false;
    // 2026-12-15（用户口径：别老问用户/直接呈现）：简单写作/回话不是项目派活，不问六缺件。
    // 实测 bug：「帮我写一句请假的话，明天下午有事」被反问「什么样才算合格/谁负责推进/给谁用」。
    if (/(?:写|来|拟|改|润色|翻译|回|编)(?:一?[句段条个篇份]|个)?(?:话|文案|消息|回复|邮件|标题|开头|结尾|祝福|道歉|感谢|问候|句子|朋友圈|请假|请假条)|写一句|写一段|写个|写一条|写一个(?:句子|标题|文案|开头|结尾|消息|回复|请假)|帮我回|回一条|请假的话|祝福语|问候语|朋友圈文案|翻译一下|润色一下|起个名|取个名|改一下/u.test(phrase)) return false;
    // 2026-12-15：用户在问建议/做决定（「我该换工作吗？」「要不要去…？」）不是派活，不拿六缺件挡着。
    if (/(?:[？?]|吗|呢)\s*$/u.test(String(part || '').trim()) && /^(?:(?:我|你|我们)(?:该|应该|要不要|是不是|值不值得|到底)|要不要|该不该|是不是)/u.test(phrase)) return false;
    // 2026-12-15（图片分析实测）：「帮我看看这张图片里写了什么？有哪些要注意的？」被「写」+「帮我」误判成派活 → 六缺件反问，
    // 图片根本没进模型（用户反馈“还不能分析图片”）。问句式信息/材料分析请求（带疑问词/让人看材料）不是项目派活，不追问六缺件。
    if (/^(?:请|麻烦)?(?:你)?帮我(?:看看|看一下|看下|瞧瞧|分析|解读|读一下|读读|识别|看看这份|总结|概括|讲一下|说说)/u.test(phrase)) return false;
    if (/(?:[？?]|吗|呢)\s*$/u.test(String(part || '').trim()) && /(?:什么|怎么|如何|哪些|哪个|多少|几|为什么|是不是|有没有|能不能|可以吗|怎么样|什么意思|要注意|注意什么|讲了什么|内容是什么|识别|解读|分析)/u.test(phrase)) return false;
    // 「帮我整理今天的任务/理一下这周的安排」是要把已有的事排给他看（快捷入口原句），不是派一件新活：
    // 不追问验收人/预算（cc 2026-12-06 真机：快捷入口点了反问「什么样才算合格」）。与 intentRouter 的 ORGANIZE 同口径。
    if (/^(?:请|麻烦你?)?(?:你)?帮我(?:整理|梳理|理(?:一下|理|一理)|排(?:一下|个|排)?|安排(?:一下)?|规划(?:一下)?|看看|过一?遍)[^，。！？,!?]{0,12}(?:任务|待办|事情?|安排|日程|计划|行程)[。！!]?$/u.test(phrase)) return false;
    // 「给我安排工作时要注意什么？」是问注意事项（该答他记过的腰椎不好），不是派活：不追问验收人/预算（cc 2026-12-07 R1 记忆基准 3/3 抓到）
    if (/(?:要注意|注意什么|注意哪些|有什么讲究|有什么要求|该注意|怎么安排比较好)[吗呢呀啊]?[？?]?$/u.test(phrase)) return false;
    // 「帮我查/调研/对比一下/整理一份攻略」是要信息（主控自己答或派后台任务去查），不是一件要人推进、要验收的活：
    // 不追问验收人/预算（cc 2026-12-08 派活测评抓到：「帮我整理一份成都攻略」被反问「谁负责推进，最后由谁验收」）
    if (/查一?下|查查|查一查|搜一?下|搜搜|调研|研究一下|对比|比较一下|攻略|推荐|评测|了解一下/u.test(phrase)) return false;
    // 2026-12-17（任务卡 20261217-01）：「我想换辆车」「好想买个相机」是愿望/偏好，不是派活：
    // 真机「我想换辆车我喜欢法拉利」被弹「合格标准/谁负责/给谁用」三连问。没有「帮我/请」等委托壳的「想…换/买」一律不算任务。
    if (/^(?:(?:现在|最近|今年|明年|以后)\s*)?(?:我|我们|咱们?)?(?:也|还|真|好|一直|最近|有点|挺)?(?:想|想要|好想|很想|打算|准备|考虑)(?:换|买|入手)/u.test(phrase) && !requestPrefix.test(phrase)) return false;
    // 审计 F5：自我宣告（「我要换工作了」「我们要装修了」「我要换房子」）是在说自己的打算/近况，不是派活给我：
    // 没有委托壳（帮/替/你/请）就不追问合格标准/负责人。「我们要推进展台项目」这类工作推进句（动词不在下表）照旧。
    if (/^(?:(?:现在|最近|今年|明年|下个?月|马上)\s*)?(?:我|我们|咱们?)(?:也|就|马上|快|快要|终于|准备)?(?:要|得)(?:换|买|装修|搬|跳槽|创业|结婚|辞职|出差|开始)/u.test(phrase) && !requestPrefix.test(phrase) && !/[你您帮替]/u.test(String(text))) return false;
    return (requestPrefix.test(phrase) && (action.test(phrase) || imperative.test(phrase.replace(requestPrefix, "").trim()))) || decisions.test(phrase) ||
      imperative.test(phrase) || contracted.test(phrase);
  });
}

const tentative = /^(?:可能|也许|大概|暂且|先暂定|暂定|我猜|初步)|[？?]$/u;
const newTask = /^(?:对了[，,、\s]*)?(?:换(?:个|件|一件|另一个)(?:事|话题|任务)|另(?:一个|一件)(?:事|话题|任务)|新任务|说回别的)/u;
const namedTask = /^(?:(?:这次|这个|刚才的)?(?:客厅装修|装修|项目|交付|会议))(?:这件事)?\s*(?=我|你|由|简单)/u;
const resume = /^(?:(?:请|帮我)\s*)?(?:继续|接着|回到刚才|刚才那件事|这件事接着)/u;
const taskTopics = [
  /装修|客厅|装修工程|施工/u,
  /项目|交付/u,
  /会议|开会/u,
  /创业|跳槽/u,
];
const naturalFields = {
  // 语气词前缀容忍（就|随便|大概，至多两连）与尾缀变体（就行/就可以/即可 + 了/吧/嘛/呗/呀）：
  // “就简单弄弄/随便弄弄就行/能住就行/大概弄弄就行/能住就可以了”都视为明确口径；
  // 原精确匹配（简单弄弄/弄弄/弄一下/能…就行）不变。
  standard: /^(?:(?:(?:就|随便|大概)\s*){0,2}(?:简单弄弄|弄弄|弄一下)(?:(?:就行|就可以|即可)了?)?(?:吧|嘛|呗|呀)?|(?:(?:就|随便|大概)\s*)?(?:只要|能)[^。！？；]{1,35}(?:就行|就可以|即可)了?(?:吧|嘛|呗|呀)?)$/u,
  executor: /^(?:(?:我|你)(?:自己|来)?负责|(?:我|你)来(?:做|执行|推进))(?:就行|吧)?$/u,
  acceptor: /^(?:我|你)(?:自己|来)?验收(?:就行|吧)?$/u,
};

function updateTaskEvidence(fields, text) {
  for (const part of clauses(text)) {
    const phrase = part.replace(supplement, '');
    const match = label.exec(phrase);
    if (match) {
      const value = match[2].trim();
      const fieldName = fieldOf[match[1]];
      // 语气词前缀（就/随便/大概）后接明确口径（弄弄就行/能…就行）是明确标准而非 tentative；
      // 其余模糊表达（大概月底/暂定…/问句）仍记 answered。
      const explicitStandard = fieldName === 'standard' && naturalFields.standard.test(value);
      const state = !value || unresolved.test(value) ? 'pending'
        : (explicitStandard || !tentative.test(value)) ? 'satisfied' : 'answered';
      fields.set(fieldName, state);
      continue;
    }
    if (/^(?:不是|别|不用|不要|不需要|假如|如果|不是说)/u.test(phrase)) continue;
    const content = phrase.replace(/^(?:可能|也许|大概)\s*/u, '').replace(namedTask, '');
    for (const [field, rule] of Object.entries(evidenceRules)) {
      const explicitStandard = field === 'standard' && naturalFields.standard.test(content) &&
        !/^(?:可能|也许)/u.test(phrase) && !/[？?]$/u.test(phrase);
      if (naturalFields[field]?.test(content) || (!/[？?]/u.test(content) && rule.test(content))) {
        fields.set(field, !explicitStandard && tentative.test(phrase) ? 'answered' : 'satisfied');
      }
    }
  }
}

const noGaps = () => ({ ok: true, triggered: false, basis: 'rule', gaps: [], questions: [] });
function gapResult(fields, triggered = true, narrowSlots = null) {
  const status = field => fields.get(field) || 'pending';
  const narrow = narrowSlots ? new Set(narrowSlots) : null;
  const gaps = slots.filter(([slot]) => !narrow || narrow.has(slot)).map(([slot, defaultQuestion]) => {
    if (slot !== 'owner') {
      const state = status(slot);
      return { slot, state, missing: state !== 'satisfied', question: state === 'pending' ? defaultQuestion : null };
    }
    const executor = status('executor'), acceptor = status('acceptor');
    const state = executor === 'satisfied' && acceptor === 'satisfied' ? 'satisfied' :
      executor === 'pending' && acceptor === 'pending' ? 'pending' : 'answered';
    // A combined slot can be partially answered. Ask only about its pending role.
    const question = state === 'pending' ? defaultQuestion : executor === 'pending' ? '谁负责推进？' :
      acceptor === 'pending' ? '最后由谁验收？' : null;
    return { slot, state, missing: state !== 'satisfied', question, roles: { executor, acceptor } };
  });
  return { ok: true, triggered, basis: 'rule', gaps,
    questions: triggered ? gaps.map(row => row.question).filter(Boolean).slice(0, 3) : [] };
}

export function screenGaps({ text, context = '' } = {}) {
  if (typeof text !== 'string' || !text.trim() || text.length > 2000 || typeof context !== 'string' || context.length > 2000) {
    return { ok: false, code: 'invalid_input', triggered: false, gaps: [], questions: [] };
  }
  const followsTask = isTaskSupplement(text) && isTaskRequest(context);
  if (!isTaskRequest(text) && !followsTask) return noGaps();
  // 产出类指令：用户要的是文件。已给标题/内容 → 不缺件（直接交给工具生成）；
  // 未给内容 → 只问"给谁用"一个必要槽，不问验收人/预算/顾虑。
  const artifact = artifactIntent.test(text);
  if (artifact && artifactContent.test(text)) return noGaps();
  const fields = new Map();
  if (followsTask) updateTaskEvidence(fields, context);
  updateTaskEvidence(fields, text);
  if (artifact) return gapResult(fields, true, ['need']);
  return gapResult(fields);
}

// Rebuild only from the current owner/conversation history. Each new request
// owns a fresh set of fields. An unrelated turn neither answers nor asks.
const returnToTask = /^(?:回到|切回|继续聊)(?:之前的|刚才的)?(.{1,50})(?:[。！？?!]|$)/u;
const taskName = /(?:任务|项目)[：:\s]*([A-Za-z][A-Za-z0-9_-]{0,19})(?![A-Za-z0-9_-])/iu;

function matchingTasks(selector, tasks) {
  const name = taskName.exec(selector)?.[1].toLowerCase();
  if (name) return tasks.filter(task => task.name === name);
  const subject = selector.replace(/^(?:是|我说的是)/u, '').replace(/[。？！!?.]+$/u, '').trim();
  const label = subject.replace(/(?:装修|项目|任务|交付)+$/u, '').trim();
  if (label.length >= 2) {
    return tasks.filter(task => task.subject.includes(label));

  }
  const topics = taskTopics.filter(pattern => pattern.test(subject));
  return tasks.filter(task => topics.length && topics.every(topic => task.topics.includes(topic)));
}

export function trackTaskGaps(userTurns) {
  let active = null;
  let relevant = false;
  let scopeStart = null;
  const tasks = [];
  let ambiguous = false;
  let selection = null;
  for (const [index, value] of userTurns.entries()) {
    relevant = false;
    ambiguous = false;
    if (typeof value !== 'string' || value.length > 2000) {
      active = null;
      continue;
    }
    const text = value.trim();
    const returning = returnToTask.exec(text)?.[1];
    const answer = selection && text.length <= 32 && !isTaskRequest(text) && !newTask.test(text) && !isTaskSupplement(text);
    const matched = returning ? matchingTasks(returning, tasks) : answer ? matchingTasks(text, selection) : [];
    if (returning || (answer && matched.length)) {
      scopeStart = index;
      active = matched.length === 1 ? matched[0] : null;
      selection = active ? null : matched.length ? matched : tasks;
      if (active) {
        active.priorTurns = active.evidence.slice();
        relevant = true;
      } else {
        ambiguous = true;
      }
      continue;
    }
    const switched = newTask.test(text);
    if (switched) {
      selection = null;
      active = null;
      scopeStart = index;
    }
    const request = isTaskRequest(text);
    const topics = taskTopics.filter(pattern => pattern.test(text));
    const otherTopic = active && topics.length && !topics.some(topic => active.topics.includes(topic));
    const continuation = active && !otherTopic && resume.test(text);
    // 产出类指令（做 PPT/写报告/整理表格）且已给标题/内容：这是"要文件"不是"执行任务"，
    // 不建缺件任务、不追问（直接把原文交给工具层生成）。
    if (request && !continuation && artifactIntent.test(text) && artifactContent.test(text)) {
      selection = null;
      active = null;
      relevant = false;
      continue;
    }
    if (request && !continuation) {
      if (active || scopeStart !== null) scopeStart = index;
      selection = null;
      active = { fields: new Map(), topics, subject: clauses(text).filter(part => !label.test(part)).join(' '), name: taskName.exec(text)?.[1].toLowerCase(), evidence: [], priorTurns: [] };
      tasks.push(active);
      relevant = true;
    }
    if (!active || (!request && !continuation && otherTopic)) continue;
    const updates = new Map();
    updateTaskEvidence(updates, text);
    for (const [field, state] of updates) active.fields.set(field, state);
    if (updates.size || request) active.evidence.push(text);
    relevant ||= !!continuation || updates.size > 0;
  }
  if (ambiguous) return { ...noGaps(), triggered: true, scopeStart,
    questions: ['你想接着聊哪一个任务？请说一下任务名称。'] };
  return { ...(active ? gapResult(active.fields, relevant) : noGaps()), scopeStart,
    ...(active?.priorTurns.length ? { priorTurns: active.priorTurns.slice(-10) } : {}) };
}

export async function detectGaps(input = {}) {
  const baseline = screenGaps(input || {});
  if (!baseline.triggered || typeof input?.llm?.run !== 'function' || !baseline.questions.length) return baseline;
  // Model may suggest wording, never erase a missing slot without rule evidence.
  try {
    const response = await input.llm.run({prompt:gapDetectPrompt(),input:{text:input.text,context:input.context || '',missing:baseline.gaps.filter(row => row.missing).map(row => row.slot)}});
    if (!response?.ok || typeof response.text !== 'string' || response.text.length > 4000) return baseline;
    const {gaps} = JSON.parse(response.text);
    // Keep the deterministic questions as the presentation authority. Model notes are diagnostic only.
    if (!Array.isArray(gaps) || gaps.length > slots.length) return baseline;
    const confirmed = new Set(baseline.gaps.filter(row => row.missing).map(row => row.slot));
    const slotsMatched = gaps.filter(row => row?.missing === true && confirmed.has(row.slot)).map(row => row.slot);
    return {...baseline,modelAgreement:[...new Set(slotsMatched)]};
  } catch { return baseline; }
}
