// 方式：把一句追问包装成可渲染的结构化提问；选择题选项来自六缺件固定槽位模板，自由文本兜底。
// 类型：L2 判断层纯判定，只产出“待前端渲染的提问结构”和“答复是否仍待回答”，不写盘、不发请求。
// 时间：每次追问现算；同一问题以用户最后一次答复为准，占位答复（待定/不知道/都行）不视为已答。
// 权重：缺件槽位优先（沿用 gapDetect 的排序与提问文案），选择题至少 2 项、至多 6 项，自由文本默认开放。
// 呈现：{ ok, ask: { question, options, allowFreeText } }；非法入参显式返回 { ok:false, code:'invalid_input', error }。

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;
const MAX_QUESTION_LENGTH = 300;
const MAX_ASKS = 3;

const invalid = error => ({ ok: false, code: 'invalid_input', error });

// 单条选项规范化：字符串按文案生成稳定 id；对象保留 id/label/description。
function normalizeOption(raw) {
  if (typeof raw === 'string') {
    const label = raw.trim();
    return label ? { ok: true, value: { id: label, label } } : { ok: false, error: '必须是非空字符串或 {id,label} 对象' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '必须是 {id,label} 对象或字符串' };
  }
  if (raw.id !== undefined && typeof raw.id !== 'string') return { ok: false, error: 'id 必须是字符串' };
  if (typeof raw.label !== 'string' || !raw.label.trim()) return { ok: false, error: 'label 必须是非空字符串' };
  const value = { id: raw.id === undefined ? '' : raw.id.trim(), label: raw.label.trim() };
  if (!value.id) value.id = value.label;
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') return { ok: false, error: 'description 必须是字符串' };
    const description = raw.description.trim();
    if (description) value.description = description;
  }
  return { ok: true, value };
}

function normalizeOptions(raw, allowFreeText) {
  if (raw === undefined || raw === null) {
    return allowFreeText ? { ok: true, options: [] } : invalid('没有选项时必须允许自由文本');
  }
  if (!Array.isArray(raw)) return invalid('options 必须是数组');
  if (raw.length > MAX_OPTIONS) return invalid('options 最多 ' + MAX_OPTIONS + ' 项');
  // 选项是“选一个/选几个”的封闭集合，只有一项时与自由文本重复，显式拒绝并要求要么不传、要么给足两项。
  if (raw.length === 1) return invalid('options 要么不传，要么至少 2 项');
  const options = [];
  const ids = new Set();
  for (let index = 0; index < raw.length; index += 1) {
    const option = normalizeOption(raw[index]);
    if (!option.ok) return invalid('options[' + index + '] ' + option.error);
    if (ids.has(option.value.id)) return invalid('options[' + index + '] 的 id 重复：' + option.value.id);
    ids.add(option.value.id);
    options.push(option.value);
  }
  if (!options.length && !allowFreeText) return invalid('没有选项时必须允许自由文本');
  return { ok: true, options };
}

// 结构化提问：单一问题 + 选项 + 是否允许自由文本。选项经规范化后返回，前端可直接渲染。
export function buildAskUser(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('提问参数必须是对象');
  const question = typeof input.question === 'string' ? input.question.trim() : '';
  if (!question) return invalid('question 必须是非空字符串');
  if (question.length > MAX_QUESTION_LENGTH) return invalid('question 最多 ' + MAX_QUESTION_LENGTH + ' 个字符');
  if (input.allowFreeText !== undefined && typeof input.allowFreeText !== 'boolean') {
    return invalid('allowFreeText 必须是布尔值');
  }
  const allowFreeText = input.allowFreeText === undefined ? true : input.allowFreeText;
  const normalized = normalizeOptions(input.options, allowFreeText);
  if (!normalized.ok) return normalized;
  return { ok: true, ask: { question, options: normalized.options, allowFreeText } };
}

