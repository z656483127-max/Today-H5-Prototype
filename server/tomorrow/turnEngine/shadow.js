// Phase2B-1 只读 Turn Engine shadow 薄入口（L4，2026-12-17；错误外壳与 mode 口径）。
//
// 定位与硬边界（不是生产入口）：
//   · shadow = “影子/对照”只读调用包装：只把调用方注入的 callModel / readScheduleState 经 options 原样交给
//     runReadOnlyTurn，自身不创建真实 LLM/数据库/网络客户端、不读环境变量、不写任何存储、不接生产聊天/路由/UI、
//     **不把结果返回给用户路径**（调用方只能用于离线对照/评测/日志审计；不得把 content 直接展示或当作已生效动作）。
//   · 本模块仅 import 同层 ./loop.js（runReadOnlyTurn + validateReadOnlyTurnInput）；不 import 写入口、readModels、
//     fs/db/网络/LLM，也不新增写函数、不缓存、不落盘、不重试。
//   · 每次调用只做：先校验入口参数 → 调 runReadOnlyTurn（内部仍是首轮 required 强制只读读取 → allowlist 只读工具）；
//     shadow 自身不直接调用 callModel/readScheduleState；不附加任何内容检测/拦截。
//
// 返回形状与错误外壳：
//   · 正常/业务失败（含 TURN_TOOL_NOT_ALLOWED、TURN_READ_FAILED、TURN_MODEL_FAILED、TURN_MAX_TOOL_ROUNDS…）：
//     原样透传 turn 结果并附加 { mode: TURN_SHADOW_MODE, readOnly:true }；mode/readOnly 后置不可被 turn 结果覆盖。
//     `TURN_SHADOW_MODE === 'shadow'` 与返回的 mode 一致（旧 'shadow-readonly' 约定废弃）。
//   · **仅入口参数预校验失败**（validateReadOnlyTurnInput 抛错：options 非对象/actor 非非空字符串/text 空/
//     callModel 或 readScheduleState 非函数/nowMs 极端/history 非数组等）→ 不调用任何依赖、不抛出，返回
//     { mode:'shadow', readOnly:true, ok:false, code:'SHADOW_INVALID_INPUT', message }；message 为固定中文安全文案，
//     不回显原始 error.message/入参（runShadowReadOnlyTurn(null) 也得到该安全结果，不泄露英文原生错误）。
//   · **其它运行时异常**（预校验通过后 runReadOnlyTurn 仍抛出，如调用方传入带抛错 getter 的对象）→ 固定
//     { mode:'shadow', readOnly:true, ok:false, code:'SHADOW_FAILED', message }；message 不回显原始 error.message，
//     不宣称“未调用模型”（异常发生时依赖可能已被调用过），仅说明已安全停止、未执行任何写入。
//
// 导出：TURN_SHADOW_MODE（'shadow'，与返回 mode 一致）、runShadowReadOnlyTurn(options)。

import { runReadOnlyTurn, validateReadOnlyTurnInput } from './loop.js';

export const TURN_SHADOW_MODE = 'shadow';

const SHADOW_INVALID_INPUT_CODE = 'SHADOW_INVALID_INPUT';
const SHADOW_FAILED_CODE = 'SHADOW_FAILED';

// shadow 只读薄入口：只转调 runReadOnlyTurn；仅入口参数校验失败 → SHADOW_INVALID_INPUT，其它运行时异常 → SHADOW_FAILED。
export async function runShadowReadOnlyTurn(options = {}) {
  // ① 入口参数预校验：仅此处失败归 SHADOW_INVALID_INPUT（此时确定尚未调用任何依赖、未写任何数据）。
  try {
    validateReadOnlyTurnInput(options);
  } catch {
    return {
      mode: TURN_SHADOW_MODE,
      readOnly: true,
      ok: false,
      code: SHADOW_INVALID_INPUT_CODE,
      message: 'shadow 只读入口入参无效，未调用模型或读取依赖，未执行任何写入。',
    };
  }

  // ② 运行时：只转调 runReadOnlyTurn。业务失败结果照常透传；仅意外运行时异常收敛为 SHADOW_FAILED。
  let turnResult;
  try {
    turnResult = await runReadOnlyTurn(options);
  } catch {
    return {
      mode: TURN_SHADOW_MODE,
      readOnly: true,
      ok: false,
      code: SHADOW_FAILED_CODE,
      message: 'shadow 只读入口运行时失败，已安全停止（未执行任何写入）。',
    };
  }
  return { ...turnResult, mode: TURN_SHADOW_MODE, readOnly: true };
}
