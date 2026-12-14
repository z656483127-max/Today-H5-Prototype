// U8 记忆写入方权限矩阵（2026-12-11）：记忆只有四个系统写入方——对话 chat、记忆管家 steward、
// 夜间整理 nightly、导入 import。每个写入方能写什么（作用域 / 主体 / 置信 / 类型 / 来源性质 / 意图）写在
// WRITE_MATRIX 一张表里；越过自己的格子一律拒绝（code='forbidden'），并说清撞的是哪一格。
//
// 为什么需要它：【关于我自己】这一节现在有真实写入口了（见 memory/accomplishments.js），
// 如果谁都能往任意主体、任意来源性质上写，记忆页就分不清"他说的""我答应的""我猜的""我办成的"。
//   · 对话只能写"他亲口说的/明说记住的/它答应的"（provenance=user_statement）；
//   · 管家是后台维护方：能写标签、能记"它替你办成的事"（provenance=agent_accomplishment），不能替他否认；
//   · 夜间只能产"我猜的"派生推断（certainty=inferred + provenance=nightly_inference），且不能改写既有条目；
//   · 导入只能把文件里写明的话记成"他说的"（certainty=stated），不能替它自己记账。
//
// 口径（纯函数、零依赖，供 store 与读模型共用）：
//   · 没声明写入方（opts.writer 缺省）= 旧调用方，保持原行为不变（加性：不声明的路径一字不改）；
//   · 声明了写入方就必须过表；未知写入方直接拒绝（拼错的写入方不会被当成"没声明"放过）；
//   · 表只约束、不授权：声明写入方不会让一次写入比原来更宽松。
export const MEMORY_WRITERS = Object.freeze(['chat', 'steward', 'nightly', 'import']);

export const MEMORY_INTENTS = Object.freeze(['create', 'update', 'derive', 'label']);

export const MEMORY_SUBJECTS = Object.freeze(['self', 'agent', 'other']);

export const MEMORY_CERTAINTIES = Object.freeze(['stated', 'confirmed', 'inferred', 'denied']);

export const MEMORY_TYPES = Object.freeze(['fact', 'goal', 'taboo']);

export const MEMORY_SCOPES = Object.freeze(['global', 'task', 'theme']);

export const MEMORY_PROVENANCES = Object.freeze([
  'user_statement', // 他说的（对话 / 明说记住 / 导入文件里写明的）
  'nightly_inference', // 夜间整理推的"我猜的"，等确认
  'agent_accomplishment', // 它替你办成的事（任务完成 / 文件生成 / 提醒送达）
  'file_import', // 从文件读进来的
]);

const frozen = (row) => Object.freeze({
  ...row,
  intents: Object.freeze(row.intents),
  scopes: Object.freeze(row.scopes),
  subjects: Object.freeze(row.subjects),
  certainty: Object.freeze(row.certainty),
  types: Object.freeze(row.types),
  provenance: Object.freeze(row.provenance),
});

export const WRITE_MATRIX = Object.freeze({
  chat: frozen({
    label: '对话（他亲口说的 / 明说「记住」/ 它答应的）',
    intents: ['create', 'update'],
    scopes: ['global', 'task', 'theme'],
    subjects: ['self', 'agent', 'other'],
    certainty: ['stated', 'confirmed', 'denied'],
    types: ['fact', 'goal', 'taboo'],
    provenance: ['user_statement'],
  }),
  steward: frozen({
    label: '记忆管家（聊后维护 / 记忆标签 / 它替你办成的事 / 持续刷新既有条目）',
    intents: ['create', 'update', 'label'],
    scopes: ['global', 'task', 'theme'],
    // 「持续刷新」（memoryRefresh）只改 lastRefreshedAt/来源注记，不改变主体与置信——
    // 因此管家 update 允许所有主体与 stated/confirmed/inferred（denied 仍拒绝：否定依据不刷）。
    subjects: ['self', 'agent', 'other'],
    certainty: ['stated', 'confirmed', 'inferred'],
    types: ['fact', 'goal', 'taboo'],
    provenance: ['user_statement', 'agent_accomplishment'],
  }),
  nightly: frozen({
    label: '夜间整理（只产「我猜的」派生推断，等他确认）',
    intents: ['derive'],
    scopes: ['global'],
    subjects: ['self'],
    certainty: ['inferred'],
    types: ['fact'],
    provenance: ['nightly_inference'],
  }),
  import: frozen({
    label: '导入（把文件里写明的话读进记忆）',
    intents: ['create'],
    scopes: ['global'],
    subjects: ['self'],
    certainty: ['stated'],
    types: ['fact'],
    provenance: ['user_statement', 'file_import'],
  }),
});

