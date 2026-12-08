import {verifyRequestSession} from '../p5/auth.js';
import {guardOwner} from './actor.js';
import { authenticateRequest, authnEnabled, isSameOriginMutation } from './authn/index.js';
import { storeBackend } from '../store/index.js';
import { createActorEndpointLimiter, MAX_RATE_LIMIT_TOKEN_LENGTH, rateLimitRejection } from '../../lib/rateLimit.js';
import { demoError } from './errorEnvelope.js';

// A1 全局遗留接口门禁（infoflow 审计「归属→存储」A1，2026-12-09）：
// /api/diaries、/api/memories/overview、/api/today-pages/v2/*、/api/feature-flags 这几个遗留接口只验登录、
// 不验 owner——它们读的 diaries/memories/batches/briefs/feature_flags 表没有 owner 列（fixture 种子来自
// 逆向抓取的真实个人内容），实测三个账号响应逐字节相同（仅 serverTime 不同）。表无法按人过滤，因此账号模式
// （TOMORROW_AUTHN_ENABLED=1）一律 404 authn.route_unavailable，与 middleware 的 SCOPED_APIS 可用性门禁
// 同口径；demo 模式（未开 authn）保持原有兼容契约。路径清单与 middleware.js 的 LEGACY_GLOBAL_APIS 必须一致
// （legacy-global-owner-gate.test.mjs 会逐项核对，防两处分叉）。
export const LEGACY_GLOBAL_API_PATHS = Object.freeze(['/api/diaries', '/api/memories/overview', '/api/feature-flags']);
export const LEGACY_GLOBAL_API_PREFIXES = Object.freeze(['/api/today-pages/']);
export function isLegacyGlobalApiPath(pathname) {
  const value = typeof pathname === 'string' ? pathname : '';
  if (!value) return false;
  return LEGACY_GLOBAL_API_PATHS.includes(value) || LEGACY_GLOBAL_API_PREFIXES.some((prefix) => value.startsWith(prefix));
}
// 路由内自守卫（middleware 之外的第二道）：账号模式返回固定 404；demo 模式返回 null 表示放行。
export function legacyGlobalUnavailable() {
  if (!authnEnabled()) return null;
  return Response.json({ object: 'error', code: 'authn.route_unavailable', message: '该接口在账号模式下不提供（遗留全局数据无 owner 归属）' }, {
    status: 404,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

export function verifyOwnerRequest(request) {
  if (!authnEnabled()) return verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const session = authenticateRequest(request);
  if (!session.ok) return session;
  if (storeBackend !== 'sqlite') return { ok: false, status: 503, code: 'authn.storage_required', error: '账号模式要求 SQLite 存储' };
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !isSameOriginMutation(request)) {
    return { ok: false, status: 403, code: 'authn.origin', error: '请求来源不受信任' };
  }
  return session;
}

export function gateOwnerRequest(session) {
  return authnEnabled() ? session : guardOwner(session);
}

// H10 限流接线（整合层）：每 actor 每端点（方法+路径）滑动窗口；只对写方法记次（GET 不限）。
// 单进程内存实现（多实例一致性 UNKNOWN，与 lib/rateLimit.js 同边界）；阈值可用 RATE_LIMIT_MAX 覆盖。
const apiLimiter = createActorEndpointLimiter({
  windowMs: 60000,
  max: Number(process.env.RATE_LIMIT_MAX) > 0 ? Number(process.env.RATE_LIMIT_MAX) : 120,
});

function rateGate(request, actor) {
  if (request.method === 'GET' || request.method === 'HEAD') return null;
  // 合成 Request（测试）可能无 url：解析失败退化为仅按方法记次，不抛错
  let path = '';
  try { path = new URL(request.url).pathname; } catch (_) { path = ''; }
  const endpoint = request.method + ' ' + path;
  if (endpoint.length > MAX_RATE_LIMIT_TOKEN_LENGTH) {
    return demoError(414, 'demo.uri_too_long', '请求路径过长');
  }
  return rateLimitRejection(apiLimiter.consume(actor, endpoint));
}

// Shared single-owner demo boundary, also used before streaming or parsing writes.
export function ownerSession(request) {
  const session=verifyOwnerRequest(request);
  const gate=gateOwnerRequest(session);
  const headers={'Cache-Control':'private, no-store','Vary':authnEnabled()?'Cookie, x-tomorrow-owner':'x-p5-session'};
  if(!gate.ok)return {ok:false,response:Response.json({object:'error',code:gate.code||(gate.status===401?'demo.unauthorized':'demo.forbidden'),message:gate.error},{status:gate.status,headers})};
  const rl=rateGate(request, session.actor);
  if(rl)return {ok:false,response:Response.json(rl.body,{status:rl.status,headers:{...headers,...rl.headers}})};
  return {ok:true,actor:session.actor,headers};
}

// W3-A：写端点统一入口（memory/feedback/preferences 写操作）。
// 与 ownerSession 同语义：verifyRequestSession + guardOwner + rateGate——
// GET/HEAD 不限；写方法按 actor×method+path 记次；401/403 优先于 429（未认证不记次）。
// 独立命名便于写端点接线审计（计划/确认/执行仍用 ownerSession）。
export function ownerWriteSession(request) {
  return ownerSession(request);
}

export function readForOwner(request, read) {
  const session=ownerSession(request);
  if(!session.ok)return session.response;
  const respond = (result) => {
    if(result instanceof Response){for(const [key,value] of Object.entries(session.headers))result.headers.set(key,value);return result;}
    return Response.json(result,{headers:session.headers});
  };
  const unavailable = () => Response.json({object:'error',code:'store.unavailable',message:'数据读取失败，请重试'},{status:503,headers:session.headers});
  try {
    const result = read(session.actor);
    if (result && typeof result.then === 'function') return Promise.resolve(result).then(respond).catch(unavailable);
    return respond(result);
  } catch {
    return unavailable();
  }
}
