// 信息源适配器：天气（open-meteo）、资讯（RSS）、本地日程（demo）
import { CAP, gate } from '../server/ports/capability.js';
export const CITY = { name: '上海', lat: 31.23, lon: 121.47 };

export async function getWeather() {
  const observation = gate(CAP.REAL_OBSERVATION);
  if (!observation.ok) {
    // "code" here is the numeric weather condition used by existing consumers.
    return { city: CITY.name, ok: false, error: observation.reason, gateCode: observation.code,
      temp: null, humidity: null, wind: null, code: null, today: null, tomorrow: null };
  }
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${CITY.lat}&longitude=${CITY.lon}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max&timezone=Asia%2FShanghai&forecast_days=2`;
    const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`http ${r.status}`);
    const j = await r.json();
    const cur = j.current || {};
    const d = j.daily || {};
    return {
      city: CITY.name,
      temp: cur.temperature_2m,
      humidity: cur.relative_humidity_2m,
      wind: cur.wind_speed_10m,
      code: cur.weather_code,
      today: { max: d.temperature_2m_max?.[0], min: d.temperature_2m_min?.[0], rain: d.precipitation_probability_max?.[0] },
      tomorrow: { max: d.temperature_2m_max?.[1], min: d.temperature_2m_min?.[1], rain: d.precipitation_probability_max?.[1] },
      ok: true,
    };
  } catch (e) {
    // H10 安全加固：失败必须显式失败，不得返回硬编码"可信"温度被上层当成真实天气呈现。
    return { city: CITY.name, ok: false, error: e.message, temp: null, humidity: null, wind: null, code: null, today: null, tomorrow: null };
  }
}

const WEATHER_CODE = { 0: '晴', 1: '多云', 2: '多云', 3: '阴', 45: '雾', 48: '雾', 51: '小雨', 53: '小雨', 55: '中雨', 61: '小雨', 63: '中雨', 65: '大雨', 71: '小雪', 73: '中雪', 80: '阵雨', 81: '阵雨', 82: '强阵雨', 95: '雷阵雨' };

function isFiniteNum(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

// 可用天气：ok 且温度/今日/明日关键数值齐全；否则视为获取失败（上层不得渲染为真实天气）。
export function isWeatherUsable(w) {
  return !!w
    && w.ok === true
    && isFiniteNum(w.temp)
    && !!w.today && isFiniteNum(w.today.min) && isFiniteNum(w.today.max) && isFiniteNum(w.today.rain)
    && !!w.tomorrow && isFiniteNum(w.tomorrow.min) && isFiniteNum(w.tomorrow.max);
}

export function weatherText(w) {
  if (!isWeatherUsable(w)) return '天气获取失败';
  const t = WEATHER_CODE[w.code] || '多云';
  const rain = isFiniteNum(w.tomorrow.rain) ? `，明日降水概率 ${w.tomorrow.rain}%` : '';
  return `${w.city} ${t} ${w.temp}°C（今日 ${w.today.min}~${w.today.max}°C，降水概率 ${w.today.rain}%；明日 ${w.tomorrow.min}~${w.tomorrow.max}°C${rain}）`;
}

export async function getNews() {
  const observation = gate(CAP.REAL_OBSERVATION);
  if (!observation.ok) return { ...observation, source: null, items: [] };
  const feeds = ['https://sspai.com/feed', 'https://www.36kr.com/feed', 'https://rsshub.app/zhihu/hotlist'];
  for (const url of feeds) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { 'user-agent': 'Mozilla/5.0 TomorrowPrototype' } });
      if (!r.ok) continue;
      const xml = await r.text();
      const items = [...xml.matchAll(/<item>[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>[\s\S]*?<\/item>/g)]
        .map((m) => m[1].replace(/<[^>]+>/g, '').trim())
        .filter(Boolean)
        .slice(0, 6);
      if (items.length >= 3) return { ok: true, source: url, items };
    } catch {
      /* next */
    }
  }
  return { ok: false, code: 'news.unavailable', source: null, items: [] };
}

export function isNewsUsable(news) {
  return news?.ok === true && Boolean(news.source) && news.source !== 'fallback'
    && Array.isArray(news.items) && news.items.length > 0;
}

export function getAgenda() {
  // demo 日程（真实版本接日历 OAuth）
  const h = new Date().getHours();
  return [
    { time: '10:00', text: '项目周会（线上）' },
    { time: '14:30', text: '和设计对齐 H5 原型' },
    { time: '20:00', text: h >= 20 ? '晚间复盘（已到点）' : '晚间复盘' },
  ];
}

export async function collectContext() {
  const [weather, news] = await Promise.all([getWeather(), getNews()]);
  return {
    weather,
    news,
    agenda: getAgenda(),
    weatherText: weatherText(weather),
  };
}
