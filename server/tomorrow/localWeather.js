// 首屏授权 · 按用户当场同意的取整坐标查一次本地天气（只读、不落库、不写盘；失败明确 ok:false）。
// 放在 server 层供 API 路由调用（遵守架构分层：app/api → server）。聊天天气工具走 lib/sources.js 的 CITY（2026-12-16 起全站当地=天津）。
// R9.8（用户明确：所有账号当地都在天津）：坐标落在天津行政范围内时返回 city='天津'（只做本地范围判断，不逆地理编码）；范围外 city=null，文案仍说「你那边」。
// 观测能力门禁与 server/ports/capability.js 的 REAL_OBSERVATION 同口径（enabled = REAL_OBSERVATION_ENABLED==='1'）；
// 这里不直接 import 该 L1 模块，避免新增 L4→L1 架构边（archtest 五层护栏要求新增边为 0）。
function observationGate() {
  if (process.env.REAL_OBSERVATION_ENABLED === '1') return { ok: true };
  return { ok: false, error: 'REAL_OBSERVATION disabled', gateCode: 'capability_disabled' };
}

const WEATHER_CODE = { 0: '晴', 1: '多云', 2: '多云', 3: '阴', 45: '雾', 48: '雾', 51: '小雨', 53: '小雨', 55: '中雨', 56: '冻雨', 57: '冻雨', 61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨', 71: '小雪', 73: '中雪', 75: '大雪', 77: '米雪', 80: '阵雨', 81: '阵雨', 82: '强阵雨', 85: '阵雪', 86: '强阵雪', 95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷阵雨伴冰雹' };

function finite(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

// 纯校验（R7.2 QA）：缺参/空串不能走 Number(null)=0 变成 (0,0)；只接受可解析的有限数值与经纬度范围。
export function parseWeatherCoords(latRaw, lonRaw) {
  if (latRaw === null || latRaw === undefined || lonRaw === null || lonRaw === undefined) return { ok: false, code: 'weather.invalid_coords' };
  const latText = String(latRaw).trim();
  const lonText = String(lonRaw).trim();
  if (!latText || !lonText) return { ok: false, code: 'weather.invalid_coords' };
  const lat = Number(latText);
  const lon = Number(lonText);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return { ok: false, code: 'weather.invalid_coords' };
  return { ok: true, lat, lon };
}

// 天津行政范围（保守包围盒；用于把「当地」说成「天津」，范围外不乱标城市）。
const LOCAL_CITY_BOXES = [
  { city: '天津', minLat: 38.55, maxLat: 40.25, minLon: 116.70, maxLon: 118.10 },
];
export function localCityForCoords(lat, lon) {
  const la = Number(lat), lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || la < -90 || la > 90 || lo < -180 || lo > 180) return null;
  for (const b of LOCAL_CITY_BOXES) {
    if (la >= b.minLat && la <= b.maxLat && lo >= b.minLon && lo <= b.maxLon) return b.city;
  }
  return null;
}

export async function getWeatherAt(lat, lon) {
  const observation = observationGate();
  if (!observation.ok) {
    return { ok: false, error: observation.error, errorCode: 'weather.capability_disabled', gateCode: observation.gateCode, temp: null, code: null, text: '' };
  }
  try {
    const la = Number(lat);
    const lo = Number(lon);
    if (!Number.isFinite(la) || !Number.isFinite(lo) || la < -90 || la > 90 || lo < -180 || lo > 180) {
      throw new Error('invalid coordinates');
    }
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${la.toFixed(2)}&longitude=${lo.toFixed(2)}&current=temperature_2m,weather_code&timezone=auto`;
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`http ${r.status}`);
    const j = await r.json();
    const cur = j.current || {};
    if (!finite(cur.temperature_2m)) throw new Error('weather payload incomplete');
    const code = finite(cur.weather_code) ? cur.weather_code : null;
    return {
      ok: true,
      temp: Math.round(cur.temperature_2m * 10) / 10,
      code,
      // 未知/缺失 code 不能伪装成「多云」；如实显示未知天气（R7.2 QA 修正）。
      text: Object.prototype.hasOwnProperty.call(WEATHER_CODE, code) ? WEATHER_CODE[code] : '未知天气',
      timezone: typeof j.timezone === 'string' ? j.timezone : null,
      city: localCityForCoords(la, lo),
      fetchedAt: new Date().toISOString(),
    };
  } catch (e) {
    return { ok: false, error: e.message, errorCode: 'weather.upstream_failed', temp: null, code: null, text: '' };
  }
}
