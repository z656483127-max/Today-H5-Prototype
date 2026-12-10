// M3 画像「我对你的了解」（cc 2026-12-08，对标 Today profile.md 整段 / Honcho peer representation）。
// 规则画像（memory/profile.js buildProfiles）只把事实原文逐条拼起来；这里让模型把当前有效的事实写成几段自然语言。
// 防编造：每段必须标出依据的事实编号（只认清单内的），没有依据的段落丢掉；不推测、不评价、不写清单外的事。
// 失效：存储里记下依据事实的 id + 指纹（同 nightlySourceFingerprint），任何一条被改、删、过期 → 整份作废不展示，等重写。
// 本模块只放纯函数；模型调用与存取在 memory/summaryService.js（应用层门面 application/memorySummary.js）。

export const SUMMARY_PROFILE_ID = 'memory-summary';
// 画像专用的高敏补充词（cc 2026-12-08 交叉验证：T9 sensitivityOf 漏判「我在吃舍曲林，医生说吃半年」）。
// 只用于「不写进画像」这一处，宁严勿松：误判的后果只是这条不进画像（仍在记忆页、问到时检索得到）。
export const PROFILE_SENSITIVE_RE = /(医生|看病|药|处方|诊断|确诊|治疗|手术|住院|出院|怀孕|孕期|抑郁|焦虑症|癌|病史|心理咨询|精神科|身份证|护照|社保|公积金|银行卡|密码|房贷|车贷|欠款|借钱|负债|工资|收入|存款|股票|基金)/u;
const MAX_FACTS = 120;
const MAX_SECTIONS = 6;

// 进画像的事实：本人的、生效的、已说明或已确认的普通事实（禁忌、否认、夜间推断、助手承诺都不进）
export function summarySources(facts, now = Date.now()) {
  return (Array.isArray(facts) ? facts : []).filter((f) => f && f.factId && typeof f.text === 'string' && f.text.trim() &&
    ['fact', 'goal', undefined, null].includes(f.type) && (f.subject || 'self') === 'self' && ['stated', 'confirmed'].includes(f.certainty || 'stated') &&
    f.provenance !== 'nightly_inference' && (f.expiresAt == null || f.expiresAt > now)).slice(-MAX_FACTS);
}

export function summaryPrompt(facts) {
  const list = facts.map((f, i) => 'm' + (i + 1) + '：' + (f.type === 'goal' || f.goal === true ? '【目标】' : '') + String(f.text).replace(/\s+/g, ' ').slice(0, 200)).join('\n');
  return [
    { role: 'system', content: '你在为一个人写「我对你的了解」，他自己会在记忆页看到。依据只有下面这些记忆条目。\n' +
      '按主题分 2–6 段（例如：生活与家人、工作、健康与饮食、习惯与偏好、近期在做的事），每段 1–3 句，用第二人称「你」，平实具体。\n' +
      '每段都要标出依据的条目编号。只写条目里有的，不推测性格、不评价、不补充条目以外的事；同一件事条目之间矛盾时写较新的（编号大的较新）。\n' +
      '条目标了「目标」的是他长期在追的事（如减肥、备考、存钱），可以单独成段写清进度与期限，但只写条目里有的事实。\n' +
      '只输出 JSON：{"sections":[{"title":"短标题","text":"…","basis":["m1","m3"]}]}' },
    { role: 'user', content: '记忆条目：\n' + list },
  ];
}

// 只接受清单内编号；没依据的段落丢掉；最多 6 段
export function parseSummary(value, facts) {
  const rows = value && Array.isArray(value.sections) ? value.sections : [];
  const out = [];
  for (const r of rows) {
    if (!r || typeof r.text !== 'string' || !r.text.trim()) continue;
    const basis = [...new Set((Array.isArray(r.basis) ? r.basis : []).map((id) => {
      const m = typeof id === 'string' ? id.trim().match(/^m(\d{1,3})$/) : null;
      const f = m ? facts[Number(m[1]) - 1] : null;
      return f ? f.factId : null;
    }).filter(Boolean))];
    if (!basis.length) continue;
    out.push({ title: typeof r.title === 'string' ? r.title.trim().slice(0, 20) : '', text: r.text.replace(/\s+/g, ' ').trim().slice(0, 400), basis });
    if (out.length >= MAX_SECTIONS) break;
  }
  return out;
}

export function summaryText(sections) {
  return sections.map((s) => (s.title ? s.title + '：' : '') + s.text).join('\n');
}
