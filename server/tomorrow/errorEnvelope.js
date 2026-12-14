// 错误信封统一（W2-B）：/api/tomorrow/* 错误响应统一为 {object:'error', code, message}。
// code 命名空间：401 demo.unauthorized · 403 demo.forbidden · 404 demo.not_found ·
//   409 demo.conflict（或具体语义 code，如 task_in_flight / reconciliation_required 由 runService 产出，路由透传）·
//   400 demo.invalid_input / demo.invalid_json / demo.invalid_action ·
//   429 rate.limited（限流层自带）· 5xx demo.storage_error 或具体语义。
// 纯函数：不 import next/server、不读写状态；路由层自行 NextResponse.json(body, {status})。
// 状态码语义不在此变更（红线：不改状态码语义）。

export const ERROR_CODE = {
  UNAUTHORIZED: 'demo.unauthorized',
  FORBIDDEN: 'demo.forbidden',
  NOT_FOUND: 'demo.not_found',
  CONFLICT: 'demo.conflict',
  INVALID_INPUT: 'demo.invalid_input',
  INVALID_JSON: 'demo.invalid_json',
  INVALID_ACTION: 'demo.invalid_action',
  STORAGE_ERROR: 'demo.storage_error',
  RATE_LIMITED: 'rate.limited',
  FEATURE_DISABLED: 'demo.feature_disabled',
  PAYLOAD_TOO_LARGE: 'demo.payload_too_large',
};

// 统一信封构造：errorBody('demo.not_found','任务不存在') → {object:'error', code, message}
export function errorBody(code, message) {
  return { object: 'error', code, message };
}

// 带状态码的信封：demoError(404,'demo.not_found','任务不存在') → {status:404, body:{object:'error',...}}
// 路由层：const e = demoError(...); return NextResponse.json(e.body, {status: e.status});
export function demoError(status, code, message) {
  return { status, body: errorBody(code, message) };
}

// memory 旧服务形状 → 统一信封的纯归一（memoryHttp 旧形状：401/403 缺 code；store 裸码 invalid_input/not_found/forbidden/conflict/storage_error；
//   无效 JSON 的 400 历史形状为 {code:'invalid_input'} 且无 message——按「invalid_input 且无 message」识别为 demo.invalid_json）。
// 输入：{status, json}（Response 的 status 与已解析 body）；输出：{status, body}（body 恒为 {object:'error', code, message}）。
const MEMORY_CODE_MAP = {
  invalid_input: ERROR_CODE.INVALID_INPUT,
  not_found: ERROR_CODE.NOT_FOUND,
  forbidden: ERROR_CODE.FORBIDDEN,
  conflict: ERROR_CODE.CONFLICT,
  storage_error: ERROR_CODE.STORAGE_ERROR,
  unauthorized: ERROR_CODE.UNAUTHORIZED,
};
export function normalizeMemoryError({ status, json } = {}) {
  const j = (json && typeof json === 'object') ? json : {};
  let code = null;
  let message = null;
  if (status === 401) {
    code = ERROR_CODE.UNAUTHORIZED;
    message = typeof j.message === 'string' && j.message ? j.message : 'missing session';
  } else if (status === 403) {
    code = ERROR_CODE.FORBIDDEN;
    message = typeof j.message === 'string' && j.message ? j.message : 'forbidden';
  } else if (status === 400 && j.code === 'invalid_input' && !j.message) {
    // 无效 JSON 的历史形状（memoryHttp 直出 code 无 message）→ 归为 demo.invalid_json
    code = ERROR_CODE.INVALID_JSON;
    message = '无效 JSON';
  } else if (typeof j.code === 'string' && j.code) {
    code = MEMORY_CODE_MAP[j.code] || j.code;
    message = typeof j.message === 'string' && j.message ? j.message : '请求不合法';
  } else {
    code = status === 404 ? ERROR_CODE.NOT_FOUND : ERROR_CODE.INVALID_INPUT;
    message = '请求不合法';
  }
  return { status, body: errorBody(code, message) };
}
