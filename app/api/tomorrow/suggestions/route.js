// 动态灵感 / 「此刻可做」读口（只读）：GET /api/tomorrow/suggestions
//
// 鉴权：ownerSession（demo 单 owner / 账号模式 owner 分区）——只读当前登录 owner 的任务/日程/记忆/待确认/材料/项目/最近对话；
//       不读他人数据、不写库、不调模型、不落盘。响应头 private, no-store（每次按当前数据实时生成，不缓存旧快照）。
// 参数：
//   surface=inspiration|chat|side|today   （默认 inspiration；当前各 surface 共用同一候选池，回显 surface 供后续分面排序）
//   limit=3..5                            （默认 4；越界夹紧）
//   exclude=id1,id2                       （冷却/已展示的 id，最多 50；有替代时不再出，候选不足时按序回卷补齐）
//   refresh=1                             （换一批；在未给 exclude 时把窗口后移一批；与 exclude 同用时以 exclude 为准）
//   seed=xxx                              （可选；未给 exclude/refresh 时按 seed 确定性轮转，同 seed 同数据稳定）
// 形状：{object:'suggestions', ownerScoped, surface, businessDate(Asia/Shanghai), timezone, asOf, version,
//        count, items:[{id,text,kind,action,reason,sourceRefs:[{type,id,label}],grounded,starter,appropriate,personalized,route}],
//        mode:'live'|'mixed'|'starter', personalized, appropriate, starter,
//        batch:{...}, cooldown:{...}, signals:{...}, dropped:{...}, routePolicy}
// 失败：鉴权 401/403 由 ownerRead 统一信封；读口全失败 → 503 {object:'error',code:'store.unavailable'}（前端诚实兜底，不假装个性化）。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { buildSuggestions, parseSuggestionQuery } from '@/server/tomorrow/application/suggestions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  return readForOwner(request, (actor) => {
    const q = parseSuggestionQuery(new URL(request.url).searchParams);
    return buildSuggestions(actor, { ...q, now: Date.now(), env: process.env });
  });
}
