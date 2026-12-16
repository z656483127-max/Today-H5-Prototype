import { NextResponse } from 'next/server';

// M5-1 结构化日志 + request id
// M5-3 单操作者密钥鉴权：设置环境变量 OPERATOR_KEY 后启用（默认关闭，便于本地开发）
// 2026-12-12 DSH：guardian 是"公开只读"接口（路由注释：不涉及用户数据，前端 guardian 页直接读）。
// 旧行为：未登记 SCOPED_APIS → 账号模式被可用性门禁 404 authn.route_unavailable，guardian 页永远读不到。
// 放行口径：PUBLIC_PATHS（可用性门禁）+ PROTECTION_PUBLIC_PATHS（登录保护）都登记，不要求登录。
const GUARDIAN_PUBLIC_PATHS = ['/api/tomorrow/guardian', '/api/tomorrow/guardian/status'];
const PUBLIC_PATHS = ['/api/health', '/flow-map.html', ...GUARDIAN_PUBLIC_PATHS];
// P0: /tomorrow.html stays on the baseline rewrite to the authenticated entry.
// A dedicated app/tomorrow.html route was tried and reverted: Next.js
// refuses a public file and a page file on the same path ("conflicting
// public file and page file"), and public/tomorrow.html is read as a
// template by the baseline route and by frozen tests, so it cannot move.
// Protection does NOT depend on the rewrite: the block above intercepts
// /tomorrow.html first and 302s unauthenticated requests to /login; only
// a live session reaches this rewrite, which serves the account-injected
// page via the existing authenticated entry route.
// 2026-12-11：/tomorrow-muse.html 已归档到 docs/archive/tomorrow-muse/（不再发布），从保护名单移除。
const MUSE_PATHS = new Set(['/tomorrow.html', '/collect-sources.html', '/collect-status.html', '/health-mock.html', '/card-v2-preview.html', '/manage.html', '/batch-feed.html']);
// Page protection: these paths never require a session.
// /share/* is the public read-only share page (app/share/[token]); it is
// NOT in the spec §2.1 whitelist — the §0 inventory flags it as a gap, and
// it is exempted here explicitly so public share links keep working.
const PROTECTION_PUBLIC_PATHS = new Set(['/flow-map.html', '/login', '/user-login.html', '/api/auth/login/password', '/authenticated-muse', '/api/health', '/ca.crt', ...GUARDIAN_PUBLIC_PATHS]);
// 2026-12-04 接缝②：/downloads/ 免登录豁免已移除。聊天产物（可视化页/文档）统一改走
// owner 会话鉴权的受控产物层 /api/generate/v1/artifacts/<hash>，不再写 public/downloads 公开路径；
// 私人下载必须登录且仅限本人，与显式分享（/share/）分开。/share/* 保持公开（公开只读分享页）。
const PROTECTION_PUBLIC_PREFIXES = ['/share/'];
const AUTHN_API_PREFIX = '/api/tomorrow/authn/';
function isOwnerPushRoute(request, url) {
  const method = request.method;
  if (url.pathname === '/api/tomorrow/push') {
    return method === 'POST' || method === 'DELETE' || (method === 'GET' && url.searchParams.get('view') === 'consent');
  }
  if (url.pathname === '/api/tomorrow/push/vapid') return method === 'GET';
  return method === 'POST' && (url.pathname === '/api/tomorrow/push/read' || url.pathname === '/api/tomorrow/push/interrupted');
}
// A1 全局遗留接口门禁（infoflow 审计「归属→存储」A1，2026-12-09）：这些接口/表没有 owner 列，
// 只验登录会让任一账号读到同一份全局数据（实测三账号 sha256 相同）。账号模式一律 404，与 SCOPED_APIS
// 的「账号模式只放行 owner 作用域路由」同一口径；demo 模式保持兼容。
// 清单与 server/tomorrow/ownerRead.js 的 LEGACY_GLOBAL_API_* 保持一致（测试逐项核对）。
const LEGACY_GLOBAL_APIS = new Set(['/api/diaries', '/api/memories/overview', '/api/feature-flags']);
const LEGACY_GLOBAL_API_PREFIXES = ['/api/today-pages/'];
const isLegacyGlobalApi = (pathname) => LEGACY_GLOBAL_APIS.has(pathname)
  || LEGACY_GLOBAL_API_PREFIXES.some((prefix) => pathname.startsWith(prefix));