const boundary = /^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu;
const placeholder = /^(?:待定|未知|不清楚|不知道|不确定|没有|暂无|未定|没定|随便|都行|都可以|你定|你看着办|听你的|看情况|再说|再说吧|回头再说|以后再说|还没想好|再想想|再考虑|无所谓|嗯+|哦+|啊+|额+|好的?|好的吧|行吧?|可以|收到|ok|OK|好)[吧嘛呀啊了呢]*$/iu;
const negatedUnknown = /^(?:(?:我|也|还|暂时|目前)\s*)?(?:不|没)(?:知道|清楚|确定|想好|想清楚|考虑好)/u;
const prefix = /^(?:嗯+|哦+|啊+|额+|好|行|收到|ok|OK)[\s\p{P}\p{S}]+/iu;

function isPlaceholder(core) {
  if (!core) return true;
  if (placeholder.test(core) || negatedUnknown.test(core)) return true;
  const lead = prefix.exec(core);
  if (!lead) return false;
  const rest = core.slice(lead[0].length).trim();
  return !!rest && (placeholder.test(rest) || negatedUnknown.test(rest));
}

// 判断用户回复是否仍“待回答”：非字符串、空串、纯标点、占位答复（待定/不知道/都行/随便…）
// 都算未回答（true）；有实质内容的回复算已回答（false）。
// 传入 ask 时先做选项匹配：原样点选或复述某个选项 id/label 即视为已回答。
export function isAskUserPending(answer, ask) {
  if (typeof answer !== 'string') return true;
  const text = answer.trim();
  const core = text.replace(boundary, '');
  if (!core) return true;
  if (Array.isArray(ask?.options)) {
    const picked = ask.options.some(option => {
      if (!option || typeof option !== 'object') return false;
      const id = typeof option.id === 'string' ? option.id : '';
      const label = typeof option.label === 'string' ? option.label : '';
      return (!!id && (text === id || core === id)) || (!!label && text === label);
    });
    if (picked) return false;
  }
  return isPlaceholder(core);
}

// 六缺件槽位的结构化选项模板（id 稳定，前端可做埋点/回填；label 为展示文案）。
const gapOptions = {
  standard: [
    { id: 'standard.explicit', label: '我给出明确标准', description: '写明预算或必须满足的条件' },
    { id: 'standard.natural', label: '按常识判断', description: '简单弄弄就行，不额外设限' },
    { id: 'standard.reference', label: '参考以往做法' },
  ],
  owner: [
    { id: 'owner.self', label: '我负责，我自己验收' },
    { id: 'owner.self_executor', label: '我负责，别人验收' },
    { id: 'owner.self_acceptor', label: '别人负责，我验收' },
    { id: 'owner.undecided', label: '还没定' },
  ],
  need: [
    { id: 'need.self', label: '我自己用' },
    { id: 'need.family', label: '给家人或同事用' },
    { id: 'need.client', label: '给客户或外部用' },
  ],
  problem: [
    { id: 'problem.work', label: '工作上的问题' },
    { id: 'problem.life', label: '生活上的问题' },
    { id: 'problem.relation', label: '关系或沟通上的问题' },
  ],
  context: [
    { id: 'context.start', label: '刚起步，还没动' },
    { id: 'context.doing', label: '已经在做了' },
    { id: 'context.finishing', label: '快结束，只差收尾' },
  ],
  subtext: [
    { id: 'subtext.none', label: '没有额外要求' },
    { id: 'subtext.unsatisfied', label: '有顾虑，但还没说清' },
  ],
};

function gapRows(input) {
  if (Array.isArray(input)) return input;
  if (!input || typeof input !== 'object' || !Array.isArray(input.gaps)) return null;
  return input.gaps;
}

// 与 gapDetect 六缺件衔接：只把“仍缺且有待答问题”的槽位转成结构化提问，
// question 文案原样沿用 gapDetect（保持确定性提问为呈现权威），最多 3 问。
// 临时答复（state=answered，question=null）不重复追问；全部满足时返回空 asks。
export function buildGapAsks(input = {}) {
  const rows = gapRows(input);
  if (!rows) return { ok: false, code: 'invalid_input', asks: [], error: '需要 gapDetect 结果或其 gaps 数组' };
  const asks = [];
  for (const row of rows) {
    if (asks.length >= MAX_ASKS) break;
    if (!row || typeof row !== 'object') continue;
    if (row.missing !== true || typeof row.question !== 'string') continue;
    const question = row.question.trim();
    if (!question) continue;
    const built = buildAskUser({ question, options: gapOptions[row.slot], allowFreeText: true });
    if (!built.ok) continue;
    asks.push({ key: typeof row.slot === 'string' ? row.slot : 'gap', required: true, ...built.ask });
  }
  return { ok: true, asks };
}

