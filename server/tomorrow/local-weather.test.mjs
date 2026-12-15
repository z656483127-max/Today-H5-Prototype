// R7.2 QA：本地天气纯函数回归（缺参不再默认 (0,0)、未知 code 不冒充多云、门禁/上游失败如实）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWeatherCoords, getWeatherAt, localCityForCoords } from './localWeather.js';

test('parseWeatherCoords：缺参/空串/数组字符串/NaN/Infinity/越界 → invalid；合法数值 trim 后接受', () => {
  for (const [lat, lon] of [
    [null, '121.47'], ['31.23', null], [undefined, undefined], ['', '121.47'], ['31.23', '  '],
    ['abc', '1'], ['31.23', 'NaN'], ['Infinity', '1'], ['91', '1'], ['-90.1', '1'], ['1', '181'], ['1', '-180.1'],
    ['31.23,1', '121.47'],
  ]) {
    const r = parseWeatherCoords(lat, lon);
    assert.equal(r.ok, false, 'should reject ' + String(lat) + ',' + String(lon));
    assert.equal(r.code, 'weather.invalid_coords');
  }
  for (const [lat, lon] of [[0, 0], ['31.23', '121.47'], [' -33.87 ', '151.21'], [90, 180], [-90, -180]]) {
    const r = parseWeatherCoords(lat, lon);
    assert.equal(r.ok, true, 'should accept ' + String(lat) + ',' + String(lon));
    assert.equal(typeof r.lat, 'number'); assert.equal(typeof r.lon, 'number');
  }
});

test('getWeatherAt：REAL_OBSERVATION 关闭 → capability_disabled；不调用上游', async () => {
  const oldFlag = process.env.REAL_OBSERVATION_ENABLED; const oldFetch = globalThis.fetch; let calls = 0;
  process.env.REAL_OBSERVATION_ENABLED = '0'; globalThis.fetch = async () => { calls++; throw new Error('should not fetch'); };
  try {
    const w = await getWeatherAt(31.23, 121.47);
    assert.equal(w.ok, false); assert.equal(w.errorCode, 'weather.capability_disabled'); assert.equal(calls, 0);
  } finally { if (oldFlag === undefined) delete process.env.REAL_OBSERVATION_ENABLED; else process.env.REAL_OBSERVATION_ENABLED = oldFlag; globalThis.fetch = oldFetch; }
});

test('getWeatherAt：成功解析 + 未知 weather_code → 未知天气（不伪装多云）+ 非 200/缺字段 → upstream_failed', async () => {
  const oldFlag = process.env.REAL_OBSERVATION_ENABLED; const oldFetch = globalThis.fetch;
  process.env.REAL_OBSERVATION_ENABLED = '1';
  try {
    globalThis.fetch = async (url) => ({ ok: true, json: async () => ({ current: { temperature_2m: 4.66, weather_code: 3 }, timezone: 'Asia/Shanghai' }) });
    let w = await getWeatherAt(31.234, 121.477);
    assert.equal(w.ok, true); assert.equal(w.temp, 4.7); assert.equal(w.text, '阴'); assert.equal(w.code, 3);
    globalThis.fetch = async (url) => ({ ok: true, json: async () => ({ current: { temperature_2m: 12, weather_code: 1234 } }) });
    w = await getWeatherAt(1, 2); assert.equal(w.ok, true); assert.equal(w.text, '未知天气');
    globalThis.fetch = async () => ({ ok: false, status: 503 });
    w = await getWeatherAt(1, 2); assert.equal(w.ok, false); assert.equal(w.errorCode, 'weather.upstream_failed'); assert.equal(w.temp, null);
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ current: {} }) });
    w = await getWeatherAt(1, 2); assert.equal(w.ok, false); assert.equal(w.errorCode, 'weather.upstream_failed');
  } finally { if (oldFlag === undefined) delete process.env.REAL_OBSERVATION_ENABLED; else process.env.REAL_OBSERVATION_ENABLED = oldFlag; globalThis.fetch = oldFetch; }
});

test('R9.8 天津本地城市：坐标落于天津范围 → city=天津；范围外 → null（不编城市）', async () => {
  assert.equal(localCityForCoords(39.08, 117.20), '天津', '天津市区坐标');
  assert.equal(localCityForCoords(39.13, 117.20), '天津');
  assert.equal(localCityForCoords(38.9, 117.7), '天津');
  assert.equal(localCityForCoords(31.23, 121.47), null, '上海坐标不标天津');
  assert.equal(localCityForCoords(39.9, 116.4), null, '北京坐标不标天津');
  assert.equal(localCityForCoords('abc', 117.2), null);
  const oldFlag = process.env.REAL_OBSERVATION_ENABLED; const oldFetch = globalThis.fetch;
  process.env.REAL_OBSERVATION_ENABLED = '1';
  try {
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ current: { temperature_2m: -3, weather_code: 1 }, timezone: 'Asia/Shanghai' }) });
    let w = await getWeatherAt(39.08, 117.20);
    assert.equal(w.ok, true); assert.equal(w.city, '天津'); assert.equal(w.text, '多云'); assert.equal(w.temp, -3);
    w = await getWeatherAt(31.23, 121.47);
    assert.equal(w.ok, true); assert.equal(w.city, null, '范围外不标城市');
  } finally { if (oldFlag === undefined) delete process.env.REAL_OBSERVATION_ENABLED; else process.env.REAL_OBSERVATION_ENABLED = oldFlag; globalThis.fetch = oldFetch; }
});
