import path from 'node:path';

export const AUTHN_COOKIE = 'tomorrow_session';
export const SESSION_TTL_SECONDS = 24 * 60 * 60;

export function authnEnabled(env = process.env) {
  return env.TOMORROW_AUTHN_ENABLED === '1';
}

export function authnDbPath(env = process.env) {
  return env.TOMORROW_AUTHN_DB || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'authn.sqlite');
}

// ── 站点 origin（2026-12-10 稳定性线）────────────────────────────────────────────
// 旧实现只有 `env.TOMORROW_AUTHN_ORIGIN || request.url`：cpolar 免费隧道换子域后，
// 环境里残留的旧域会让登录 CSRF 的 Origin 校验 403（必须人工改 env + 重启）。
// 现在的解析顺序：
//   ① TOMORROW_AUTHN_ORIGIN（显式配置，可写 'auto' 表示跟随请求）
//   ② TOMORROW_PUBLIC_ORIGIN（部署清单里的公网入口，同一份配置源）
//   ③ 请求本身（优先 x-forwarded-proto/host，兼容隧道反代）
// 另外 acceptedOrigins() 把「配置的 origin」与「请求实际 origin」都视为同源：
// 只放宽同源判定（仍要求 Sec-Fetch-Site 非 cross-site / X-Requested-With: fetch），
// 换隧道后无需重启即可继续登录；Host 伪造防护由 Origin 必须匹配其中一项兜住。
function parseHttpOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw || /^auto$/i.test(raw)) return null;
  if (!/^https?:\/\//i.test(raw)) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch { return null; }
}

export function configuredAuthnOrigin(env = process.env) {
  return parseHttpOrigin(env.TOMORROW_AUTHN_ORIGIN);
}

export function configuredPublicOrigin(env = process.env) {
  return parseHttpOrigin(env.TOMORROW_PUBLIC_ORIGIN);
}

/** 请求实际入口（优先反向代理头；隧道下 Host 就是公网域）。 */
export function requestOriginFromRequest(request) {
  try {
    const url = new URL(request.url);
    const headers = request && request.headers;
    const proto = String((headers && headers.get && headers.get('x-forwarded-proto')) || '').split(',')[0].trim().toLowerCase();
    const host = String((headers && headers.get && headers.get('x-forwarded-host')) || '').split(',')[0].trim();
    if ((proto === 'http' || proto === 'https') && host) {
      const forwarded = new URL(url.toString());
      forwarded.protocol = proto + ':';
      forwarded.host = host;
      // host 属性不含端口：转发头没带端口时清掉回环 URL 上的 3803，别把内部端口带进公网 origin。
      if (!/:\d+$/.test(host)) forwarded.port = '';
      return forwarded;
    }
    return url;
  } catch {
    return null;
  }
}

export function requestOrigin(request, env = process.env) {
  try {
    return configuredAuthnOrigin(env) || configuredPublicOrigin(env) || requestOriginFromRequest(request);
  } catch {
    return null;
  }
}

/** 可接受的同源集合：配置 origin（authn/public）+ 请求实际 origin。 */
export function acceptedOrigins(request, env = process.env) {
  const out = new Set();
  for (const url of [configuredAuthnOrigin(env), configuredPublicOrigin(env), requestOriginFromRequest(request)]) {
    if (url && (url.protocol === 'https:' || url.protocol === 'http:')) out.add(url.origin);
  }
  return out;
}

export function allowsLoopbackHttp(url, env = process.env) {
  if (url?.protocol !== 'http:') return false;
  const host = String(url?.hostname || '');
  if (env.TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK === '1'
    && ['localhost', '127.0.0.1', '[::1]'].includes(host)) return true;
  // 内测临时通道（默认关）：局域网私有网段 HTTP 放行——仅限公司内网 beta（TODO 2026-12-11 slim 线；负责人：安全/部署线——beta 结束后移除或转正式策略），
  // 正式部署必须 HTTPS（TOMORROW_AUTHN_ORIGIN=https://…），不得长期开启。
  if (env.TOMORROW_AUTHN_ALLOW_HTTP_LAN === '1') {
    // 安全修复（2026-12-11）：只放行「精确 IPv4 私有网段」，不再按字符串前缀匹配。
    // 旧写法 /^(10\.|192\.168\.|...)/ 会把 10.evil.com、192.168.1.1.evil.com、
    // 172.16.attacker.example 这类域名当内网放行（DNS 重绑定/外网域名伪装内网）。
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4) {
      const [a, b, c, d] = ipv4.slice(1).map(Number);
      if ([a, b, c, d].some((x) => x > 255)) return false;
      if (a === 10) return true;
      if (a === 192 && b === 168) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      return false;
    }
    return ['localhost', '127.0.0.1', '[::1]'].includes(host);
  }
  return false;
}

export function normalizeUsername(username) {
  if (typeof username !== 'string') return '';
  const normalized = username.trim().normalize('NFC').toLowerCase();
  return normalized && Buffer.byteLength(normalized) <= 128 && !/[\p{C}]/u.test(normalized) ? normalized : '';
}

export function validPassword(password) {
  if (typeof password !== 'string') return false;
  const length = Buffer.byteLength(password);
  return length >= 8 && length <= 72;
}