// ── 11b QA 卡 v2（QA-ANSWER-PROTOCOL-20261206 第二节）────────────────────────────────
// 纯函数实现在 shared-contract（contracts/askCardV2.js）：L4 编排（application/asks / collect/facts/ask）
// 与其余消费方统一从那里导入，避免 L4→L2 跨级边。本模块保持零 import（冻结口径"纯判定模块"），
// 只在工具 schema 里按 QA_CARD_V2 开关内联 v2 口径（time 题型 / options ≤10 / title 必填）。

// 工具注册用 schema（type 枚举以 QA-ANSWER-PROTOCOL-20261206 第二节为准：select/multi/text/time；
// 旧名 single/multiple 由 contracts/askCardV2.js 校验器做别名兼容，schema 不再下发）：
// 一次调用提 1-3 个问题，选择题 options 最多 6 项且必须是 {id,label} 对象。
// QA_CARD_V2='1' 时按协议第二节扩展：type 增加 time、options 放宽到 10、title 必填。
export function askUserToolSchema(env = {}) {
  const optionSchema = {
    type: 'object',
    properties: {
      id: { type: 'string', description: '选项稳定标识' },
      label: { type: 'string', description: '选项展示文案' },
      description: { type: 'string', description: '可选补充说明' },
    },
    required: ['id', 'label'],
    additionalProperties: false,
  };
  const questionSchema = {
    type: 'object',
    properties: {
      key: { type: 'string', description: '问题稳定标识，英文蛇形，如 focus_area' },
      title: { type: 'string', description: '展示给用户的问题文案' },
      description: { type: 'string', description: '可选补充说明' },
      type: {
        type: 'string',
        description: env.QA_CARD_V2 === '1'
          ? 'select=单选, multi=多选, text=自由输入, time=时间'
          : 'select=单选, multi=多选, text=自由输入',
        enum: env.QA_CARD_V2 === '1' ? ['select', 'multi', 'text', 'time'] : ['select', 'multi', 'text'],
      },
      options: {
        type: 'array',
        description: env.QA_CARD_V2 === '1'
          ? 'select/multi 必填且至少 2 项、最多 10 项；每项为 {id,label} 对象'
          : 'select/multi 必填且至少 2 项、最多 6 项；每项为 {id,label} 对象',
        maxItems: env.QA_CARD_V2 === '1' ? 10 : MAX_OPTIONS,
        items: optionSchema,
      },
      required: { type: 'boolean', description: '是否必答' },
      allow_custom: { type: 'boolean', description: '是否允许自定义补充' },
      recommended_option_id: { type: 'string', description: '推荐选项 id' },
    },
    required: env.QA_CARD_V2 === '1' ? ['title', 'type'] : ['key', 'title', 'type'],
    additionalProperties: false,
  };
  return {
    type: 'function',
    function: {
      name: 'ask_user',
      description: '向用户提出结构化问题以澄清信息或确认方向。每个问题必须有 key、title 和 type；'
        + 'type 仅允许 select（单选）/ multi（多选）/ text（自由输入）' + (env.QA_CARD_V2 === '1' ? '/ time（时间）' : '') + '，禁止 multiple_choice、single_choice；'
        + '选择题 options 必须是 {id,label} 对象且最多 ' + (env.QA_CARD_V2 === '1' ? '10' : '6') + ' 个选项，禁止字符串。'
        + '一次调用只提一组问题（1-3 个），不要与其他工具混用。',
      parameters: {
        type: 'object',
        properties: {
          questions: {
            type: 'array',
            description: '问题列表，1-3 个',
            minItems: 1,
            maxItems: MAX_ASKS,
            items: questionSchema,
          },
          ...(env.QA_CARD_V2 === '1' ? { skipLabel: { type: 'string', description: '跳过按钮文案，默认「跳过」' }, collects: { type: 'string', description: '收集类别：object/content/cadence/time/timezone/condition' } } : {}),
        },
        required: ['questions'],
        additionalProperties: false,
      },
    },
  };
}
