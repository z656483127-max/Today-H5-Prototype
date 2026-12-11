// contracts/askCardV2.js —— QA 卡 v2 提问结构的共享契约（shared-contract，QA-ANSWER-PROTOCOL-20261206 第二节/四）。
// 纯函数零依赖：规范化（1–3 题 / select/multi/text/time / 2–10 选项 / allowOther 恒真 / skipLabel / collects）、
// 结构化答案校验（协议第四节表格）、答案 → 可读文本拼法。
// 被 L2 判断（application/askUser 重导出）与 L4 编排（application/asks、collect/facts/ask）共用，
// 避免 L4→L2 跨级边；旧入参转换逻辑内联在此（不反向依赖 askUser.js）。
export const QA_V2_VERSION = 2;
export const QA_V2_TYPES = ['select', 'multi', 'text', 'time'];
// 旧枚举名别名（向后兼容已生成的旧值）：single→select、multiple→multi。
// 新生成一律用 select/multi（协议 QA-ANSWER-PROTOCOL-20261206 §2）；规范化后统一输出规范名。
export const QA_V2_TYPE_ALIASES = { single: 'select', multiple: 'multi' };
export const QA_V2_MAX_TITLE = 300;
export const QA_V2_MAX_OTHER = 500;
export const QA_V2_MAX_QUESTIONS = 3;
export const QA_V2_MAX_OPTIONS = 10;
export const QA_V2_MIN_OPTIONS = 2;
export const QA_V2_COLLECTS = ['object', 'content', 'cadence', 'time', 'timezone', 'condition'];
export const QA_V2_DEFAULT_SKIP_LABEL = '跳过';
export const QA_V2_SKIP_LABEL_MAX = 20;

const invalid = (error) => ({ ok: false, code: 'invalid_input', error });
const isV2Type = (t) => QA_V2_TYPES.includes(t);
const isIsoTime = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && Number.isFinite(Date.parse(v));