const FIELD_LABEL = Object.freeze({
  intent: '写入意图',
  scope: '作用域',
  subject: '主体',
  certainty: '置信',
  type: '类型',
  provenance: '来源性质',
});

// 归一后的字段名 → 表里的列名（单复数不同，漏了就会把 undefined 当规则）。
const MATRIX_KEY = Object.freeze({
  intent: 'intents', scope: 'scopes', subject: 'subjects',
  certainty: 'certainty', type: 'types', provenance: 'provenance',
});

/** 写入方是否在表内（拼错的名字不算"没声明"）。 */
export function isMemoryWriter(writer) {
  return typeof writer === 'string' && Object.prototype.hasOwnProperty.call(WRITE_MATRIX, writer);
}

/** 把一次写入归一成表里的六格；缺省值必须与 store.save 的缺省一致（否则表判的和实写的不是一件事）。 */
export function normalizeWrite({
  intent = 'create', scope = 'global', subject = 'self', certainty = 'stated', type = 'fact', provenance = 'user_statement',
} = {}) {
  return {
    intent: MEMORY_INTENTS.includes(intent) ? intent : String(intent || ''),
    scope: MEMORY_SCOPES.includes(scope) ? scope : String(scope || ''),
    subject: MEMORY_SUBJECTS.includes(subject) ? subject : String(subject || 'self'),
    certainty: MEMORY_CERTAINTIES.includes(certainty) ? certainty : String(certainty || ''),
    type: MEMORY_TYPES.includes(type) ? type : String(type || ''),
    provenance: MEMORY_PROVENANCES.includes(provenance) ? provenance : String(provenance || ''),
  };
}

function forbid(writer, reason, facts) {
  const cell = FIELD_LABEL[reason] || reason;
  const got = facts && facts[reason] !== undefined ? '“' + facts[reason] + '”' : '';
  return {
    ok: false,
    object: 'error',
    code: 'forbidden',
    reason,
    writer,
    message: '写入方“' + writer + '”不得把这个' + cell + got + '写进记忆（越权）',
  };
}

/**
 * 记忆写入闸门。writer 缺省（没声明写入方）→ 放行（旧行为不变）。
 * @returns {{ok:true,writer:string|null,intent:string}|{ok:false,code:'forbidden',reason:string,message:string}}
 */
export function checkMemoryWrite(writer, { intent = 'create', fact = {} } = {}) {
  if (writer === undefined || writer === null || writer === '') return { ok: true, writer: null, intent };
  if (!isMemoryWriter(writer)) {
    return {
      ok: false, object: 'error', code: 'forbidden', reason: 'writer', writer,
      message: '未知的记忆写入方“' + String(writer) + '”（只有 ' + MEMORY_WRITERS.join(' / ') + '）',
    };
  }
  const facts = normalizeWrite({
    intent,
    scope: fact.scope,
    subject: fact.subject,
    certainty: fact.certainty,
    type: fact.type,
    provenance: fact.provenance,
  });
  const rule = WRITE_MATRIX[writer];
  for (const field of ['intent', 'scope', 'subject', 'certainty', 'type', 'provenance']) {
    if (rule[MATRIX_KEY[field]].includes(facts[field])) continue;
    return { ...forbid(writer, field, facts), allowed: rule[MATRIX_KEY[field]] };
  }
  return { ok: true, writer, intent: facts.intent };
}

/** 标签只有记忆管家能写（敏感度 / 主题 / 规则复核）。writer 缺省 → 放行（旧调用方）。 */
export function checkLabelWrite(writer) {
  if (writer === undefined || writer === null || writer === '') return { ok: true, writer: null };
  if (!isMemoryWriter(writer)) {
    return {
      ok: false, object: 'error', code: 'forbidden', reason: 'writer', writer,
      message: '未知的记忆写入方“' + String(writer) + '”（只有 ' + MEMORY_WRITERS.join(' / ') + '）',
    };
  }
  if (WRITE_MATRIX[writer].intents.includes('label')) return { ok: true, writer };
  return {
    ok: false, object: 'error', code: 'forbidden', reason: 'intent', writer,
    message: '写入方“' + writer + '”不得写记忆标签（标签与复核是记忆管家的事）',
  };
}

/** 只读导出：记忆页/运维看"谁能写什么"。深拷贝，调用方改不坏表。 */
export function writeMatrixSnapshot() {
  return MEMORY_WRITERS.map((writer) => {
    const rule = WRITE_MATRIX[writer];
    return {
      writer,
      label: rule.label,
      intents: [...rule.intents],
      scopes: [...rule.scopes],
      subjects: [...rule.subjects],
      certainty: [...rule.certainty],
      types: [...rule.types],
      provenance: [...rule.provenance],
    };
  });
}
