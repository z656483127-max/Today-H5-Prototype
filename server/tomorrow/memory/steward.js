// P1 记忆管家（cc 2026-12-08，AGENT-ROLES 方案 §P1；用户决定：高敏与槽位改模型判断、规则兜底）【shared-contract，纯函数零依赖】
// 并进每轮那次后台维护调用（memory/maintenance.js），不新增调用次数：
//   「敏感度」——给还没标过的记忆条目逐条标敏感类别（健康/财务/证件/他人隐私/亲密关系/普通）；标完写回条目，
//               画像、常驻、索引按标签排除高敏（规则 PROFILE_SENSITIVE_RE / T9 只在没标签时兜底）。
//   「规则复核」——规则槽位（城市/工作/称呼/饮食/我的X是Y）按新说法把旧条目判了失效；模型复核这次判得对不对，
//               判错的恢复（先规则、再模型：规则给出快速结果，模型纠偏）。
export const SENSITIVITY_LEVELS = Object.freeze(['normal', 'health', 'finance', 'identity', 'others', 'intimate']);
export const SENSITIVITY_LABEL = Object.freeze({ normal: '普通', health: '健康', finance: '财务', identity: '证件/账号', others: '他人隐私', intimate: '亲密关系' });
export const MAX_LABELS_PER_CALL = 20;
export const MAX_REVIEWS_PER_CALL = 5;

const line = (t, n = 200) => String(t || '').replace(/\s+/g, ' ').slice(0, n);

export const LABEL_TASK = '「敏感度」：给 s 编号的每条记忆标一个类别。health=身体或心理健康（病、伤、症状、用药、就医、体检、怀孕、心理状态差到影响生活）；' +
  'finance=具体的钱（收入、存款、负债、贷款、投资金额、账户）；identity=证件号、账号、密码、住址门牌这类能定位或冒用他的信息；' +
  'others=别人的私事（家人朋友同事的病、婚恋、财务、纠纷）；intimate=性与亲密关系细节；其余（城市、职业、爱好、口味、家庭成员概况、日程）都是 normal。' +
  '只看这条本身说的内容；拿不准时偏向敏感（标错成敏感只是不写进画像，标错成普通会被常驻发送）。';

export const REVIEW_TASK = '「规则复核」：规则因为 r 编号里的「新说法」把「旧条目」判成了过时。判断规则判得对不对：' +
  '新说法和旧条目说的是同一件事、并且明确换了（城市、工作、称呼、计划变了）→ valid=true；' +
  '说的不是同一件事（比如一个是住在哪、一个是在哪家公司上班；一个是自己、一个是别人；一个是长期、一个是出差或临时）→ valid=false。';

export function labelSection(facts) {
  return '待标敏感度的记忆：\n' + facts.map((f, i) => 's' + (i + 1) + '：' + line(f.text)).join('\n');
}
export function reviewSection(reviews) {
  return '待复核的规则判定：\n' + reviews.map((r, i) => 'r' + (i + 1) + '：新说法「' + line(r.newText, 160) + '」→ 旧条目「' + line(r.oldText, 160) + '」').join('\n');
}

// 只认清单内编号与合法类别；没标到的条目留空（下次再标），不猜
export function parseLabels(value, facts) {
  const rows = value && Array.isArray(value.labels) ? value.labels : [];
  const out = new Map();
  for (const r of rows) {
    const m = r && typeof r.id === 'string' ? r.id.trim().match(/^s(\d{1,3})$/) : null;
    const f = m ? facts[Number(m[1]) - 1] : null;
    const level = r && typeof r.level === 'string' ? r.level.trim().toLowerCase() : '';
    if (f && SENSITIVITY_LEVELS.includes(level) && !out.has(f.factId)) out.set(f.factId, level);
  }
  return [...out].map(([factId, level]) => ({ factId, level }));
}

export function parseReviews(value, reviews) {
  const rows = value && Array.isArray(value.review) ? value.review : [];
  const out = new Map();
  for (const r of rows) {
    const m = r && typeof r.id === 'string' ? r.id.trim().match(/^r(\d{1,2})$/) : null;
    const item = m ? reviews[Number(m[1]) - 1] : null;
    if (item && typeof r.valid === 'boolean' && !out.has(item.oldFactId)) {
      out.set(item.oldFactId, { oldFactId: item.oldFactId, newFactId: item.newFactId, valid: r.valid, reason: typeof r.reason === 'string' ? r.reason.slice(0, 200) : '' });
    }
  }
  return [...out.values()];
}
