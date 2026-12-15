// B1 · UI manifest 只读口（L5 HTTP 适配器）：GET /api/tomorrow/ui-manifest
// owner 会话校验统一走 readForOwner（private,no-store + 统一错误信封）；业务构造在 L4 application/uiManifest。
// 与 /api/tomorrow/capabilities（模型能力目录）相互独立，不改后者。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { buildUiManifest } from '@/server/tomorrow/application/uiManifest';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  return readForOwner(request, () => buildUiManifest());
}
