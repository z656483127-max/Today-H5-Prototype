import { NextResponse } from 'next/server';

// M5-1 结构化日志 + request id
// M5-3 单操作者密钥鉴权：设置环境变量 OPERATOR_KEY 后启用（默认关闭，便于本地开发）
const PUBLIC_PATHS = ['/api/health'];

export function middleware(request) {
  const incoming = request.headers.get('x-request-id');
  const id = incoming && /^[A-Za-z0-9_-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  const started = Date.now();
  const { pathname } = new URL(request.url);

  // 鉴权（仅在配置了 OPERATOR_KEY 时生效）
  const key = process.env.OPERATOR_KEY;
  if (key && pathname.startsWith('/api/') && !PUBLIC_PATHS.includes(pathname)) {
    const provided = request.headers.get('x-operator-key') || (request.cookies.get('operator_key') || {}).value;
    if (provided !== key) {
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
