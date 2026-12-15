/* ============================================================================
   Tomorrow H5 · tomorrow-opening-hook — 引导完成后的开局钩子（纯函数，无 DOM/网络/存储）
   ----------------------------------------------------------------------------
   输入只有 onboarding 刚拿到、且已在本机的 S.context：weather（本地天气）与 location
   （2 位小数坐标，仅用来确认「确实授权过位置」）。不新增请求、不落盘、不展示经纬度；
   R9.8：天气接口在坐标落于天津范围时返回 city='天津'（本地范围判断，不逆地理编码）→ 文案说「天津现在 x°C、天气」；
   没有 city（范围外/旧数据）仍说「你那边现在 x°C、天气」；任何情况下都不编城市。
   可用的本地天气必须同时满足：location 有效 + weather.ok === true + temp 是有限数字 +
   at 可解析且在 12 小时内（与 tomorrow-today.js 的 localWeatherForToday 同一新鲜度口径）。
   天气文本只认短中文天气词（未知/缺失就不说天气名，也不给天气贴士）；没有位置/天气、
   天气失败/过期/温度非法时诚实回退到「钩子 + 原承诺 + 称呼/身份/先盯什么」，不冒充此刻天气。
   ----------------------------------------------------------------------------
   R9.9 文案：不再用「早上好，XX。我是 Tomorrow…」的寒暄式开场；第一句就是带反差/画面的
   钩子——按 Asia/Shanghai 时段起势（一大早 / 天黑了 / 都这个点了…），说「你关掉这个页面，
   我才开始上班；你盯着我，我反而干不了活」。第二句才自然落到真实天气/城市 + 克制的贴士
   （或回退句「你不在的时候，我也在替你留意」）与承诺「急的才来找你，不急的攒到早上」。
   ----------------------------------------------------------------------------
   输出 messages 有序：bot opening →（user 回显）→ bot 回执（+ 缺称呼时原有询问）。
   最多 2 条 bot 气泡（上限 3）；时段固定按 Asia/Shanghai（UTC+8，无夏令时）。
   ============================================================================ */
