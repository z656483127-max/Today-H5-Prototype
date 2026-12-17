// Phase2B-2 手动只读 shadow 探针（非生产接线，2026-12-17）。
//
// 定位（先看清边界再运行）：
//   · 这是【手动探针】，仅供开发/人工临时验证 Phase2B-1 只读 Turn Engine + shadow 薄入口；
//     不是生产 shadow hook，不接生产聊天/路由/UI/reply，不自动启动，不参与也不代替任何 A/B 自动对比/自动评测，
//     不把 content 当作用户可见回复或已生效动作；生产代码不得 import/调用本文件。
//   · 只读：模型仅可用两个只读工具 get_calendar_state / get_task_state（loop.js allowlist）；探针自身不写业务、不写文件、不写 DB。
//     读取依赖为 readTurnScheduleState（→ eventStore.listScheduleEvents，每次新鲜查询当前 actor 的日程）与
//     readTurnTaskState（turnEngine/taskState.js，每次新鲜查询当前 actor 的任务）。
//     eventStore 既有 ensure（ensureSqlite/connect）在首次访问时可能创建/初始化 STORE_DATA_DIR 下的空库/表。
//     因此请只对【临时的隔离 STORE_DATA_DIR】（或已初始化的隔离副本）运行；不要指向真实/生产 data/app.sqlite。
//   · 依赖：静态 import 仅 node:url；业务模块按需动态 import 现有 loop.js / shadow.js / lib/llm.js / readModels/turnState.js /
//     turnEngine/taskState.js。导出函数 runTurnShadowProbe 只使用调用方注入的 callModel / readScheduleState /
//     readTaskState（测试全 fake，不触网、不读 DB）；只有 CLI main 才注入真实 complete / readTurnScheduleState / readTurnTaskState。
//
// 手动用法（示例，按本机 shell 调整环境变量写法）：
//   STORE_DATA_DIR=<临时隔离目录> DEEPSEEK_API_KEY=sk-... REAL_MODEL_ENABLED=1 \
//     node scripts/turn-shadow-probe.mjs < input.json
//   input.json = {"actor":"<owner>","text":"今天有什么安排？","history":[...可选],"nowMs":<epoch ms 可选>}
//   · 需要 DEEPSEEK key（sk- 前缀）且 REAL_MODEL_ENABLED=1 才会走真实模型；未配置时固定 stderr + exit 2，
//     且该检查先于读取 stdin 与任何业务模块/DB 加载。没有 key 时 complete 会回落 mock，故本探针直接拒绝而不是静默 mock。
//   · stdin 只接受单个 JSON 对象且 ≤ 64KiB（65536 bytes）；顶层仅允许 actor/text/history/nowMs，
//     未知顶层键/数组/非对象/超限/坏 JSON 一律拒绝：固定 stderr 文案（不回显输入/密钥）+ exit 2，不调模型、不读 DB。
//     actor 须为非空字符串且 ≤ 256 字符（防超长入参）；text 须为非空字符串；history/nowMs 交给 loop 严格校验。
//   · stdout 只输出一行 JSON 安全 report：{probeVersion:1, mode:'shadow', readOnly:true, ...}；
//     成功：{ok:true, content, rounds, reads, modelCalls, toolCalls}；
//     业务失败：{ok:false, code, message, rounds, reads, modelCalls}（透传 loop 的安全失败码/文案）；
//     不含 actor、全量日程/任务状态或工具读取快照、原始模型响应/usage/reasoning、密钥、原始异常/堆栈。
//     读取到的日程/任务只作为工具结果回填给模型，不打印、不落盘。result 不返回用户路径，仅离线人工核对。
//   · 退出码：0 = 已产出 report（即使 report.ok=false 的业务失败，也以 stdout 的 report 为准）；
//     2 = 配置缺失/输入非法/stdin 超限/内部失败（stderr 固定文案，stdout 为空）。
//   · 不发网络（除配置就绪且输入合法后，loop 通过注入的 complete 调模型）；不写文件；不自动启动任何服务/调度。
//   · 直接执行只由 import.meta.url 守卫触发；被 import 时不读 stdin、不写文件、不读 DB、不退出进程。
//   · 真实 provider 失败/重试/超时/circuit：lib/llm.js 会用 console.error/warn 打 `[llm] ...` 诊断（含原始 fetch failed/
//     请求形状/错误摘要等）。这些库诊断只在 CLI main 的「真实依赖加载 + runTurnShadowProbe 真实 complete 调用」窗口内
//     被临时静默，绝不落到 stderr；stdout 仍只输出安全 report（provider 失败通常为
//     {ok:false, code:'TURN_MODEL_FAILED', message:'模型响应 ok 非法（仅 undefined 或 true 可继续），未完成本轮回答。',
//      rounds:0, reads:0, modelCalls:1}，退出码仍为 0），stderr 为空。固定文案的配置/输入/超限/内部失败在窗口外直接写 stderr + exit 2。
//   · 现有业务模块为无 "type":"module" 的 .js；Node 24 懒加载它们时会在 stderr 打模块类型/SQLite 实验性警告。
//     这些也不是探针输出；仅在 CLI main 的加载/执行窗口内临时静默 process.emitWarning，并在 finally 立即还原。
//     导出函数 runTurnShadowProbe 不修改 process.emitWarning / console.*：调用方自己的并发 warning/console 输出不受影响。

