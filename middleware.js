import { NextResponse } from 'next/server';

// M5-1 结构化日志 + request id
// M5-3 单操作者密钥鉴权：设置环境变量 OPERATOR_KEY 后启用（默认关闭，便于本地开发）
const PUBLIC_PATHS = ['/api/health'];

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
  const { pathname } = new URL(request.url);

  // 鉴权（仅在配置了 OPERATOR_KEY 时生效）
  const key = process.env.OPERATOR_KEY;
  if (key && pathname.startsWith('/api/') && !PUBLIC_PATHS.includes(pathname)) {
    const provided = request.headers.get('x-operator-key') || (request.cookies.get('operator_key') || {}).value;
    if (!(await timingSafeEqual(provided, key))) {
      const res = NextResponse.json({ error: 'unauthorized', code: 'auth.required' }, { status: 401 });
      res.headers.set('x-request-id', id);
      console.log('[req] ' + JSON.stringify({ ts: new Date().toISOString(), id, method: request.method, path: pathname, status: 401, durMs: Date.now() - started }));
      return res;
    }
  }

  const res = NextResponse.next();
  res.headers.set('x-request-id', id);
  console.log('[req] ' + JSON.stringify({ ts: new Date().toISOString(), id, method: request.method, path: pathname, durMs: Date.now() - started }));
  return res;
}

export const config = { matcher: ['/api/:path*'] };
