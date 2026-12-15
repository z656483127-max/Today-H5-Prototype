// M3 画像「我对你的了解」（cc 2026-12-08，对标 Today profile.md 整段 / Honcho peer representation）。
// 规则画像（memory/profile.js buildProfiles）只把事实原文逐条拼起来；这里让模型把当前有效的事实写成几段自然语言。
// 防编造：每段必须标出依据的事实编号（只认清单内的），没有依据的段落丢掉；不推测、不评价、不写清单外的事。
// 失效：存储里记下依据事实的 id + 指纹（同 nightlySourceFingerprint），任何一条被改、删、过期 → 整份作废不展示，等重写。
// 本模块只放纯函数；模型调用与存取在 memory/summaryService.js（应用层门面 application/memorySummary.js）。
// 提示词文案已集中到 prompts/maintenance.js（文本逐字未改）；这里 re-export 保持既有调用方与测试不变。
import { summaryPrompt } from '../prompts/maintenance.js';
import { eligibleUserFacts } from './factKind.js';

export { summaryPrompt };

export const SUMMARY_PROFILE_ID = 'memory-summary';
// 画像专用的高敏补充词（cc 2026-12-08 交叉验证：T9 sensitivityOf 漏判「我在吃舍曲林，医生说吃半年」）。
// 只用于「不写进画像」这一处，宁严勿松：误判的后果只是这条不进画像（仍在记忆页、问到时检索得到）。
export const PROFILE_SENSITIVE_RE = /(医生|看病|药|处方|诊断|确诊|治疗|手术|住院|出院|怀孕|孕期|抑郁|焦虑症|癌|病史|心理咨询|精神科|身份证|护照|社保|公积金|银行卡|密码|房贷|车贷|欠款|借钱|负债|工资|收入|存款|股票|基金)/u;
const MAX_FACTS = 120;
const MAX_SECTIONS = 6;
// R7.2 QA hotfix：模型有时把依据编号（m16 / m1、m16）写进正文；内部编号不进用户可见的画像文本。
const INLINE_CITATION_RE = /[（(]\s*m\d{1,3}(?:\s*[、,，]\s*m\d{1,3})*\s*[）)]/g;
export function stripSummaryCitations(text) {
  return String(text == null ? '' : text).replace(INLINE_CITATION_RE, '')
    .replace(/\s+([。，；：！？])/g, '$1').replace(/\s{2,}/g, ' ').trim();
}

// 进画像的事实：本人的、生效的、已说明或已确认的普通事实（禁忌、否认、夜间推断、助手承诺都不进）
export function summarySources(facts, now = Date.now()) {
  const base = (Array.isArray(facts) ? facts : []).filter((f) => f && f.factId && typeof f.text === 'string' && f.text.trim() &&
    ['fact', 'goal', undefined, null].includes(f.type) && (f.subject || 'self') === 'self' && ['stated', 'confirmed'].includes(f.certainty || 'stated') &&
    f.provenance !== 'nightly_inference' && (f.expiresAt == null || f.expiresAt > now));
  // P0-B：画像摘要的来源同样只吃「懂你层」eligible facts（排除 system_outcome/meta_test/黑名单碎片）。
  return eligibleUserFacts(base, { now, certainties: ['stated', 'confirmed'] }).slice(-MAX_FACTS);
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
    out.push({ title: typeof r.title === 'string' ? r.title.trim().slice(0, 20) : '', text: stripSummaryCitations(r.text.replace(/\s+/g, ' ')).slice(0, 400), basis });
    if (out.length >= MAX_SECTIONS) break;
  }
  return out;
}

export function summaryText(sections) {
  return sections.map((s) => (s.title ? s.title + '：' : '') + stripSummaryCitations(s.text)).join('\n');
}