import { pathToFileURL } from 'node:url';

export const TURN_SHADOW_PROBE_VERSION = 1;
// 与 server/tomorrow/turnEngine/shadow.js 的 TURN_SHADOW_MODE（'shadow'）一致；测试会交叉断言。
export const TURN_SHADOW_PROBE_MODE = 'shadow';
export const TURN_SHADOW_PROBE_MAX_STDIN_BYTES = 64 * 1024;
export const TURN_SHADOW_PROBE_MAX_ACTOR_LENGTH = 256;
export const TURN_SHADOW_PROBE_INPUT_KEYS = Object.freeze(['actor', 'text', 'history', 'nowMs']);

// CLI 固定 stderr 文案（全部为安全常量：不回显 stdin、actor、text、密钥或原始异常）。
export const TURN_SHADOW_PROBE_ERRORS = Object.freeze({
  CONFIG:
    'turn-shadow-probe: 模型未配置或未启用（需要 DEEPSEEK_API_KEY 且 REAL_MODEL_ENABLED=1）；未读取日程或数据库，未调用模型。',
  INPUT:
    'turn-shadow-probe: 输入无效（需为单个 JSON 对象，仅允许 actor/text/history/nowMs，且 stdin 不超过 64KiB）；未调用模型，未读取日程。',
  STDIN_TOO_LARGE: 'turn-shadow-probe: stdin 超过 64KiB 上限，已拒绝；未调用模型，未读取日程。',
  FAILED: 'turn-shadow-probe: 探针运行失败，已安全停止；未执行任何写入。',
});

const PROBE_INVALID_INPUT_MESSAGE = 'shadow 探针入参无效，未调用模型或读取日程，未执行任何写入。';
const PROBE_FAILED_MESSAGE = 'shadow 探针运行时失败，已安全停止（未执行任何写入）。';
const STDIN_TOO_LARGE_CODE = 'TURN_SHADOW_PROBE_STDIN_TOO_LARGE';
const SK_KEY_PREFIX = 'sk-';

// 懒加载现有纯只读核心模块（loop/shadow；均无 DB/文件/网络/LLM 依赖）。共享同一个 Promise 避免重复 import；
// 加载失败时清空缓存以便下次重试，错误由调用方收敛为固定安全 report。
// 本函数不静默 process.emitWarning / console.*：CLI main 在外侧用专用窗口 helper 包裹；导出函数直接调用时
// 保留 Node/library 的并发 warning 与诊断输出。
let corePromise = null;
function loadProbeCore() {
  if (!corePromise) {
    corePromise = (async () => {
      const [loop, shadow] = await Promise.all([
        import('../server/tomorrow/turnEngine/loop.js'),
        import('../server/tomorrow/turnEngine/shadow.js'),
      ]);
      return {
        validateReadOnlyTurnInput: loop.validateReadOnlyTurnInput,
        runShadowReadOnlyTurn: shadow.runShadowReadOnlyTurn,
        turnShadowMode: shadow.TURN_SHADOW_MODE,
      };
    })();
    corePromise.catch(() => {
      corePromise = null;
    });
  }
  return corePromise;
}