function normalizeOptionV2(raw) {
  if (typeof raw === 'string') {
    const label = raw.trim();
    return label ? { ok: true, value: { id: label, label } } : { ok: false, error: '必须是非空字符串或 {id,label} 对象' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '必须是 {id,label} 对象或字符串' };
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

// 选项规范化（v2：2–10 项；字符串或 {id,label,description}；id 题内唯一）。
function normalizeV2Options(raw, label) {
  if (raw === undefined || raw === null) return { ok: true, options: [] };
  if (!Array.isArray(raw)) return invalid(label + ' options 必须是数组');
  if (raw.length > QA_V2_MAX_OPTIONS) return invalid(label + ' options 最多 ' + QA_V2_MAX_OPTIONS + ' 项');
  const options = [];
  const ids = new Set();
  for (let i = 0; i < raw.length; i += 1) {
    const option = normalizeOptionV2(raw[i]);
    if (!option.ok) return invalid(label + ' options[' + i + '] ' + option.error);
    if (ids.has(option.value.id)) return invalid(label + ' options[' + i + '] 的 id 重复：' + option.value.id);
    ids.add(option.value.id);
    options.push(option.value);
  }
  return { ok: true, options };
}

// 单题规范化：title ≤300；select/multi 必须有 2–10 个选项；text/time 不得带选项；allowOther 恒真。
function normalizeV2Question(raw, index) {
  const label = 'questions[' + index + ']';
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid(label + ' 必须是对象');
  const titleRaw = typeof raw.title === 'string' ? raw.title : raw.question;
  const title = typeof titleRaw === 'string' ? titleRaw.trim() : '';
  if (!title) return invalid(label + ' title 必须是非空字符串');
  if (title.length > QA_V2_MAX_TITLE) return invalid(label + ' title 最多 ' + QA_V2_MAX_TITLE + ' 个字符');
  // 旧枚举名别名兼容：single→select、multiple→multi（历史旧值不拒，输出统一规范名）。
  let type = raw.type === undefined ? ((raw.options && raw.options.length) ? 'select' : 'text') : raw.type;
  if (typeof type === 'string') type = QA_V2_TYPE_ALIASES[type] || type;
  if (!isV2Type(type)) return invalid(label + ' type 只能是 ' + QA_V2_TYPES.join('/'));
  const normalized = normalizeV2Options(raw.options, label);
  if (!normalized.ok) return normalized;
  const options = normalized.options;
  if ((type === 'select' || type === 'multi') && options.length < QA_V2_MIN_OPTIONS) {
    return invalid(label + ' select/multi 至少 ' + QA_V2_MIN_OPTIONS + ' 个选项');
  }
  if ((type === 'text' || type === 'time') && options.length) {
    return invalid(label + ' text/time 不得带选项');
  }
  return { ok: true, value: { qid: 'q' + (index + 1), type, title, options, allowOther: true, otherMaxLength: QA_V2_MAX_OTHER } };
}

// 旧入参 {question, options, allowFreeText} 的旧规则校验（内联自 askUser.buildAskUser，2–6 选项）。
function legacySingleQuestion(input) {
  const question = typeof input.question === 'string' ? input.question.trim() : '';
  if (!question) return invalid('question 必须是非空字符串');
  if (question.length > QA_V2_MAX_TITLE) return invalid('question 最多 ' + QA_V2_MAX_TITLE + ' 个字符');
  if (input.allowFreeText !== undefined && typeof input.allowFreeText !== 'boolean') return invalid('allowFreeText 必须是布尔值');
  const allowFreeText = input.allowFreeText === undefined ? true : input.allowFreeText;
  let options = [];
  const raw = input.options;
  if (raw !== undefined && raw !== null) {
    if (!Array.isArray(raw)) return invalid('options 必须是数组');
    if (raw.length > 6) return invalid('options 最多 6 项');
    if (raw.length === 1) return invalid('options 要么不传，要么至少 2 项');
    const ids = new Set();
    for (let i = 0; i < raw.length; i += 1) {
      const option = normalizeOptionV2(raw[i]);
      if (!option.ok) return invalid('options[' + i + '] ' + option.error);
      if (ids.has(option.value.id)) return invalid('options[' + i + '] 的 id 重复：' + option.value.id);
      ids.add(option.value.id);
      options.push(option.value);
    }
    if (!options.length && !allowFreeText) return invalid('没有选项时必须允许自由文本');
  }
  return { ok: true, question, options };
}

// 提问结构 v2 入口：新形状 {questions:[{title,type,options}], skipLabel?, collects?}
// 与旧形状 {question, options, allowFreeText} 都接受（协议第二节"向后兼容"）。
export function normalizeAskInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('提问参数必须是对象');
  let rawQuestions;
  if (Array.isArray(input.questions)) {
    if (input.question !== undefined && input.question !== null) return invalid('questions 与 question 不能同时提供');
    rawQuestions = input.questions;
  } else if (typeof input.question === 'string') {
    const legacy = legacySingleQuestion(input);
    if (!legacy.ok) return legacy;
    rawQuestions = [{
      title: legacy.question,
      type: legacy.options.length ? 'select' : 'text',
      options: legacy.options,
    }];
  } else {
    return invalid('需要 questions 数组或 question 字符串');
  }
  if (!rawQuestions.length || rawQuestions.length > QA_V2_MAX_QUESTIONS) {
    return invalid('一次提问 1 到 ' + QA_V2_MAX_QUESTIONS + ' 题');
  }
  const questions = [];
  for (let i = 0; i < rawQuestions.length; i += 1) {
    const q = normalizeV2Question(rawQuestions[i], i);
    if (!q.ok) return q;
    questions.push(q.value);
  }
  let skipLabel = QA_V2_DEFAULT_SKIP_LABEL;
  if (input.skipLabel !== undefined && input.skipLabel !== null) {
    if (typeof input.skipLabel !== 'string' || !input.skipLabel.trim()) return invalid('skipLabel 必须是非空字符串');
    const trimmed = input.skipLabel.trim();
    if (trimmed.length > QA_V2_SKIP_LABEL_MAX) return invalid('skipLabel 最多 ' + QA_V2_SKIP_LABEL_MAX + ' 个字符');
    skipLabel = trimmed;
  }
  let collects = null;
  if (input.collects !== undefined && input.collects !== null && input.collects !== '') {
    if (!QA_V2_COLLECTS.includes(input.collects)) return invalid('collects 只能是 ' + QA_V2_COLLECTS.join('/'));
    collects = input.collects;
  }
  return { ok: true, ask: { version: QA_V2_VERSION, questions, skipLabel, collects } };
}

// 旧选项卡数组（buildGapAsks 输出）→ v2 结构（服务端统一入口，qid 按序生成）。
export function legacyAsksToV2(asks = []) {
  if (!Array.isArray(asks)) return { ok: false, code: 'invalid_input', error: 'asks 必须是数组' };
  if (!asks.length || asks.length > QA_V2_MAX_QUESTIONS) return { ok: false, code: 'invalid_input', error: '一次提问 1 到 ' + QA_V2_MAX_QUESTIONS + ' 题' };
  return normalizeAskInput({
    questions: asks.map((a) => ({
      title: typeof (a && a.question) === 'string' ? a.question : '',
      type: (a && Array.isArray(a.options) && a.options.length) ? 'select' : 'text',
      options: a && Array.isArray(a.options) ? a.options : [],
    })),
  });
}

// v2 → 旧字段（过渡期：旧前端 renderClarifyAsks 照旧读 ask.question/options；新组件上线后删；TODO 2026-12-11, owner: 前端线）。
export function v2ToLegacyAsks(ask) {
  const questions = (ask && Array.isArray(ask.questions)) ? ask.questions : [];
  return questions.map((q) => ({
    question: q.title,
    options: Array.isArray(q.options) ? q.options : [],
    allowFreeText: true,
    key: q.qid,
    required: false,
  }));
}

// 结构化答案校验（协议第四节表格）：qid 归属、每题一条、select 0–1 / multi 0–N、
// id 必须在该题 options、other/text ≤500、time 合法 ISO、每题至少有一样内容。
export function validateAskAnswers(ask, answers) {
  const questions = (ask && Array.isArray(ask.questions)) ? ask.questions : [];
  const byQid = new Map(questions.map((q) => [q.qid, q]));
  if (!Array.isArray(answers) || !answers.length) {
    return { ok: false, code: 'ask.invalid_answer', error: 'answers 至少一条' };
  }
  const seen = new Set();
  for (let i = 0; i < answers.length; i += 1) {
    const a = answers[i];
    const label = 'answers[' + i + ']';
    if (!a || typeof a !== 'object' || Array.isArray(a)) return { ok: false, code: 'ask.invalid_answer', error: label + ' 必须是对象' };
    if (typeof a.qid !== 'string' || !byQid.has(a.qid)) {
      return { ok: false, code: 'ask.invalid_answer', error: label + ' qid 不属于该提问' };
    }
    if (seen.has(a.qid)) return { ok: false, code: 'ask.invalid_answer', error: label + ' 每题最多一条答案' };
    seen.add(a.qid);
    const q = byQid.get(a.qid);
    if (a.optionIds !== undefined && a.optionIds !== null) {
      if (!Array.isArray(a.optionIds) || a.optionIds.some((id) => typeof id !== 'string')) {
        return { ok: false, code: 'ask.invalid_answer', error: label + ' optionIds 必须是字符串数组' };
      }
      if (q.type === 'text' || q.type === 'time') {
        if (a.optionIds.length) return { ok: false, code: 'ask.invalid_answer', error: label + ' text/time 不得带 optionIds' };
      } else if (q.type === 'select' && a.optionIds.length > 1) {
        return { ok: false, code: 'ask.invalid_answer', error: label + ' select 最多选一个' };
      }
      const ids = new Set(q.options.map((o) => o.id));
      for (const id of a.optionIds) {
        if (!ids.has(id)) return { ok: false, code: 'ask.invalid_answer', error: label + ' optionIds 含该题之外的选项：' + id };
      }
    }
    if (a.other !== undefined && a.other !== null) {
      if (typeof a.other !== 'string' || a.other.length > QA_V2_MAX_OTHER) {
        return { ok: false, code: 'ask.invalid_answer', error: label + ' other 最多 ' + QA_V2_MAX_OTHER + ' 字' };
      }
      if (!a.other.trim()) return { ok: false, code: 'ask.invalid_answer', error: label + ' other 不能是空串' };
    }
    if (a.text !== undefined && a.text !== null) {
      if (q.type !== 'text') return { ok: false, code: 'ask.invalid_answer', error: label + ' 只有 text 题可填 text' };
      if (typeof a.text !== 'string' || a.text.length > QA_V2_MAX_OTHER) {
        return { ok: false, code: 'ask.invalid_answer', error: label + ' text 最多 ' + QA_V2_MAX_OTHER + ' 字' };
      }
      if (!a.text.trim()) return { ok: false, code: 'ask.invalid_answer', error: label + ' text 不能是空串' };
    }
    if (a.time !== undefined && a.time !== null) {
      if (q.type !== 'time') return { ok: false, code: 'ask.invalid_answer', error: label + ' 只有 time 题可填 time' };
      if (!isIsoTime(a.time)) return { ok: false, code: 'ask.invalid_answer', error: label + ' time 必须是合法 ISO 时间' };
    }
    const filled = (Array.isArray(a.optionIds) && a.optionIds.length)
      || typeof a.other === 'string' || typeof a.text === 'string' || typeof a.time === 'string';
    if (!filled) return { ok: false, code: 'ask.invalid_answer', error: label + ' 每题至少有选项/other/text/time 之一' };
  }
  return { ok: true };
}

// 答案 → 可读文本（与前端 qa-card.js 拼法一致，作"照旧发送的那条用户消息"）。
export function answerTextOf(ask, answers = []) {
  const questions = (ask && Array.isArray(ask.questions)) ? ask.questions : [];
  const byQid = new Map(questions.map((q) => [q.qid, q]));
  const parts = [];
  for (const a of Array.isArray(answers) ? answers : []) {
    if (!a || typeof a !== 'object') continue;
    const q = byQid.get(a.qid);
    if (!q) continue;
    let body = '';
    if (q.type === 'select' || q.type === 'multi') {
      const labels = (Array.isArray(a.optionIds) ? a.optionIds : [])
        .map((id) => { const o = q.options.find((x) => x.id === id); return o ? o.label : id; });
      if (labels.length) body = labels.join('、');
      if (typeof a.other === 'string' && a.other) body = body ? body + '；其他：' + a.other : '其他：' + a.other;
    } else if (q.type === 'text' && typeof a.text === 'string') {
      body = a.text;
    } else if (q.type === 'time' && typeof a.time === 'string') {
      body = a.time;
    } else if (typeof a.other === 'string' && a.other) {
      body = a.other;
    }
    if (!body) continue;
    // 标题自带问号（如"想几点提醒你？"）不重复追加。
    const mark = /[？?]$/.test(q.title) ? '' : '？';
    parts.push(q.title + mark + body);
  }
  return parts.join('；');
}