const SCOPED_APIS = new Set([
  'authn', 'session', 'ask', 'atlas', 'brief-ladder', 'brief', 'briefs', 'calendar', 'candidates', 'capabilities',
  'brakes', 'capacity', 'conversations', 'extract', 'feed', 'feedback', 'four-self', 'graduation',
  'growth', 'insight-board', 'insight', 'insights', 'intent', 'layout', 'manage', 'memory', 'messages', 'nightly',
  'patterns', 'persona', 'plan', 'power-pressure', 'preferences', 'profile', 'quota',
  'relations', 'risk-watch', 'routines', 'runs', 'scene', 'settings', 'signals', 'skills', 'suppression', 'collect',
  'taboos', 'task-states', 'tasks', 'timing', 'usage', 'voice', 'x9', 'proactive', 'documents', 'dynamics', 'trace',
  'tck', 'asks', 'export', 'agent-tasks', 'diaries', 'stats', 'review', 'projects', 'events', 'habits', 'goals',
  'artifacts', // 2026-12-14 工作闭环：产物统一入口 /api/tomorrow/artifacts（owner 作用域，账号模式放行）
  'notifications', // 2026-12-14 第二轮 P0-3：到点投递读口 /api/tomorrow/notifications（owner 作用域）
  'work', // 2026-12-14 W2：工作记忆追溯 /api/tomorrow/work/trace（owner 作用域，账号模式放行；tasks/projects 已在清单内）
  'judgments', // 2026-12-14 W3 判断留痕读口 /api/tomorrow/judgments（owner 作用域，账号模式放行）
  'suggestions', // 2026-12-14 P1-B A4：动态灵感 /api/tomorrow/suggestions（只读 owner 作用域；账号模式放行，否则 404 authn.route_unavailable）
  'weather', // 2026-12-15 首屏授权：本地天气 /api/tomorrow/weather（只读 owner 会话；不写库，不保存坐标）
  'ui-manifest', // 2026-12-15 B1：经典版能力清单 /api/tomorrow/ui-manifest（只读 owner 会话；账号模式放行）
  'views', // 2026-12-15 B1：只读视图 /api/tomorrow/views/{today,tasks,memory,inbox}（owner 作用域；账号模式放行）
]);

// H10 安全加固：密钥比较必须近似恒定时间，避免字符串短路比较按前缀提前返回而泄漏前缀。
// 注意：middleware 运行在 Edge Runtime，不能 import node:crypto 的 timingSafeEqual；
// 这里用 Edge/Node 都有的 WebCrypto 把两边摘要到定长（SHA-256）后逐字节恒时异或，
// 语义与 Node 版一致：长度不同直接返回 false（不进入逐字节比较）。
const TEXT_ENCODER = new TextEncoder();
async function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  const [da, db] = await Promise.all([
    crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(a)),
    crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(b)),
  ]);
  const va = new Uint8Array(da);
  const vb = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < va.length; i += 1) diff |= va[i] ^ vb[i];
  return diff === 0;
}