// 懒加载 CLI 的真实依赖（lib/llm.js 的 complete/hasKey、readModels/turnState.js 的 readTurnScheduleState、
// turnEngine/taskState.js 的 readTurnTaskState）。
// 只在配置检查 + 输入校验都通过后调用；import 本身不读 DB/不触网/不写文件（eventStore ensure 只在真正读取时发生）。
// 本函数不静默 process.emitWarning / console.*：诊断静默只由 CLI main 的专用窗口 helper 负责。
let realDepsPromise = null;
function loadRealProbeDeps() {
  if (!realDepsPromise) {
    realDepsPromise = (async () => {
      const [llm, turnState, taskState] = await Promise.all([
        import('../lib/llm.js'),
        import('../server/tomorrow/readModels/turnState.js'),
        import('../server/tomorrow/turnEngine/taskState.js'),
      ]);
      return {
        complete: llm.complete,
        hasKey: llm.hasKey,
        readTurnScheduleState: turnState.readTurnScheduleState,
        readTurnTaskState: taskState.readTurnTaskState,
      };
    })();
    realDepsPromise.catch(() => {
      realDepsPromise = null;
    });
  }
  return realDepsPromise;
}

// 只做形状/键/actor 长度检查；history/nowMs/依赖函数等语义校验交给 loop.validateReadOnlyTurnInput。
// 不抛异常：任何异常（如 getter 抛错）均收敛为 { ok:false }。
function parseProbeInput(raw) {
  try {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
    for (const key of Object.keys(raw)) {
      if (!TURN_SHADOW_PROBE_INPUT_KEYS.includes(key)) return { ok: false };
    }
    const actor = raw.actor;
    const text = raw.text;
    if (typeof actor !== 'string' || actor.trim() === '' || actor.length > TURN_SHADOW_PROBE_MAX_ACTOR_LENGTH) {
      return { ok: false };
    }
    if (typeof text !== 'string' || text.trim() === '') return { ok: false };
    const hasHistory = Object.prototype.hasOwnProperty.call(raw, 'history');
    const hasNowMs = Object.prototype.hasOwnProperty.call(raw, 'nowMs');
    return {
      ok: true,
      actor,
      text,
      hasHistory,
      history: hasHistory ? raw.history : undefined,
      hasNowMs,
      nowMs: hasNowMs ? raw.nowMs : undefined,
    };
  } catch {
    return { ok: false };
  }
}

// 把不可信 input + 注入依赖组装成 loop 的 options；只从 input 取白名单字段，绝不把 input 其余键展开进 options
// （避免 input 里的 callModel/readScheduleState/readTaskState/maxToolRounds 等覆盖注入依赖）。校验失败 → { ok:false }，不调用依赖。
// validateReadOnlyTurnInput 必须由调用方传入（loop.js 的校验函数），使核心依赖保持显式、可静态核对。
function buildProbeOptions(input, deps, validateReadOnlyTurnInput) {
  const shape = parseProbeInput(input);
  if (!shape.ok) return { ok: false };
  try {
    const depsObj = deps !== null && typeof deps === 'object' && !Array.isArray(deps) ? deps : {};
    const callModel = depsObj.callModel;
    const readScheduleState = depsObj.readScheduleState;
    const readTaskState = depsObj.readTaskState;
    const fallbackNowMs = depsObj.nowMs === undefined ? Date.now() : depsObj.nowMs;
    const options = {
      actor: shape.actor,
      text: shape.text,
      nowMs: shape.hasNowMs ? shape.nowMs : fallbackNowMs,
      callModel,
      readScheduleState,
      readTaskState,
    };
    if (shape.hasHistory) options.history = shape.history;
    validateReadOnlyTurnInput(options);
    return { ok: true, options };
  } catch {
    return { ok: false };
  }
}

