
/* ============ 实时组件（Live Widget）：现在/接下来 + 今日进展 ============
   数据只读真实接口：任务/记忆优先读 B1 只读视图（GET /api/tomorrow/views/tasks、/views/memory，旧列表接口保留兜底），
   日历走 /api/tomorrow/calendar（task-125 起该读口已统一为 SQLite 正式日程 + 旧 calendar.json 兼容条目）；不发写请求。
   - 「现在/接下来」每 30 秒原地更新（时钟 + 下一个日程/任务 + 距现在多久）
   - 「今日进展」随同一次拉取（约每 60 秒）更新轻量计数：今天完成 / 今天新增记忆 / 待处置
   - 不重建 DOM，只改 textContent，避免闪屏
   - document.visibilityState === "hidden" 时暂停全部计时器和请求，回到前台立刻补一次
   - 失败如实说：读不到就写读不到，有旧数据就标「数据停在 HH:MM:SS」；本地模式标「本机数据」 */
(function(){
  "use strict";
  if (window.__tomorrowLiveInstalled) { return; }
  window.__tomorrowLiveInstalled = true;
  var TICK_MS = 30000, FETCH_MS = 55000;
  var now = function(){ return Date.now(); };
  var ROOT = null, NOWCARD = null, PROGCARD = null;
  var M = { tick:0, tasks:null, calendar:null, memory:null, fetchedAt:0, source:"loading",
            busy:false, timer:null, retryTimer:null, started:false };
  var OWNER = "";
  try { OWNER = localStorage.getItem("tm-owner") || ""; } catch(e){}
  function $id(id){ return document.getElementById(id); }
  function setText(el, text){ if(el && el.textContent !== text){ el.textContent = text; } }
  function pad(n){ return (n < 10 ? "0" : "") + n; }
  function connected(){
    try { return !!(window.TomorrowAPI && typeof TomorrowAPI.base === "function" && TomorrowAPI.base() !== null && typeof fetch === "function"); }
    catch(e){ return false; }
  }
  function apiGet(path){
    try { return window.TomorrowAPI && TomorrowAPI.get ? TomorrowAPI.get(path) : Promise.resolve(null); }
    catch(e){ return Promise.resolve(null); }
  }
  function todayActive(){
    return document.documentElement.getAttribute("data-tab") === "today";
  }
  function localStore(){
    var key = OWNER ? ("tomorrow.v1." + OWNER) : "tomorrow.v1";
    var raw = null;
    try { raw = localStorage.getItem(key); } catch(e){}
    if(!raw){ return null; }
    try { var s = JSON.parse(raw); return s && typeof s === "object" ? s : null; } catch(e){ return null; }
  }
  function tsOf(v){
    if(Number.isFinite(v)){ return v; }
    if(typeof v === "string"){ var p = Date.parse(v); return Number.isFinite(p) ? p : NaN; }
    return NaN;
  }
  function sameDay(ts){
    if(!Number.isFinite(ts)){ return false; }
    var a = new Date(ts), b = new Date();
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }
  /* 时间统一按北京时间（cc 2026-12-10 P1）：「接下来」此前用设备本地时区，同一任务在北京手机显示
     今天 14:00、在洛杉矶手机显示今天 22:00（差 8 小时）。与任务卡 4daab62 同口径：时间戳 +8h 后
     用 UTC getter 读北京时间，不依赖设备时区。 */
  var BJ_TZ_OFFSET = 28800000;
  function bjDayNo(ts){ return Math.floor((Number(ts) + BJ_TZ_OFFSET) / 86400000); }
  function dayLabel(ts){
    var d = new Date(Number(ts) + BJ_TZ_OFFSET);
    var diff = bjDayNo(ts) - bjDayNo(now());
    if(diff === 0){ return "今天"; }
    if(diff === 1){ return "明天"; }
    if(diff === 2){ return "后天"; }
    if(diff === -1){ return "昨天"; }
    return (d.getUTCMonth() + 1) + "月" + d.getUTCDate() + "日";
  }
  function hm(ts){ var d = new Date(Number(ts) + BJ_TZ_OFFSET); return pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes()); }
  function hms(ts){ if(!Number.isFinite(ts) || !ts){ return "--:--:--"; } var d = new Date(ts); return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); }
  function absLabel(ts){ return dayLabel(ts) + " " + hm(ts); }
  function spanText(ms){
    var abs = Math.abs(ms), m = Math.round(abs / 60000);
    if(m < 1){ return "不到 1 分钟"; }
    if(m < 60){ return m + " 分钟"; }
    var h = Math.floor(m / 60), mm = m % 60;
    if(h < 24){ return h + " 小时" + (mm ? " " + mm + " 分" : ""); }
    var d = Math.floor(h / 24), hh = h % 24;
    return d + " 天" + (hh ? " " + hh + " 小时" : "");
  }
  /* 下一个日程/任务：日历未来条目 + 未完成且有到期时间的任务，取最近的；
     已经过去超过 30 分钟的不再算「接下来」。 */
  function pickNext(){
    var t = now(), out = [];
    if(M.calendar && Array.isArray(M.calendar.items)){
      M.calendar.items.forEach(function(it){
        if(!it || typeof it !== "object"){ return; }
        var ms = Date.parse(it.startAt || it.when || "");
        if(!Number.isFinite(ms) || it.expired === true || ms < t - 1800000){ return; }
        out.push({ kind: "日程", at: ms, title: it.title || "日程",
                   note: it.inferred ? "推断，待你确认" : "" });
      });
    }
    if(Array.isArray(M.tasks)){
      M.tasks.forEach(function(x){
        if(!x || x.disposition === "done"){ return; }
        var ms = Number(x.dueAt);
        if(!Number.isFinite(ms) || !ms || ms < t - 1800000){ return; }
        out.push({ kind: "任务", at: ms, title: x.title || x.name || "任务", note: "" });
      });
    }
    out.sort(function(a, b){ return a.at - b.at; });
    return out[0] || null;
  }
  function renderClock(){
    var d = new Date();
    setText($id("lwClock"), pad(d.getHours()) + ":" + pad(d.getMinutes()));
    var wk = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][d.getDay()];
    setText($id("lwDay"), (d.getMonth() + 1) + "月" + d.getDate() + "日 · " + wk);
    if(ROOT){ ROOT.setAttribute("data-clock", pad(d.getHours()) + ":" + pad(d.getMinutes())); }
  }
  function renderNext(){
    var labEl = $id("lwNextLab"), titleEl = $id("lwNextTitle"), metaEl = $id("lwNextMeta");
    if(!connected()){
      setText(labEl, "接下来");
      setText(titleEl, "本机模式：读不到日程和任务");
      setText(metaEl, "连上服务后，这里会自动显示下一个日程或任务，还有距现在多久");
      if(ROOT){ ROOT.setAttribute("data-next-kind", "none"); ROOT.removeAttribute("data-next-at"); }
      return;
    }
    if(M.source === "loading" && !M.fetchedAt){
      setText(labEl, "接下来");
      setText(titleEl, "正在读取接下来的安排…");
      setText(metaEl, "");
      if(ROOT){ ROOT.setAttribute("data-next-kind", "loading"); }
      return;
    }
    var next = pickNext();
    if(!next){
      var failed = M.source === "error";
      setText(labEl, "接下来");
      /* 读失败时不能断言「没有」：改成「暂时没取到」，与任务/记忆页的失败态同一口径。 */
      setText(titleEl, failed ? "接下来暂时没取到" : "接下来没有日程或到期的任务");
      setText(metaEl, failed ? "实时数据暂时读不到，正在自动重试" : "新建日程或任务后，这里会自动出现");
      if(ROOT){ ROOT.setAttribute("data-next-kind", failed ? "error" : "none"); ROOT.removeAttribute("data-next-at"); }
      return;
    }
    var diff = next.at - now();
    var when = diff >= 0 ? ("还有 " + spanText(diff)) : ("已开始 " + spanText(diff));
    setText(labEl, "接下来 · " + next.kind);
    setText(titleEl, next.title);
    setText(metaEl, absLabel(next.at) + " · " + when + (next.note ? " · " + next.note : ""));
    if(ROOT){
      ROOT.setAttribute("data-next-kind", next.kind);
      ROOT.setAttribute("data-next-at", new Date(next.at).toISOString());
      ROOT.setAttribute("data-countdown", String(Math.round(diff / 60000)));
    }
  }
  function countsFromRemote(){
    var out = { done: null, memNew: null, pending: null };
    if(Array.isArray(M.tasks)){
      var done = 0, pend = 0;
      M.tasks.forEach(function(x){
        if(!x){ return; }
        var cms = tsOf(x.completedAt);
        if(x.disposition === "done" && Number.isFinite(cms) && sameDay(cms)){ done++; }
        if((x.disposition || "pending") === "pending"){ pend++; }
      });
      out.done = done; out.pending = pend;
    }
    if(Array.isArray(M.memory)){
      var n = 0;
      M.memory.forEach(function(f){
        if(!f){ return; }
        var ms = Date.parse(f.createdAt || f.updatedAt || "");
        if(Number.isFinite(ms) && sameDay(ms)){ n++; }
      });
      out.memNew = n;
    }
    return out;
  }
  function countsFromLocal(){
    var s = localStore();
    if(!s || !Array.isArray(s.tasks)){ return { done: null, pending: null, memNew: null }; }
    var done = 0, pend = 0;
    s.tasks.forEach(function(t){
      if(!t){ return; }
      var k = t.disp && t.disp.key;
      if(k === "done"){ done++; }
      if(k === "pending"){ pend++; }
    });
    return { done: done, pending: pend, memNew: null };
  }
  function renderProgress(){
    var doneEl = $id("lwDone"), memEl = $id("lwMemNew"), pendEl = $id("lwPending");
    var c;
    if(!connected()){
      c = countsFromLocal();
    } else if((M.source === "remote" || M.source === "partial" || M.source === "stale") && (M.tasks || M.memory)){
      c = countsFromRemote();
    } else {
      c = { done: null, pending: null, memNew: null };
    }
    setText(doneEl, c.done === null ? "—" : String(c.done));
    setText(memEl, c.memNew === null ? "—" : String(c.memNew));
    setText(pendEl, c.pending === null ? "—" : String(c.pending));
  }
  function renderStatus(){
    var state = M.source;
    if(!connected()){ state = "local"; }
    var nowText, progText;
    if(state === "local"){
      nowText = "本机数据 · 没连服务，读不到日程和任务";
      progText = "本机数据 · 完成/待处置按本机任务算；新增记忆要连服务才能算";
    } else if(state === "remote"){
      nowText = "30 秒自动刷新 · 最近刷新 " + hms(M.fetchedAt);
      progText = "60 秒拉一次计数 · 最近刷新 " + hms(M.fetchedAt);
    } else if(state === "partial"){
      nowText = "部分数据没读到 · 上次有数据 " + hms(M.fetchedAt) + "，正在自动重试";
      progText = "部分计数没读到 · 上次有数据 " + hms(M.fetchedAt) + "，正在自动重试";
    } else if(state === "stale"){
      nowText = "网络不稳 · 显示上次数据（" + hms(M.fetchedAt) + "），正在自动重试";
      progText = "网络不稳 · 计数停在 " + hms(M.fetchedAt) + "，正在自动重试";
    } else if(state === "error"){
      nowText = "实时数据暂时读不到，正在自动重试；不影响页面其他功能";
      progText = "实时计数暂时读不到，正在自动重试";
    } else {
      nowText = "正在读取实时数据…";
      progText = "正在读取今日计数…";
    }
    setText($id("lwNowUpdated"), nowText);
    setText($id("lwProgressUpdated"), progText);
    if(ROOT){
      ROOT.setAttribute("data-source", state);
      ROOT.setAttribute("data-paused", document.visibilityState === "hidden" ? "1" : "0");
      ROOT.setAttribute("data-fetched-at", M.fetchedAt ? new Date(M.fetchedAt).toISOString() : "");
    }
    var visual = state === "remote" ? "ok" : (state === "partial" ? "stale" : state);
    if(NOWCARD){ NOWCARD.setAttribute("data-state", visual); }
    if(PROGCARD){ PROGCARD.setAttribute("data-state", visual); }
  }
  function renderAll(){
    if(!ROOT){ return; }
    renderClock();
    renderNext();
    renderProgress();
    renderStatus();
  }
  /* B1 读口对齐（只读侧边组件）：优先新视图；映射失败/旧后端时回退原列表接口，保证展示不中断。 */
  function fetchTasksView(){
    return apiGet("/api/tomorrow/views/tasks").then(function(v){
      if (v && Array.isArray(v.sections)) {
        var items = [];
        v.sections.forEach(function(sec){ if (sec && Array.isArray(sec.items)) sec.items.forEach(function(t){ items.push(t); }); });
        return { items: items };
      }
      return apiGet("/api/tomorrow/tasks?limit=50");
    });
  }
  function fetchMemoryView(){
    return apiGet("/api/tomorrow/views/memory").then(function(v){
      if (v && Array.isArray(v.facts)) { return { items: v.facts }; }
      return apiGet("/api/tomorrow/memory?scope=global");
    });
  }
  function fetchData(){
    if(!ROOT || !connected() || M.busy){ return; }
    if(document.visibilityState === "hidden"){ return; }
    M.busy = true;
    var t0 = now();
    Promise.all([
      fetchTasksView(),
      apiGet("/api/tomorrow/calendar"),
      fetchMemoryView()
    ]).then(function(res){
      M.busy = false;
      var tasksOk = !!(res[0] && Array.isArray(res[0].items));
      var calOk = !!(res[1] && Array.isArray(res[1].items));
      var memOk = !!(res[2] && Array.isArray(res[2].items));
      if(tasksOk){ M.tasks = res[0].items; }
      if(calOk){ M.calendar = res[1]; }
      if(memOk){ M.memory = res[2].items; }
      var any = tasksOk || calOk || memOk;
      var all = tasksOk && calOk && memOk;
      if(any){ M.fetchedAt = t0; }
      M.source = all ? "remote" : (any ? "partial" : (M.fetchedAt ? "stale" : "error"));
      renderAll();
      /* 部分/全没读到 → 8 秒后自动重试一次（网络抖一下就恢复，不用等下一轮 60 秒） */
      if(!all){ scheduleRetry(); }
    }).then(null, function(){
      M.busy = false;
      M.source = M.fetchedAt ? "stale" : "error";
      renderAll();
      scheduleRetry();
    });
  }
  function scheduleRetry(){
    if(M.retryTimer || document.visibilityState === "hidden"){ return; }
    M.retryTimer = setTimeout(function(){
      M.retryTimer = null;
      if(document.visibilityState === "hidden"){ return; }
      if(todayActive() || !M.fetchedAt){ fetchData(); }
    }, 8000);
  }
  function tick(){
    if(!ROOT){ return; }
    M.tick++;
    ROOT.setAttribute("data-tick", String(M.tick));
    var shaky = M.source === "partial" || M.source === "stale" || M.source === "error";
    var interval = shaky ? 15000 : FETCH_MS;
    if(todayActive() && connected() && (!M.fetchedAt || now() - M.fetchedAt >= interval)){
      fetchData();
    }
    renderClock();
    renderNext();
    renderStatus();
  }
  function stopTimers(){
    if(M.timer){ clearInterval(M.timer); M.timer = null; }
    if(M.retryTimer){ clearTimeout(M.retryTimer); M.retryTimer = null; }
    M.started = false;
  }
  function startTimers(){
    if(M.timer){ return; }
    M.started = true;
    M.timer = setInterval(function(){
      if(document.visibilityState === "hidden"){ return; } /* 双保险：隐藏态一律不动 */
      tick();
    }, TICK_MS);
  }
  function onVisibility(){
    if(document.visibilityState === "hidden"){
      stopTimers();
      if(ROOT){ ROOT.setAttribute("data-paused", "1"); }
      return;
    }
    if(ROOT){ ROOT.setAttribute("data-paused", "0"); }
    startTimers();
    tick();
    if(document.visibilityState !== "hidden" && connected()){
      if(M.retryTimer){ clearTimeout(M.retryTimer); M.retryTimer = null; }
      fetchData();
    }
  }
  function refreshIfStale(){
    if(document.visibilityState === "hidden"){ return; }
    renderAll();
    if(connected() && (!M.fetchedAt || now() - M.fetchedAt > 20000)){ fetchData(); }
  }
  function init(){
    ROOT = $id("liveWidgets");
    NOWCARD = $id("liveNow");
    PROGCARD = $id("liveProgress");
    if(!ROOT || !NOWCARD || !PROGCARD){ return; }
    if(!connected()){ M.source = "local"; }
    ROOT.setAttribute("data-tick", "0");
    renderAll();
    if(document.visibilityState !== "hidden"){
      startTimers();
      if(connected()){ fetchData(); }
    }
    document.addEventListener("visibilitychange", onVisibility);
    /* 写成功后（完成/延后/恢复/记忆变更）立刻重拉计数，不必等下一次轮询；
       晚 600ms 再拉，避开写请求刚结束时的读写竞态 */
    document.addEventListener("tomorrow:data-changed", function(){
      if(document.visibilityState === "hidden"){ return; }
      renderAll();
      if(connected()){ setTimeout(function(){ fetchData(); }, 600); }
    });
    /* 切回「明天」页：补渲染 + 数据旧了就拉一次 */
    document.addEventListener("click", function(e){
      var tab = e.target && e.target.closest ? e.target.closest('[data-tab="today"],[data-nav="today"]') : null;
      if(tab){ setTimeout(refreshIfStale, 450); }
    }, true);
    /* 给验收/排查用的只读状态（不含任何隐私内容，只有时间戳和来源） */
    window.__tomorrowLive = {
      tick: tick,
      fetch: fetchData,
      read: function(){
        var next = null;
        try { next = pickNext(); } catch(e){}
        return { tick: M.tick, source: M.source, fetchedAt: M.fetchedAt, paused: document.visibilityState === "hidden",
                 tickMs: TICK_MS, fetchMs: FETCH_MS,
                 next: next ? { kind: next.kind, at: new Date(next.at).toISOString(), title: next.title } : null };
      }
    };
  }
  if(document.readyState === "loading"){ document.addEventListener("DOMContentLoaded", init); }
  else { init(); }
})();
