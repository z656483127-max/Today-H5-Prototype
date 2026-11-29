// B3 #41 权力-鼓励-压力八格（gateway 设计，仅自述映射，OWN）——诚实红线：推断路径默认 null
// （llmImplemented:false，绝不静默回退 mock），只有 L0 用户自述才映射八格标注。
// 八格 = 权力(高/低) × 鼓励(高/低) × 压力(高/低) 的 8 种配比；自述值为自由文本，
// 高/低判定规则：含 高|强|主导|重|大 → 高；含 低|弱|少|轻|淡 → 低；两者皆无 → 该维 unclear（无法标注）。
export const EIGHT_CELLS = {
  '高-高-低': '健康整合',
  '低-高-低': '讨好型',
  '高-低-低': '成就驱动',
  '低-低-低': '自由',
  '高-高-高': '高压服从',
  '低-低-高': '放养',
  '高-低-高': '孤立',
  '低-高-高': '忽视',
};
export const POWER_PRESSURE_MODEL = { llmImplemented: false };
export const POWER_PRESSURE_RULE = '权力-鼓励-压力八格（仅自述映射）· 推断未接入（llmImplemented:false），绝不静默 mock';

// 纯函数：classifyAxis(text) → 'high'|'low'|null（unclear）
export function classifyAxis(text) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t) return null;
  if (/高|强|主导|重|大|多/.test(t)) return 'high';
  if (/低|弱|少|轻|淡/.test(t)) return 'low';
  return null;
}

// 纯函数：powerPressureOf({cause}) → 快照（不改输入）
//   cause: L0 自述 {power, encouragement, pressure}（自由文本，可 null）
// 三轴全部可判 → cell 标注；任一轴 unclear 或缺失 → cell null（note 说明待补全）。
export function powerPressureOf(input = {}) {
  const c = (input && typeof input === 'object' && !Array.isArray(input)) ? (input.cause || {}) : {};
  const cause = (c && typeof c === 'object') ? c : {};
  const power = classifyAxis(cause.power);
  const encouragement = classifyAxis(cause.encouragement);
  const pressure = classifyAxis(cause.pressure);
  const anyStated = power !== null || encouragement !== null || pressure !== null;

  if (!anyStated) {
    return {
      object: 'powerPressure',
      rule: POWER_PRESSURE_RULE,
      llmImplemented: POWER_PRESSURE_MODEL.llmImplemented,
      axes: { power, encouragement, pressure },
      cell: null,
      note: '无自述：推断未接入，不为空态编造标注',
    };
  }
  if (power === null || encouragement === null || pressure === null) {
    return {
      object: 'powerPressure',
      rule: POWER_PRESSURE_RULE,
      llmImplemented: POWER_PRESSURE_MODEL.llmImplemented,
      axes: { power, encouragement, pressure },
      cell: null,
      note: '自述不完整（存在未判维度），八格标注待补全',
    };
  }
  const key = (power === 'high' ? '高' : '低') + '-' + (encouragement === 'high' ? '高' : '低') + '-' + (pressure === 'high' ? '高' : '低');
  const label = EIGHT_CELLS[key];
  return {
    object: 'powerPressure',
    rule: POWER_PRESSURE_RULE,
    llmImplemented: POWER_PRESSURE_MODEL.llmImplemented,
    axes: { power, encouragement, pressure },
    cell: { label, basis: '用户自述（L0 三力配比）' },
  };
}