export async function middleware(request) {
  const incoming = request.headers.get('x-request-id');
  const id = incoming && /^[A-Za-z0-9_-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  const started = Date.now();
  const url = new URL(request.url);
  const { pathname } = url;

  const authn = process.env.TOMORROW_AUTHN_ENABLED === '1';
  const internalGuardian = request.method === 'POST' &&
    ['/api/tomorrow/manage/recover', '/api/tomorrow/push/tick', '/api/tomorrow/nightly/rebuild', '/api/tomorrow/nightly/run'].includes(pathname);
  if (internalGuardian) {
    const expected = process.env.GUARDIAN_TOKEN;
    const provided = request.headers.get('x-guardian-token');
    if (!expected || !provided || !(await timingSafeEqual(provided, expected))) {
      return NextResponse.json({ object: 'error', code: 'guardian.forbidden' }, {
        status: 403, headers: { 'cache-control': 'private, no-store', 'x-request-id': id },
      });
    }
    const response = NextResponse.next();
    response.headers.set('cache-control', 'private, no-store');
    response.headers.set('x-request-id', id);
    return response;
  }

  // A1：账号模式下遗留全局接口（无 owner 归属）不可用，一律 404（与 /api/tomorrow 非 SCOPED 路由同码）。
  // 这些路由的表没有 owner_id，无法在路由内按人过滤；先于下面的「登录门」返回，避免把假成功当可用。
  if (authn && isLegacyGlobalApi(pathname)) {
    return NextResponse.json({ object: 'error', code: 'authn.route_unavailable', message: '该接口在账号模式下不提供（遗留全局数据无 owner 归属）' }, {
      status: 404, headers: { 'cache-control': 'private, no-store', 'x-request-id': id },
    });
  }

  if (pathname === '/diary' || pathname.startsWith('/diary/')) {
    return authn ? new NextResponse(null, { status: 404 }) : NextResponse.next();
  }
  // P0: availability first — a route the deployment does not offer answers 404
  // to everyone (authn or not); only offered routes reach the session check below.
  // Account mode only admits routes with actor-scoped data. Shared legacy routes and
  // device push callbacks retain their demo contract when the feature is off.
  const tomorrowApi = /^\/api\/tomorrow\/([^/]+)(?:\/|$)/.exec(pathname);
  // 2026-12-07 接口层修复：'intent' / 'candidates' 已登记 SCOPED_APIS（此前生产实测
  // POST /api/tomorrow/intent、GET /api/tomorrow/candidates 恒 404 authn.route_unavailable）。
  // candidates 的可用性不再依赖开关——路由内部自行判 candidate.disabled；开关只放开
  // 设备推送回调（push / push/tick）这两个非 SCOPED 路由。旧接线把三者绑在一起，
  // 开关关时 candidates 也被可用性门禁挡成 404。
  const candidateApi = process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED === '1' &&
    ['/api/tomorrow/push', '/api/tomorrow/push/tick'].includes(pathname);
  // (The gate is API-only: pages are never "unavailable" — they are either
  // public or protection-gated below. Without this scope the gate would 404
  // every page in account mode, since a page path is not a scoped API.)
  // (The gate is tomorrow-API-only: a non-tomorrow API such as /api/state or
  // /api/admin/* is not "unavailable" — it reaches the protection block and
  // its own handler. Without this scope the gate 404'd those routes too.)
  if (authn && pathname.startsWith('/api/') && !PUBLIC_PATHS.includes(pathname) && pathname !== '/api/chat' &&
      !isOwnerPushRoute(request, url) && !/^\/api\/(?:tasks|files)(?:\/|$)/.test(pathname) &&
      (!candidateApi && tomorrowApi && !SCOPED_APIS.has(tomorrowApi[1]))) {
    return NextResponse.json({ object: 'error', code: 'authn.route_unavailable' }, {
      status: 404, headers: { 'cache-control': 'private, no-store', 'x-request-id': id },
    });
  }

  // Page protection (account mode only): every non-public page and API route
  // requires a live session. The session route itself is public, so the
  // internal check below never recurses into this branch.
  if (authn && !PROTECTION_PUBLIC_PATHS.has(pathname)
    && !PROTECTION_PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))
    && !pathname.startsWith(AUTHN_API_PREFIX)) {
    let loggedIn = false;
    let protectionOff = false;
    try {
      // 内部会话回查地址：公网穿透/反代下 Host 是外部地址（HTTPS 自签或公网），
      // 回查必须固定到本机 loopback，否则 fetch 会绕到外部入口（证书/超时）导致 401。
      const sessionCheckBase = process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE || request.url;
      const sessionRes = await fetch(new URL('/api/tomorrow/authn/session', sessionCheckBase), {
        headers: { cookie: request.headers.get('cookie') || '' },
        cache: 'no-store',
      });
      if (sessionRes.status === 404) {
        protectionOff = true;
      } else if (sessionRes.status === 200) {
        const body = await sessionRes.json().catch(() => null);
        loggedIn = !!(body && body.ok);
      }
    } catch {
      console.log('[req] ' + JSON.stringify({ ts: new Date().toISOString(), id, method: request.method, path: pathname, sessionCheck: 'error' }));
    }
    if (!protectionOff && !loggedIn) {
      if (pathname.startsWith('/api/')) {
        return NextResponse.json({ object: 'error', code: 'authn.unauthorized', message: '未登录或会话已过期' }, {
          status: 401, headers: { 'cache-control': 'private, no-store', 'x-request-id': id },
        });
      }
      // 未登录页面跳转：管理页（/admin）去管理登录页 /login；用户产品页（tomorrow.html 等）去用户登录页 user-login.html。
      const loginPage = pathname.startsWith('/admin') ? '/login' : '/user-login.html';
      return NextResponse.redirect(new URL(loginPage + '?next=' + encodeURIComponent(pathname + url.search), request.url), 302);
    }
  }
  if (MUSE_PATHS.has(pathname)) {
    // 2026-12-03 内测修复：账号注入版页面（/authenticated-muse）实测有缺陷——
    // 直接访问返回 1KB 登录页（authenticateRequest 失败）且 view.js 把 voiceWsEnsure 注释掉
    // （语音连续对话失效）。而 public 原版页面在 cookie 认证下功能全部正常（语音/记忆/对话已验）。
    // 因此暂时关闭重写，统一返回原版页面；账号隔离改用 tm-owner + tomorrow.v1.<ownerId> 客户端方案。
    const page = NextResponse.next();
    // Mode hint only. Every API still verifies the session independently.
    page.headers.append('Server-Timing', authn ? 'tm-account' : 'tm-demo');
    return page;
  }

  // 鉴权（仅在配置了 OPERATOR_KEY 时生效）
  const key = process.env.OPERATOR_KEY;
  if (key && !authn && pathname.startsWith('/api/') && !PUBLIC_PATHS.includes(pathname)) {
    const provided = request.headers.get('x-operator-key') || (request.cookies.get('operator_key') || {}).value;
    if (!(await timingSafeEqual(provided, key))) {
      const res = NextResponse.json({ error: 'unauthorized', code: 'auth.required' }, { status: 401 });
      res.headers.set('x-request-id', id);
      console.log('[req] ' + JSON.stringify({ ts: new Date().toISOString(), id, method: request.method, path: pathname, status: 401, durMs: Date.now() - started }));
      return res;
    }
  }

  const res = NextResponse.next();
  if (authn && pathname.startsWith('/api/') && !PUBLIC_PATHS.includes(pathname)) {
    res.headers.set('cache-control', 'private, no-store');
    res.headers.set('vary', 'Cookie, x-tomorrow-owner');
  }
  res.headers.set('x-request-id', id);
  console.log('[req] ' + JSON.stringify({ ts: new Date().toISOString(), id, method: request.method, path: pathname, durMs: Date.now() - started }));
  return res;
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|txt|xml|json|woff|woff2|ttf|eot)$).*)'] };
