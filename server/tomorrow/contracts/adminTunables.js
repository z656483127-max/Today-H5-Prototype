// 管理台配置中心 · 可热改参数 allowlist（shared-contract，纯数据 + 纯校验，零 IO 零依赖）。
//
// B3A（2026-12-15）：内测配置中心 v0 只允许在线修改这 6 个低/中/高风险参数；
// 其余 290+ 个环境变量在只读清单里展示（需发布/重启才生效），密钥类永不返回值。
// 本文件是「哪些键可热改 + 合法取值」的唯一口径：
//   · runtimeOverrides.js（L3）只接受这里的 key，未知/非 allowlist 键永不应用；
//   · application/adminConfig.js（L4）据此生成 allowlist / editable 标记与校验错误；
//   · 五层 archtest 登记为 shared-contract（纯声明/纯函数，无任何业务或 IO 依赖）。
//
// 元数据字段（与 GET /api/admin/config 的 allowlist 契约一致）：
//   key / label / type('bool'|'int') / risk('低'|'中'|'高') / default(env 字符串) /
//   description / min、max（仅 int）。
// 风险口径：PUSH_JUDGE_DRYRUN=0 会从「只记日志不真推」切回「真推」，故标「高」；
// TCK_DAILY_LIMIT 影响每账号每日生成次数，标「中」；其余只影响影子/检查/抽取/功能开放，标「低」。

export const ADMIN_TUNABLES = Object.freeze([
  Object.freeze({
    key: 'TOMORROW_RELATION_EXTRACT',
    type: 'bool',
    // 代码真实默认是关（仅 === '1' 才开；docs/env-registry.json 也是 0）；
    // 部署的 1 由 runtime-switches/.env 注入，展示为 source=env，不能写成默认值。
    default: '0',
    label: '图谱关系自动抽取',
    risk: '低',
    description: '模型版 + 规则版关系抽取总开关；关 = 停止新增关系边（已有边保留、页面不受影响）。',
  }),
  Object.freeze({
    key: 'TOMORROW_PROACTIVE_SHADOW',
    type: 'bool',
    default: '0', // 代码/registry 默认关；部署值由 env 注入（见上）
    label: '主动开口影子判断',
    risk: '低',
    description: '推送巡检后让主控模型再判一次「该不该主动说」；只写影子日志、不发送，用于观察期评估。',
  }),
  Object.freeze({
    key: 'TOMORROW_VERIFIER',
    type: 'bool',
    default: '0', // 代码/registry 默认关；部署值由 env 注入（见上）
    label: '检查员抽查',
    risk: '低',
    description: '后台任务交卷后抽查报告事实是否有依据；只写 verifier-log，不改任务结果。',
  }),
  Object.freeze({
    key: 'TCK_DAILY_LIMIT',
    type: 'int',
    min: 1,
    max: 100,
    default: '12',
    label: '今日卡每日生成上限',
    risk: '中',
    description: '每个账号每个本地日最多生成今日卡的次数（1–100）；超限返回 429。',
  }),
  Object.freeze({
    key: 'PUSH_JUDGE_DRYRUN',
    type: 'bool',
    default: '1',
    label: '推送判断层观察期（关 = 真推）',
    risk: '高',
    description: '开 = 只把推/不推 + 原因记日志、不真推；关 = 走原真推路径（真实推送）。结束观察期前请确认。',
  }),
  Object.freeze({
    key: 'TOMORROW_HABITS',
    type: 'bool',
    default: '0',
    label: '习惯 / 目标功能',
    risk: '低',
    description: '=1 才开放 /api/tomorrow/habits 与 /api/tomorrow/goals；关 = 端点 404、库不读不写。',
  }),
]);

export const ADMIN_TUNABLE_KEYS = Object.freeze(ADMIN_TUNABLES.map((tunable) => tunable.key));

export function findTunable(key) {
  if (typeof key !== 'string') return null;
  return ADMIN_TUNABLES.find((tunable) => tunable.key === key) || null;
}

export function isAdminTunable(key) {
  return findTunable(key) !== null;
}

// 把外部输入（页面/API/文件里的值）规范化为 env 字符串：
//   bool：'1' | '0'（接受 '1'/'0'、true/false、1/0、'true'/'false'）；
//   int ：十进制整数字符串（接受整数 number 或整数字符串），严格拒绝 NaN、小数、越界。
// 返回 { ok:true, value } | { ok:false, message }；永不抛错。
export function normalizeTunableValue(tunable, raw) {
  if (!tunable || typeof tunable !== 'object') return { ok: false, message: '未知参数' };
  if (tunable.type === 'bool') {
    const value = typeof raw === 'string' ? raw.trim() : raw;
    if (value === true || value === 1 || value === '1' || value === 'true') return { ok: true, value: '1' };
    if (value === false || value === 0 || value === '0' || value === 'false') return { ok: true, value: '0' };
    return { ok: false, message: '开关值只能是开（1）或关（0）' };
  }
  if (tunable.type === 'int') {
    let parsed;
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw) || !Number.isInteger(raw)) return { ok: false, message: '须为整数' };
      parsed = raw;
    } else if (typeof raw === 'string' && /^[+-]?\d+$/.test(raw.trim())) {
      parsed = Number(raw.trim());
      if (!Number.isSafeInteger(parsed)) return { ok: false, message: '须为整数' };
    } else {
      return { ok: false, message: '须为整数' };
    }
    const min = Number.isInteger(tunable.min) ? tunable.min : null;
    const max = Number.isInteger(tunable.max) ? tunable.max : null;
    if ((min !== null && parsed < min) || (max !== null && parsed > max)) {
      return { ok: false, message: '取值范围 ' + (min ?? '-∞') + '–' + (max ?? '+∞') };
    }
    return { ok: true, value: String(parsed) };
  }
  return { ok: false, message: '该参数类型不支持在线修改' };
}
