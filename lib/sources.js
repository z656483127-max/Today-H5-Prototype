// 信息源适配器：天气（open-meteo）、资讯（RSS）、本地日程（demo）
export const CITY = { name: '上海', lat: 31.23, lon: 121.47 };

export async function getWeather() {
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
    return { city: CITY.name, ok: false, error: e.message, temp: 18, today: { max: 21, min: 13, rain: 10 }, tomorrow: { max: 22, min: 14, rain: 20 } };
  }
}

const WEATHER_CODE = { 0: '晴', 1: '多云', 2: '多云', 3: '阴', 45: '雾', 48: '雾', 51: '小雨', 53: '小雨', 55: '中雨', 61: '小雨', 63: '中雨', 65: '大雨', 71: '小雪', 73: '中雪', 80: '阵雨', 81: '阵雨', 82: '强阵雨', 95: '雷阵雨' };
export function weatherText(w) {
  const t = WEATHER_CODE[w.code] || '多云';
  return `${w.city} ${t} ${w.temp}°C（今日 ${w.today.min}~${w.today.max}°C，降水概率 ${w.today.rain}%；明日 ${w.tomorrow.min}~${w.tomorrow.max}°C）`;
}

export async function getNews() {
  const feeds = ['https://sspai.com/feed', 'https://www.36kr.com/feed', 'https://rsshub.app/zhihu/hotlist'];
  for (const url of feeds) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { 'user-agent': 'Mozilla/5.0 TodayPrototype' } });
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
  return {
    ok: false,
    source: 'fallback',
    items: [
      'AI 芯片供应链出现新变化，下游厂商开始调整备货节奏',
      '本地生活补贴新规落地，商家侧结算周期缩短',
      '多模态模型推理成本继续下降，长文本场景开始规模化',
      '本周科技行业值得关注的 5 个产品动向',
    ],
  };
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