function safeCount(value) {
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

// 白名单投影 report：只保留 probe 元信息 + loop 约定的安全字段；不透传 turnResult 上的额外字段。
function projectTurnResult(turnResult) {
  const base = {
    probeVersion: TURN_SHADOW_PROBE_VERSION,
    mode: TURN_SHADOW_PROBE_MODE,
    readOnly: true,
  };
  if (turnResult === null || typeof turnResult !== 'object' || Array.isArray(turnResult)) {
    return { ...base, ok: false, code: 'SHADOW_FAILED', message: PROBE_FAILED_MESSAGE };
  }
  if (turnResult.ok === true) {
    const toolCalls = Array.isArray(turnResult.toolCalls)
      ? turnResult.toolCalls.map((entry) => {
          const args =
            entry && typeof entry === 'object' && !Array.isArray(entry) && entry.args && typeof entry.args === 'object' && !Array.isArray(entry.args)
              ? { ...entry.args }
              : {};
          return {
            name: entry && typeof entry === 'object' && typeof entry.name === 'string' ? entry.name : '',
            args,
            ok: !!entry && typeof entry === 'object' && entry.ok === true,
          };
        })
      : [];
    return {
      ...base,
      ok: true,
      content: typeof turnResult.content === 'string' ? turnResult.content : '',
      rounds: safeCount(turnResult.rounds),
      reads: safeCount(turnResult.reads),
      modelCalls: safeCount(turnResult.modelCalls),
      toolCalls,
    };
  }
  // 业务失败：code/message 来自 loop/shadow 的安全文案（不含原始异常/密钥/全量状态），原样透传；不返回 content。
  const code = typeof turnResult.code === 'string' && turnResult.code.length > 0 ? turnResult.code : 'SHADOW_FAILED';
  const message =
    typeof turnResult.message === 'string' && turnResult.message.length > 0 ? turnResult.message : PROBE_FAILED_MESSAGE;
  return {
    ...base,
    ok: false,
    code,
    message,
    rounds: safeCount(turnResult.rounds),
    reads: safeCount(turnResult.reads),
    modelCalls: safeCount(turnResult.modelCalls),
  };
}

function invalidProbeReport() {
  return {
    probeVersion: TURN_SHADOW_PROBE_VERSION,
    mode: TURN_SHADOW_PROBE_MODE,
    readOnly: true,
    ok: false,
    code: 'SHADOW_INVALID_INPUT',
    message: PROBE_INVALID_INPUT_MESSAGE,
  };
}

function failedProbeReport() {
  return {
    probeVersion: TURN_SHADOW_PROBE_VERSION,
    mode: TURN_SHADOW_PROBE_MODE,
    readOnly: true,
    ok: false,
    code: 'SHADOW_FAILED',
    message: PROBE_FAILED_MESSAGE,
  };
}

// 手动探针主函数（纯注入；不读 env/文件/DB/网络）：
//   ① 用 loop.validateReadOnlyTurnInput 校验组合后的 options（入参含注入 callModel/readScheduleState/readTaskState）；
//      失败 → 安全 {ok:false, code:'SHADOW_INVALID_INPUT', message}，不调用任何依赖。
//   ② 调 shadow.runShadowReadOnlyTurn（内部再校验并转调 runReadOnlyTurn；只读 allowlist，失败即停）。
//   ③ 白名单投影为 {probeVersion:1, mode:'shadow', readOnly:true, ...}，不泄漏 actor/全量日程或任务/原始响应/异常。
// input: { actor, text, history?, nowMs? }；deps: { callModel, readScheduleState, readTaskState, nowMs? }。
// 返回 Promise<安全 report>；不抛异常（运行时意外由 shadow / 本函数兜底为 SHADOW_FAILED 安全 report）。
export async function runTurnShadowProbe(input = {}, deps = {}) {
  let core;
  try {
    core = await loadProbeCore();
  } catch {
    return failedProbeReport();
  }
  const prepared = buildProbeOptions(input, deps, core.validateReadOnlyTurnInput);
  if (!prepared.ok) return invalidProbeReport();

  let turnResult;
  try {
    turnResult = await core.runShadowReadOnlyTurn(prepared.options);
  } catch {
    return failedProbeReport();
  }
  return projectTurnResult(turnResult);
}

// ---------------- CLI（仅直接执行时由下方 import.meta.url 守卫调用） ----------------

// 与 lib/llm.js 的 hasKey() 同口径（KEY = process.env.DEEPSEEK_API_KEY || ''; KEY.startsWith('sk-')）的
// 不加载模块先行检查，用于在任何 import / stdin 读取 / DB 访问之前快速拒绝未配置场景。
function hasDeepSeekKey(env = process.env) {
  return String(env.DEEPSEEK_API_KEY || '').startsWith(SK_KEY_PREFIX);
}

function writeStderrAndExit2(message) {
  process.stderr.write(message + '\n');
  process.exitCode = 2;
}

// ---------------- CLI main 专用诊断静默窗口（仅为 CLI main 与测试导出；不得在 runTurnShadowProbe 内调用） ----------------
// ① 模块加载警告窗口：仅 CLI main 在动态 import 现有 .js（核心/真实依赖）与执行期间临时静默 process.emitWarning，
//    finally 无条件恢复原函数（即使回调抛错）。导出函数 runTurnShadowProbe 不调用本 helper，不会吞调用方并发 warning。
export async function withCliEmitWarningSilenced(run) {
  const originalEmitWarning = process.emitWarning;
  process.emitWarning = () => {};
  try {
    return await run();
  } finally {
    process.emitWarning = originalEmitWarning;
  }
}

// ② provider 诊断窗口：仅 CLI main 在「真实依赖加载 + runTurnShadowProbe（真实 complete 调用）」期间临时静默
//    console.error/warn/log。lib/llm 在 provider 失败/重试/超时/circuit 时用 console.error/warn 打 `[llm] ...` 原始诊断
//    （可能含 fetch failed/请求元数据/错误摘要）；console.log 一并静默以兜底保证 stdout 只含 report。finally 无条件恢复。
//    窗口外（早退固定 stderr、最终 stdout 写 report）以及导出函数 runTurnShadowProbe 都不使用本 helper。
export async function withCliConsoleSilenced(run) {
  const originalError = console.error;
  const originalWarn = console.warn;
  const originalLog = console.log;
  console.error = () => {};
  console.warn = () => {};
  console.log = () => {};
  try {
    return await run();
  } finally {
    console.error = originalError;
    console.warn = originalWarn;
    console.log = originalLog;
  }
}

// 流式读取 stdin，按字节计数并在超过上限时立即中止，避免把超大输入整段读入内存。
async function readStdinText(stream, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      const error = new Error('stdin too large');
      error.code = STDIN_TOO_LARGE_CODE;
      throw error;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

async function main() {
  try {
    const env = process.env;
    // ① 配置检查最先执行：没 key/未启用时不加载业务模块、不读 stdin、不碰 DB、不调模型。
    if (!(hasDeepSeekKey(env) && env.REAL_MODEL_ENABLED === '1')) {
      writeStderrAndExit2(TURN_SHADOW_PROBE_ERRORS.CONFIG);
      return;
    }

    // ② 读取并限制 stdin（≤64KiB）；超限立即停止且只输出固定 stderr。
    let rawText;
    try {
      rawText = await readStdinText(process.stdin, TURN_SHADOW_PROBE_MAX_STDIN_BYTES);
    } catch (error) {
      const message =
        error && error.code === STDIN_TOO_LARGE_CODE
          ? TURN_SHADOW_PROBE_ERRORS.STDIN_TOO_LARGE
          : TURN_SHADOW_PROBE_ERRORS.INPUT;
      writeStderrAndExit2(message);
      return;
    }

    // ③ 解析单个 JSON（允许 UTF-8 BOM）；解析/形状/字段/语义非法统一收敛为固定 stderr + exit 2。
    let parsed;
    try {
      parsed = JSON.parse(rawText.replace(/^\uFEFF/, ''));
    } catch {
      writeStderrAndExit2(TURN_SHADOW_PROBE_ERRORS.INPUT);
      return;
    }

    // ④ 后续所有动态 import 与真实 complete 调用都在 CLI main 专用窗口内：
    //    - 外层 withCliEmitWarningSilenced：核心/真实依赖懒加载的 Node 模块类型/SQLite 警告不落 stderr；
    //    - 内层 withCliConsoleSilenced（仅真实依赖加载 + runTurnShadowProbe）：lib/llm 的 provider 诊断不落 stderr。
    //    两层都在 finally 恢复；结果在窗口外统一写固定 stderr 或安全 stdout report，避免误吞固定错误文案/report。
    const outcome = await withCliEmitWarningSilenced(async () => {
      // 先用纯只读核心（loop/shadow，无 DB/网络）完成完整入口校验，非法输入不加载真实模型/读取依赖、不调模型。
      let core;
      try {
        core = await loadProbeCore();
      } catch {
        return { type: 'failed' };
      }
      const noop = () => {};
      const prepared = buildProbeOptions(
        parsed,
        { callModel: noop, readScheduleState: noop, readTaskState: noop, nowMs: Date.now() },
        core.validateReadOnlyTurnInput,
      );
      if (!prepared.ok) return { type: 'input' };

      // 校验通过后才加载真实依赖：complete 直接作为 callModel（loop 只传 messages/tools/toolChoice/temperature），
      // readTurnScheduleState / readTurnTaskState 作为两个 reader；加载本身不读 DB、不触网。再用真实 hasKey() 复核配置。
      return withCliConsoleSilenced(async () => {
        let real;
        try {
          real = await loadRealProbeDeps();
        } catch {
          return { type: 'failed' };
        }
        if (!(real.hasKey() && env.REAL_MODEL_ENABLED === '1')) return { type: 'config' };

        // 运行只读探针（此步才可能调模型；模型首个工具调用才可能触发既有 eventStore ensure）。
        let report;
        try {
          report = await runTurnShadowProbe(parsed, {
            callModel: real.complete,
            readScheduleState: real.readTurnScheduleState,
            readTaskState: real.readTurnTaskState,
            nowMs: prepared.options.nowMs,
          });
        } catch {
          return { type: 'failed' };
        }
        return { type: 'report', report };
      });
    });

    // 窗口已恢复原 console/emitWarning，以下固定 stderr/安全 stdout 都是原函数输出。
    if (!outcome || typeof outcome !== 'object') {
      writeStderrAndExit2(TURN_SHADOW_PROBE_ERRORS.FAILED);
      return;
    }
    if (outcome.type === 'config') {
      writeStderrAndExit2(TURN_SHADOW_PROBE_ERRORS.CONFIG);
      return;
    }
    if (outcome.type === 'input') {
      writeStderrAndExit2(TURN_SHADOW_PROBE_ERRORS.INPUT);
      return;
    }
    if (outcome.type !== 'report') {
      writeStderrAndExit2(TURN_SHADOW_PROBE_ERRORS.FAILED);
      return;
    }
    const report = outcome.report;
    // 入口参数非法视为 CLI 输入错误（固定 stderr + exit 2，不打印 report）；其它业务失败照常输出安全 report。
    if (!report || typeof report !== 'object' || report.code === 'SHADOW_INVALID_INPUT') {
      writeStderrAndExit2(TURN_SHADOW_PROBE_ERRORS.INPUT);
      return;
    }
    process.stdout.write(JSON.stringify(report) + '\n');
  } catch {
    writeStderrAndExit2(TURN_SHADOW_PROBE_ERRORS.FAILED);
  }
}

function isDirectExecution() {
  try {
    const entry = process.argv && process.argv[1];
    if (typeof entry !== 'string' || entry.length === 0) return false;
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  await main();
}
