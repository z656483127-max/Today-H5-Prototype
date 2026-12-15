import { NextResponse } from 'next/server';

// 2026-12-15 B0：工作台（原 app/tomorrow/workspace）已冻结并归档到
// archive/workspace-20261215/，不再作为产品路由提供。
// 旧书签 /tomorrow/workspace 保留 302 到经典版，避免 404。
// 恢复工作台见 archive/workspace-20261215/README-ARCHIVE.md。
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  return NextResponse.redirect(new URL('/tomorrow.html', request.url), 302);
}
