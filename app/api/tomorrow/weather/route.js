// 首屏授权 · 本地天气（只读）：GET /api/tomorrow/weather?lat=&lon=
// 只在用户点「允许定位」后由首屏带取整坐标（2 位小数）查一次；不落库、不保存用户/坐标、不追踪。
// 进程内仅按取整坐标短缓存天气结果 10 分钟（key 只有坐标、不含 owner，用于减少外呼）；不写磁盘。
// 鉴权：ownerSession（readForOwner）；失败明确 ok:false，不拿固定上海天气冒充本地天气。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { getWeatherAt } from '@/server/tomorrow/localWeather';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 10 * 60 * 1000;
const NO_STORE = { 'Cache-Control': 'private, no-store' };
const cache = new Map();

export function GET(request) {
  return readForOwner(request, async () => {
    const q = new URL(request.url).searchParams;
    const latRaw = q.get('lat');
    const lonRaw = q.get('lon');
    if (latRaw === null || lonRaw === null || String(latRaw).trim() === '' || String(lonRaw).trim() === '') {
      return Response.json({ object: 'local-weather', ok: false, code: 'weather.invalid_coords', message: '位置参数不对' }, { status: 400, headers: NO_STORE });
    }
    const lat = Number(latRaw);
    const lon = Number(lonRaw);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return Response.json({ object: 'local-weather', ok: false, code: 'weather.invalid_coords', message: '位置参数不对' }, { status: 400, headers: NO_STORE });
    }
    const key = lat.toFixed(2) + ',' + lon.toFixed(2);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      return Response.json({ object: 'local-weather', ...hit.value, cached: true }, { headers: NO_STORE });
    }
    const w = await getWeatherAt(lat, lon);
    const value = w.ok
      ? { ok: true, temp: w.temp, code: w.code, text: w.text, timezone: w.timezone }
      : {
        ok: false,
        code: w.errorCode || 'weather.upstream_failed',
        message: w.errorCode === 'weather.capability_disabled' ? '本地天气暂未开放；位置已记下，不耽误用。' : '天气没取到，稍后再试',
      };
    if (w.ok) {
      if (cache.size > 64) cache.clear();
      cache.set(key, { at: Date.now(), value });
    }
    return Response.json({ object: 'local-weather', ...value, cached: false }, { headers: NO_STORE });
  });
}
