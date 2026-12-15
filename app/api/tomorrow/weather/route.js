// 首屏授权 · 本地天气（只读）：GET /api/tomorrow/weather?lat=&lon=
// 只在用户点「允许定位」后由首屏带取整坐标（2 位小数）查一次；不落库、不保存用户/坐标、不追踪。
// 进程内仅按取整坐标短缓存天气结果 10 分钟（key 只有坐标、不含 owner，用于减少外呼）；不写磁盘。
// 鉴权：ownerSession（readForOwner）；失败明确 ok:false，不拿固定城市天气冒充本地天气。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { getWeatherAt, parseWeatherCoords } from '@/server/tomorrow/localWeather';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CACHE_TTL_MS = 10 * 60 * 1000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 12; // 每 owner 每分钟最多 12 次天气读取（已缓存的也算，避免拿它探测/刷上游）
const CACHE_MAX = 128;
const NO_STORE = { 'Cache-Control': 'private, no-store' };
const cache = new Map(); // key = actor|lat2,lon2（per-owner，避免 cached 成为跨账号“是否有人查过该坐标”的侧信道）
const inflight = new Map(); // 同 owner 同坐标并发只外呼一次
const rates = new Map(); // actor -> 时间戳数组

export function GET(request) {
  return readForOwner(request, async (actor) => {
    const who = String(actor || '');
    const q = new URL(request.url).searchParams;
    const latRaw = q.get('lat');
    const lonRaw = q.get('lon');
    const coords = parseWeatherCoords(latRaw, lonRaw);
    if (!coords.ok) {
      return Response.json({ object: 'local-weather', ok: false, code: 'weather.invalid_coords', message: '位置参数不对' }, { status: 400, headers: NO_STORE });
    }
    const { lat, lon } = coords;
    const now = Date.now();
    const windowStart = now - RATE_WINDOW_MS;
    const hits = (rates.get(who) || []).filter((t) => t > windowStart);
    if (hits.length >= RATE_MAX) {
      rates.set(who, hits);
      return Response.json({ object: 'local-weather', ok: false, code: 'weather.rate_limited', message: '查天气有点频繁，稍等一会儿再试' }, { status: 429, headers: NO_STORE });
    }
    hits.push(now);
    rates.set(who, hits);
    if (rates.size > 512) { for (const [k, v] of rates) { if (!v.some((t) => t > windowStart)) rates.delete(k); } }
    const key = who + '|' + lat.toFixed(2) + ',' + lon.toFixed(2);
    const hit = cache.get(key);
    if (hit && now - hit.at < CACHE_TTL_MS) {
      return Response.json({ object: 'local-weather', ...hit.value, cached: true }, { headers: NO_STORE });
    }
    let pending = inflight.get(key);
    if (!pending) {
      pending = getWeatherAt(lat, lon).finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    const w = await pending;
    const value = w.ok
      ? { ok: true, temp: w.temp, code: w.code, text: w.text, timezone: w.timezone, city: w.city || null }
      : {
        ok: false,
        code: w.errorCode || 'weather.upstream_failed',
        message: w.errorCode === 'weather.capability_disabled' ? '本地天气暂未开放；位置已记下，不耽误用。' : '天气没取到，稍后再试',
      };
    if (w.ok) {
      if (cache.size > CACHE_MAX) cache.clear();
      cache.set(key, { at: Date.now(), value });
    }
    return Response.json({ object: 'local-weather', ...value, cached: false }, { headers: NO_STORE });
  });
}