(function (root, factory) {
  if (typeof module === "object" && module.exports) { module.exports = factory(); }
  else { root.TomorrowOpeningHook = factory(); }
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  var TZ_OFFSET_MS = 8 * 3600 * 1000;
  var WEATHER_MAX_AGE_MS = 12 * 3600 * 1000;
  var NAME_ASK = "对了，我该怎么称呼你？在这儿随口告诉我就行，不说也不耽误用。";

  /* 时段：Asia/Shanghai 小时。23:00–04:59 归深夜（跨零点用 +24 处理）。
     lead 是钩子第一句的时段起势词（替代寒暄式「早上好/晚上好」）。 */
  var PERIODS = [
    { from: 5, to: 9, key: "morning", label: "早上", greet: "早上好", lead: "一大早" },
    { from: 9, to: 12, key: "forenoon", label: "上午", greet: "上午好", lead: "上午了" },
    { from: 12, to: 14, key: "noon", label: "中午", greet: "中午好", lead: "大中午的" },
    { from: 14, to: 17, key: "afternoon", label: "下午", greet: "下午好", lead: "下午了" },
    { from: 17, to: 19, key: "dusk", label: "傍晚", greet: "傍晚好", lead: "傍晚了" },
    { from: 19, to: 23, key: "evening", label: "晚上", greet: "晚上好", lead: "天黑了" },
    { from: 23, to: 29, key: "late", label: "深夜", greet: "夜深了", lead: "都这个点了" }
  ];
  var WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

  function toMs(nowMs, now) {
    var v = nowMs !== undefined && nowMs !== null ? nowMs : now;
    if (v instanceof Date) { v = v.getTime(); }
    if (typeof v !== "number") { v = Date.parse(String(v === undefined || v === null ? "" : v)); }
    return Number.isFinite(v) ? v : Date.now();
  }

  function shanghaiParts(nowMs, now) {
    var d = new Date(toMs(nowMs, now) + TZ_OFFSET_MS);
    var hour = d.getUTCHours(), minute = d.getUTCMinutes(), weekday = d.getUTCDay();
    var hh = hour < 5 ? hour + 24 : hour;
    var period = PERIODS[PERIODS.length - 1];
    for (var i = 0; i < PERIODS.length; i++) {
      if (hh >= PERIODS[i].from && hh < PERIODS[i].to) { period = PERIODS[i]; break; }
    }
    return {
      hour: hour, minute: minute,
      weekday: weekday, weekdayLabel: WEEKDAYS[weekday], isWeekend: weekday === 0 || weekday === 6,
      period: period.label, periodKey: period.key, greeting: period.greet, timeLead: period.lead,
      dateKey: d.getUTCFullYear() + "-" + ("0" + (d.getUTCMonth() + 1)).slice(-2) + "-" + ("0" + d.getUTCDate()).slice(-2)
    };
  }

  /* 城市名只信 2–4 字纯中文（如「天津」；区级 6 字长名不用，避免把「天津市和平区」当城市）；空/英文/标签/超长一律不用，退化为「你那边」。 */
  function normalizeCity(city) {
    if (typeof city !== "string") { return ""; }
    var t = city.trim();
    if (!t || t.length < 2 || t.length > 4) { return ""; }
    if (!/^[\u4e00-\u9fa5]+$/.test(t)) { return ""; }
    return t;
  }

  /* 天气文本只信短中文天气词；含数字/字母/符号/标签/过长的一律当未知，不往气泡里放。 */
  function normalizeWeatherText(text) {
    if (typeof text !== "string") { return ""; }
    var t = text.trim();
    if (!t || t.length > 10) { return ""; }
    if (!/^[\u4e00-\u9fa5]+$/.test(t)) { return ""; }
    return t;
  }

  function classifyWeatherText(text) {
    var t = normalizeWeatherText(text);
    if (!t) { return "unknown"; }
    if (/[雷雹]/.test(t)) { return "storm"; }
    if (/雪/.test(t)) { return "snow"; }
    if (/雨/.test(t)) { return "rain"; }
    if (/雾/.test(t)) { return "fog"; }
    if (/晴/.test(t)) { return "clear"; }
    if (/多云|少云/.test(t)) { return "cloudy"; }
    if (/阴/.test(t)) { return "overcast"; }
    return "unknown";
  }

  /* 与 tomorrow-today.js 的 localWeatherForToday() 同口径：ok:true、有限温度、at ≤12h。 */
  function freshLocalWeather(weather, nowMs, weatherAt) {
    if (!weather || typeof weather !== "object") { return null; }
    if (weather.ok !== true) { return null; }
    if (typeof weather.temp !== "number" || !Number.isFinite(weather.temp)) { return null; }
    var now = toMs(nowMs);
    var rawAt = weatherAt !== undefined && weatherAt !== null ? weatherAt : weather.at;
    var at;
    if (typeof rawAt === "number") { at = rawAt; }
    else if (typeof rawAt === "string" && /^\d+$/.test(rawAt.trim())) { at = Number(rawAt.trim()); }
    else { at = Date.parse(String(rawAt === undefined || rawAt === null ? "" : rawAt)); }
    if (!Number.isFinite(at) || !Number.isFinite(now)) { return null; }
    if (now - at > WEATHER_MAX_AGE_MS) { return null; }
    var text = normalizeWeatherText(weather.text);
    var category = classifyWeatherText(text);
    var hasText = category !== "unknown";
    return {
      temp: Math.round(weather.temp),
      rawTemp: weather.temp,
      text: hasText ? text : "",
      category: category,
      hasText: hasText,
      city: normalizeCity(weather.city),
      at: at
    };
  }

  function isValidLocation(location) {
    if (!location || typeof location !== "object") { return false; }
    var lat = location.lat, lon = location.lon;
    if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) { return false; }
    if (typeof lon !== "number" || !Number.isFinite(lon) || lon < -180 || lon > 180) { return false; }
    return true;
  }

  function cleanText(v, maxLen) {
    if (v === null || v === undefined) { return ""; }
    var s = String(v).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
    if (!s) { return ""; }
    var chars = Array.from(s);
    if (chars.length > maxLen) { return chars.slice(0, maxLen).join("") + "…"; }
    return s;
  }

  /* 天气贴士：阈值按显示出来的取整温度（≤8°C 冷 / ≥30°C 热）；未知天气文本不给贴士。 */
  function buildTip(category, temp, hour, weekday) {
    var cold = temp <= 8;
    var hot = temp >= 30;
    var day = hour >= 6 && hour < 19;
    var late = hour >= 23 || hour < 5;
    var weekend = weekday === 0 || weekday === 6;
    switch (category) {
      case "storm":
        return cold ? "带好伞，多穿一件，路上慢一点" : (hot ? "带好伞，注意补水，路上慢一点" : "带好伞，路上慢一点");
      case "rain":
        return cold ? "带把伞，多穿一件，路上慢一点" : (hot ? "带把伞，注意补水，路上慢一点" : "出门带把伞，路上慢一点");
      case "snow":
        return cold ? "多穿一件，路上当心滑" : (hot ? "路上当心滑，注意补水" : "路上当心滑，慢一点");
      case "fog":
        return cold ? "多穿一件，路上慢一点" : (hot ? "注意补水，路上慢一点" : "路上慢一点，注意视线");
      case "clear":
        if (cold) { return "太阳不错，出门多穿一件"; }
        if (hot) { return "太阳大，注意防晒补水"; }
        if (late) { return "忙完早点休息"; }
        if (weekend) { return "周末天气不错，出门走走"; }
        return day ? "天不错，出门走走" : "夜里回家路上慢一点";
      case "cloudy":
        if (cold) { return "出门多穿一件"; }
        if (hot) { return "天热，注意补水"; }
        if (late) { return "忙完早点休息"; }
        if (weekend) { return "周末出门正合适"; }
        return day ? "出门正合适" : "夜里回家路上慢一点";
      case "overcast":
        if (cold) { return "出门多穿一件"; }
        if (hot) { return "天热，注意补水"; }
        if (late) { return "忙完早点休息"; }
        return "出门带把伞以防万一";
      default:
        return "";
    }
  }

  /* 第一句＝钩子（称呼可省）：时段起势 + 「你关掉这个页面，我才开始上班；你盯着我，我反而干不了活。」
     第二句＝真实天气/城市 + 贴士（没有天气就回退到「你不在的时候，我也在替你留意」）+ 承诺。 */
  function buildOpeningText(parts, weather, name, tip) {
    var who = name ? name + "，" : "";
    var hook = who + parts.timeLead + "，你关掉这个页面，我才开始上班；你盯着我，我反而干不了活。";
    var promise = "急的才来找你，不急的攒到早上。";
    if (!weather) { return hook + "你不在的时候，我也在替你留意——" + promise; }
    var place = weather.city ? weather.city + "现在 " : "你那边现在 ";
    return hook + place + weather.temp + "°C" + (weather.text ? "、" + weather.text : "") + (tip ? "，" + tip : "") + "——" + promise;
  }

  function buildOpeningHook(input) {
    input = input || {};
    var nowMs = toMs(input.nowMs, input.now);
    var parts = shanghaiParts(nowMs);
    var name = cleanText(input.name, 12);
    var identity = cleanText(input.identity, 12);
    var focus = cleanText(input.focus, 80);
    var tryText = input.tryText === null || input.tryText === undefined ? "" : String(input.tryText).trim();
    var tryPile = cleanText(input.tryPile, 8);

    var hasLocation = isValidLocation(input.location);
    var weather = null;
    var tip = "";
    if (hasLocation) {
      weather = freshLocalWeather(input.weather, nowMs, input.weatherAt);
      if (weather && weather.hasText) { tip = buildTip(weather.category, weather.temp, parts.hour, parts.weekday); }
    }

    var messages = [{ role: "bot", part: "opening", text: buildOpeningText(parts, weather, name, tip) }];
    var branch = "name-ask";
    var asksName = false;

    if (tryText) {
      branch = "try";
      var pile = tryPile || "现在给";
      messages.push({ role: "user", part: "try-echo", text: tryText });
      var tryAck = "接上了——刚才这句我先分到「" + pile + "」，就按这个先办，你接着在下面说就行。";
      if (focus) {
        tryAck += "先盯的「" + focus + "」我也记下了" + (identity ? "，按你" + identity + "的日子分轻重" : "") + "；有动静先放明天页，没说的也留痕。";
      } else if (identity) {
        tryAck += "以后按你" + identity + "的日子分轻重；有动静先放明天页，没说的也留痕。";
      }
      if (!name) { tryAck += NAME_ASK; asksName = true; }
      messages.push({ role: "bot", part: "try-ack", text: tryAck });
    } else if (focus) {
      branch = "focus";
      messages.push({ role: "user", part: "focus-echo", text: "先帮我盯：" + focus });
      var focusAck = "你选的「" + focus + "」我先盯着了" + (identity ? "，按你" + identity + "的日子分轻重" : "") + "；有动静我先放明天页，没说的也留痕。";
      if (!name) { focusAck += NAME_ASK; asksName = true; }
      messages.push({ role: "bot", part: "focus-ack", text: focusAck });
    } else if (name || identity) {
      branch = "profile";
      var profileAck;
      if (name && identity) { profileAck = "称呼和样子都记下了。以后按你" + identity + "的日子分轻重；有动静我先放明天页，没说的也留痕。"; }
      else if (identity) { profileAck = "按你" + identity + "的日子分轻重，我记下了；有动静我先放明天页，没说的也留痕。"; }
      else { profileAck = "称呼记下了。有动静我先放明天页，没说的也留痕。"; }
      messages.push({ role: "bot", part: "profile-ack", text: profileAck });
    } else {
      branch = "name-ask";
      asksName = true;
      messages.push({ role: "bot", part: "name-ask", text: NAME_ASK });
    }

    var botBubbleCount = 0;
    for (var i = 0; i < messages.length; i++) { if (messages[i].role === "bot") { botBubbleCount++; } }

    return {
      messages: messages,
      meta: {
        period: parts.period, periodKey: parts.periodKey, greeting: parts.greeting, timeLead: parts.timeLead,
        hour: parts.hour, minute: parts.minute, dateKey: parts.dateKey,
        weekday: parts.weekday, weekdayLabel: parts.weekdayLabel, isWeekend: parts.isWeekend,
        branch: branch,
        hasName: !!name, hasIdentity: !!identity, hasFocus: !!focus, hasTryText: !!tryText,
        hasLocation: hasLocation,
        weatherUsed: !!weather,
    cityUsed: weather && weather.city ? weather.city : '',
        weatherTempC: weather ? weather.temp : null,
        weatherText: weather ? weather.text : "",
        weatherCategory: weather ? weather.category : "",
        weatherAt: weather ? weather.at : null,
        tip: tip,
        asksName: asksName,
        botBubbleCount: botBubbleCount
      }
    };
  }

  return {
    LOCAL_WEATHER_MAX_AGE_MS: WEATHER_MAX_AGE_MS,
    buildOpeningHook: buildOpeningHook,
    freshLocalWeather: freshLocalWeather,
    classifyWeatherText: classifyWeatherText,
    shanghaiParts: shanghaiParts,
    buildTip: buildTip
  };
});
