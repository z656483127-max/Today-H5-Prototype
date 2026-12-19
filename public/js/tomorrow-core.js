/* ============================================================================
   Tomorrow H5 · tomorrow-core —— 运行时基础：选择器/虚拟形象/Toast、数据层 S 与 localStorage、后端接入层 TomorrowAPI、消息反馈、导航与卡片折叠
   由 public/tomorrow.html 的原内联主脚本按顶层语句边界切出（源行 1460-2424，行序与词法保持原样）。
   必须最先加载；tasks/memory/today/misc/chat 共用本文件的 S、save、$、$$、showToast、goTab、TomorrowAPI 等。
   ============================================================================ */
  "use strict";
  var $ = function(s, r){ return (r||document).querySelector(s); };
  var $$ = function(s, r){ return Array.prototype.slice.call((r||document).querySelectorAll(s)); };
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- 虚拟形象 · 柔光球无嘴版（GPT V2 新形象：同一份组件注入全站每个 .tav——球体是柔光贴图
     /assets/ob-2239d67fc50e0d4b.webp 圆裁，脸只有一双棕色渐变眼睛、没有嘴；五态与内容反应全部用眼神 + 光晕
     表现，CSS 驱动，状态全站同步。贴图版不再有 SVG 渐变 id 冲突问题，每份注入内容相同） ---------- */
  var TAV_INNER = '<span class="tav-tilt"><span class="tav-core">' +
    '<span class="tav-glowc" aria-hidden="true"></span>' +
    '<span class="tav-orb"><img class="tav-img" src="/assets/ob-2239d67fc50e0d4b.webp" alt=""></span>' +
    '<span class="tav-warmc" aria-hidden="true"></span>' +
    '<span class="tav-face"><span class="tav-eyes"><i class="tav-eye el"></i><i class="tav-eye er"></i></span></span>' +
    '</span></span><span class="tav-shadow" aria-hidden="true"></span>';
  function tavInner(){
    return TAV_INNER;
  }
  $$(".tav").forEach(function(el){ el.innerHTML = tavInner(); });
  /* 点它有反应：squash-and-stretch 弹一下 */
  document.addEventListener("pointerdown", function(e){
    var t = e.target && e.target.closest ? e.target.closest(".tav") : null;
    if(!t || t.classList.contains("boing")){ return; }
    t.classList.add("boing");
    setTimeout(function(){ t.classList.remove("boing"); }, reduced ? 30 : 580);
  });
  /* 大尺寸形象跟随触点轻微 3D 倾斜（小头像不跟，免得闹） */
  var tiltTav = null;
  document.addEventListener("pointermove", function(e){
    if(reduced){ return; }
    var t = e.target && e.target.closest ? e.target.closest(".tav") : null;
    if(tiltTav && tiltTav !== t){
      var old = tiltTav.querySelector(".tav-tilt");
      if(old){ old.style.transform = ""; }
      tiltTav = null;
    }
    if(!t){ return; }
    var r = t.getBoundingClientRect();
    if(r.width < 52){ return; }
    var tilt = t.querySelector(".tav-tilt");
    if(!tilt){ return; }
    tiltTav = t;
    var x = (e.clientX - r.left) / r.width - .5, y = (e.clientY - r.top) / r.height - .5;
    tilt.style.transform = "rotateY(" + (x * 14).toFixed(1) + "deg) rotateX(" + (-y * 14).toFixed(1) + "deg)";
  });
  /* ---------- 头像反应控制器（RealBrain 返回 avatar.reaction 标签 → 播一次性动作，全站形象同步） ----------
     greet 打招呼：友好弹一下 + 笑眼弧 / thanks 谢谢：点头 + 笑眼弧 / question 提问：歪头 + 眼睛看上面 /
     happy 被夸/开心：开心弹一下 + 笑眼弧 / soft 累了/烦：眼睛变柔和 + 球面变暖 / do 帮忙做事：走执行态（在 brainRespond 里） */
  var rxTimers = {};
  function tavReact(kind){
    if(!kind){ return; }
    var cls = "rx-" + kind;
    $$(".tav").forEach(function(el){
      el.classList.add(cls);
      if(kind === "greet" || kind === "happy"){ el.classList.add("boing"); }
    });
    clearTimeout(rxTimers[kind]);
    var dur = kind === "soft" ? 2600 : (kind === "question" ? 1300 : 1200);
    rxTimers[kind] = setTimeout(function(){
      $$(".tav").forEach(function(el){
        el.classList.remove(cls);
        if(kind === "greet" || kind === "happy"){ el.classList.remove("boing"); }
      });
    }, reduced ? 60 : dur);
  }
  /* 【兜底·真实回退】先按用户原话即时识别（不等脑返回，反应要跟手）；脑的 plan.intent 回来后再补播一次 */
  function detectReaction(text){
    var t = (text || "").trim();
    if(/谢谢|感谢|辛苦了/.test(t)){ return "thanks"; }
    if(/太好了|真棒|太棒了|喜欢|开心|做得好/.test(t)){ return "happy"; }
    if(/累了|好累|心烦|烦死|烦了|困了|没精神|难受/.test(t)){ return "soft"; }
    if(/^(你好|您好|hi|hello|早上好|晚上好|在吗|在不在)/i.test(t)){ return "greet"; }
    if(/帮我/.test(t)){ return "do"; }
    if(/[？?]/.test(t) || /怎么|为什么|什么/.test(t)){ return "question"; }
    return null;
  }

  /* ---------- Toast（可带撤回：卡片收缩淡出后可恢复，00-tokens 动效） ---------- */
  var toast = $("#toast"), toastText = $("#toastText"), toastUndo = $("#toastUndo"), toastTimer = null, undoFn = null;
  function showToast(msg, fn){
    toastText.textContent = msg;
    undoFn = fn || null;
    toastUndo.hidden = !fn;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function(){ toast.classList.remove("show"); }, 2500);
  }
  toastUndo.addEventListener("click", function(){
    if(undoFn){ var f = undoFn; undoFn = null; f(); }
    toast.classList.remove("show");
  });

  /* ================= 数据层（本地存储 · 刷新不丢） =================
     全部业务数据（任务 / 卡片 / 记忆 / 禁忌 / 偏好 / 维度 / 关系 / 照见）只存这一份 S，
     所有页面都从 S 渲染、改完即 save()，所以列表与详情、今天页与任务页永远一致。
     纯净版：初始全空、没有任何种子或演示数据；只有用户在对话 / 引导 / 表单里产生的数据才写进来，
     接后端时由接口按同一结构填充（端点见 TomorrowAPI 与各组件的 data-endpoint 标记）。 */
  // 账号隔离（user-login 规范）：本机缓存 key 带 ownerId 前缀——
  // 一个账号一个数据域，新账号登录天然是空的（不再串上一个账号的对话/记忆）。
  var __owner = "";
  try { __owner = localStorage.getItem("tm-owner") || ""; } catch(e){}
  var LS_KEY = __owner ? ("tomorrow.v1." + __owner) : "tomorrow.v1";
  var TM_OWNER = __owner;
  var PREF_DEFS = [
    { key:"quietNight", label:"晚上 10 点后不推新卡", desc:"急事除外。打开后，夜间新卡一律延后到你定的时间再给。" },
    { key:"defer9", label:"明天的事，明天 9 点再推", desc:"延后类卡片与任务的默认再给时间；关掉则延后 1 小时。" },
    { key:"brief3", label:"简报不超过 3 句", desc:"简报与回复的篇幅上限；关掉后可展开更多依据。" },
    { key:"askFirst", label:"没把握的事先问我再发", desc:"代拟消息会先弹确认卡，你点了才发。" }
  ];
  var DIM_DEFS = [
    { key:"rhythm", label:"作息节律", options:["早起型 · 9:00 开始处理卡片","夜猫型 · 晚间才进入状态","不规律 · 看当天安排"] },
    { key:"energy", label:"精力", options:["上午高、傍晚低","全天平稳","下午才起量"] },
    { key:"focus", label:"专注力", options:["上午 9–11 点最完整","碎片时间也能处理","需要整块时间才行"] },
    { key:"scene", label:"场合", options:["工作日以工作为主","工作生活混在一起","最近以生活为主"] },
    { key:"stage", label:"生命阶段", options:["项目交付期","平稳运营期","筹备新事情"] },
    { key:"cogneed", label:"认知需求", options:["先给结论，全文点开再看","结论加依据一起给","喜欢看全文再判断"] }
  ];
  function defaultStore(){
    return {
      v:4, onboarded:false, name:"", identity:"", focus:"",
      /* 纯净版：四条判断偏好默认未设置（关），用户自己打开才算数、才计数；
         语音朗读 / 字幕是功能开关不是记忆内容，保持原默认。 */
      prefs:{ quietNight:false, defer9:false, brief3:false, askFirst:false, voiceRead:true, voiceCaps:true, typeRead:false },
      /* N5：通知四开关（本地意图，不做迁移；老存档懒初始化补默认全关） */
      notify:{ enabled:false, pushNow:false, pushBrief:false, pushRemind:false },
      dims: DIM_DEFS.map(function(d){ return { key:d.key, value:"", source:"" }; }),
      facts:[],
      conflicts:[],
      taboos:[],
      tasks:[],
      cards:[],
      feedback:{}, shadow:{},
      msgFeedback:[],
      mode34:"tm",
      appearanceMode:"system",
      convs:[{ id:"main", kind:"main", title:"主对话", html:"", updated:0 }],
      activeConv:"main",
      library:[],
      activity:null,
      ref:{
        weather:{ text:"", note:"" },
        schedule:[],
        sleep:{ text:"", note:"" }
      },
      silence:[],
      people:[],
      insights:[],
      layout:{ form:"card", len:"m" }, layoutChosen:false,
      apiBase:"",
      atlas:{ updated:"", layers:[] },
      patterns:[],
      risks:[],
      draftSeq:0, brief:""
    };
  }
  var S;
  try {
    var raw = localStorage.getItem(LS_KEY);
    S = raw ? JSON.parse(raw) : null;
    if(!S || !S.tasks || !S.cards){ S = defaultStore(); }
  } catch(e){ S = defaultStore(); }
  /* 纯净版迁移（v3）：旧版存档里的种子 / 演示内容（任务、卡片、事实、冲突、禁忌、关系、照见、
     沉默记录、参考数据、全景、维度推断值、简报）全部清掉，只保留用户自己填过的字段：
     是否已引导、称呼、身份、先盯什么、偏好、布局、接口地址、双模式选择。 */
  if(S.v !== 3 && S.v !== 4){
    var cleanStore = defaultStore();
    cleanStore.onboarded = !!S.onboarded;
    cleanStore.name = S.name || "";
    cleanStore.identity = S.identity || "";
    cleanStore.focus = S.focus || "";
    if(S.prefs){ for(var pk in cleanStore.prefs){ if(typeof S.prefs[pk] === "boolean"){ cleanStore.prefs[pk] = S.prefs[pk]; } } }
    /* 旧版出厂预置的四条偏好是全开的，那不是用户记下的：与预置值一模一样时按未设置处理 */
    if(cleanStore.prefs.quietNight && cleanStore.prefs.defer9 && cleanStore.prefs.brief3 && cleanStore.prefs.askFirst){
      cleanStore.prefs.quietNight = false; cleanStore.prefs.defer9 = false; cleanStore.prefs.brief3 = false; cleanStore.prefs.askFirst = false;
    }
    if(S.layout && S.layout.form && S.layout.len){ cleanStore.layout = S.layout; cleanStore.layoutChosen = !!S.layoutChosen || S.layout.form !== "card" || S.layout.len !== "m"; }
    cleanStore.apiBase = typeof S.apiBase === "string" ? S.apiBase : "";
    cleanStore.mode34 = S.mode34 === "td" ? "td" : "tm";
    cleanStore.appearanceMode = (S.appearanceMode === "light" || S.appearanceMode === "dark") ? S.appearanceMode : "system";
    if(Array.isArray(S.convs) && S.convs.length){ cleanStore.convs = S.convs; }
    if(typeof S.activeConv === "string" && S.activeConv){ cleanStore.activeConv = S.activeConv; }
    if(Array.isArray(S.library)){ cleanStore.library = S.library; }
    if(Array.isArray(S.activity)){ cleanStore.activity = S.activity; }
    S = cleanStore;
    save();
  }
  /* 纯净版小迁移（v4）：v3 时四条判断偏好是出厂全开的，会被摘要条数成「偏好 4 条」，
     看着像没清干净的种子。只处理这一种情况：偏好与出厂预置完全一致（从没改过）→ 重置为未设置；
     只要有一条和预置不同，说明用户自己动过，全部原样保留。其余数据（任务 / 事实 / 对话等）一概不动。 */
  if(S.v === 3){
    if(S.prefs && S.prefs.quietNight === true && S.prefs.defer9 === true && S.prefs.brief3 === true && S.prefs.askFirst === true){
      S.prefs.quietNight = false; S.prefs.defer9 = false; S.prefs.brief3 = false; S.prefs.askFirst = false;
    }
    S.v = 4;
    save();
  }
  function save(){ try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch(e){ try { console.warn("[tomorrow] localStorage 保存失败（可能超限）:", e && e.message); } catch(_){} } }

  /* ================= 后端接入层（接后端时只改这里）=================
     用法：部署时设 window.TOMORROW_API_BASE 即可接后端。
     未设地址 → 全部读本地数据，页面独立可运行；设了地址 → 全景四块（atlas/patterns/risk-watch/layout 对应端点）
     先读接口，读不到或形状不对就自动回落本地，不报错、不假装连上。
     其余端点（chat/cards/tasks/facts/people/insights）对应的 UI 组件都带 data-endpoint 标记，
     接后端时按路径替换数据源即可。
     反馈是唯一的写路径：TomorrowAPI.post 把 S.msgFeedback 里 synced=false 的记录逐条 POST 到
     endpoints.feedback（流程见下方「消息反馈」段与全景页反馈卡），成功才标 synced，失败留队列。
     撤回走 TomorrowAPI.del 打同一个 feedback 路径 + /{id}（DELETE 端点后端已有）：
     已同步的记录撤回时先标 pendingDelete，DELETE 成功才本地真删，失败留队列重试。 */
  /* N1 apiBase 缺省注入：未配置（S.apiBase 空且 window.TOMORROW_API_BASE 未设）→ 同源 ''（fetch 相对路径 = 当前部署，
     开箱即连）；window.TOMORROW_API_BASE === null 为显式本地模式（零请求，本地数据）。
     N1 鉴权：apiSessionToken()——POST /api/tomorrow/session 拿 token 缓存；失败返回 null 不阻塞（调用方回落本地）。 */
  if (typeof window !== "undefined" && window.TOMORROW_API_BASE === undefined && !S.apiBase) { S.apiBase = ""; }
  var __apiSessionToken = null, __apiSessionPromise = null, __apiSessionDisabled = false;
  var __apiDisabledPaths = {}; /* 本会话已确认未启用的 GET 路径（见 TomorrowAPI.get） */
  window.__tmSessionToken = function(){ return apiSessionToken(); }; /* 12-10：各外置脚本共用这一份会话令牌，不再各自请求 */
  function apiSessionToken(){
    if(__apiSessionToken){ return Promise.resolve(__apiSessionToken); }
    if(__apiSessionPromise){ return __apiSessionPromise; }
    if(__apiSessionDisabled) return Promise.resolve(null);
    var b = (S.apiBase || (typeof window !== "undefined" ? window.TOMORROW_API_BASE : "") || "");
    b = String(b).replace(/\/+$/, "");
    if(typeof window !== "undefined" && window.TOMORROW_API_BASE === null){ return Promise.resolve(null); }
    if(typeof fetch !== "function"){ return Promise.resolve(null); }
    var ctrl = typeof AbortController==="function"?new AbortController():null;
    var timeout = ctrl && setTimeout(function(){ctrl.abort();}, 6000);
    __apiSessionPromise = fetch(b + "/api/tomorrow/session", { method:"POST", cache:"no-store", signal:ctrl?ctrl.signal:undefined })
      .then(async function(r){
        if(!r || (!r.ok && r.status!==403)) return null;
        var j=await r.json();
        if(r.status===403 && j.code==="demo.session_disabled") __apiSessionDisabled=true;
        __apiSessionToken=r.ok && j.token || null;
        return __apiSessionToken;
      })
      .finally(function(){ if(timeout)clearTimeout(timeout); })
      .catch(function(){ return null; })
      .then(function(t){ __apiSessionPromise = null; return t; });
    return __apiSessionPromise;
  }
  function apiSessionHeader(token, method, path){
    var h = {};
    // 同源写校验要求（authn isSameOriginMutation）：缺 x-requested-with 会被 403「请求来源不受信任」
    h["X-Requested-With"] = "fetch";
    if(token){ h["x-p5-session"] = token; }
    if(method === "DELETE" && (path === "/api/tomorrow/feedback" || path.indexOf("/api/tomorrow/feedback/") === 0)){ h["x-tomorrow-withdrawal-receipt"] = "1"; }
    return h;
  }
  var TomorrowAPI = {
    endpoints: {
      chat: "/api/chat", cards: "/api/tomorrow/feed", tasks: "/api/tomorrow/tasks",
      facts: "/api/tomorrow/memory", taboos: "/api/tomorrow/taboos", people: "/api/tomorrow/relations",
      insights: "/api/tomorrow/insight-board", atlas: "/api/tomorrow/atlas", patterns: "/api/tomorrow/patterns",
      risks: "/api/tomorrow/risk-watch", layout: "/api/tomorrow/layout", feedback: "/api/tomorrow/feedback",
      feedbackSummary: "/api/tomorrow/feedback" /* 前端汇总用：summary 形状目前沿用 feedback 列表 */,
      calendar: "/api/tomorrow/calendar",
      conversations: "/api/tomorrow/conversations" /* X11：旁聊改名/删除后端同步（本机 S.convs 仍是权威，后端是增强） */,
      pushVapid: "/api/tomorrow/push/vapid", pushSubscribe: "/api/tomorrow/push", pushUnsubscribe: "/api/tomorrow/push"
    },
    base: function(){
      if (typeof window !== "undefined" && window.TOMORROW_API_BASE === null) return null; /* 显式本地模式：零请求 */
      var b = S.apiBase || (typeof window !== "undefined" ? window.TOMORROW_API_BASE : "") || "";
      return String(b).replace(/\/+$/, "");
    },
    invalidate: function(){ __apiGetClear(); },
    get: function(path){
      return this.getResult(path).then(function(r){ return r.ok ? r.data : null; });
    },
    getResult: function(path){
      var b=this.base(), disabledKey=String(path).split("?")[0];
      function failure(code){ return {ok:false,status:0,data:{code:code}}; }
      if(b===null || typeof fetch!=="function"){ return Promise.resolve(failure("offline")); }
      if(__apiDisabledPaths[disabledKey]) return Promise.resolve(__apiGetClone(__apiDisabledPaths[disabledKey]));
      var epoch=__apiGetEpoch, key=b+"|"+path+"|"+epoch, hit=__apiGetCache[key];
      if(hit && Date.now()-hit.at<__apiGetTtlMs) return Promise.resolve(__apiGetClone(hit.value));
      if(__apiGetInflight[key]) return __apiGetInflight[key].then(__apiGetClone);
      var req=apiSessionToken().then(async function(token){
        var ctl=typeof AbortController==="function"?new AbortController():null;
        var timer=ctl && setTimeout(function(){ctl.abort();},10000);
        try {
          var r=await fetch(b+path,{headers:apiSessionHeader(token),signal:ctl?ctl.signal:undefined,cache:"no-store"});
          if(r.status===401 && token===__apiSessionToken){ __apiSessionToken=null; __apiGetClear(); }
          if(r.status>=500) __tmNetIssue(path,r.status);
          var data;
          try { data=await r.json(); }
          catch(err){
            if(ctl && ctl.signal.aborted) throw err;
            return {ok:false,status:r.status,data:{code:"invalid_json"}};
          }
          var result={ok:r.ok,status:r.status,data:data,headers:{}};
          ["retry-after","etag","x-request-id","content-type","last-modified"].forEach(function(k){
            var v=r.headers && r.headers.get && r.headers.get(k);
            if(v) result.headers[k]=v;
          });
          if(r.ok) __tmNetOk();
          if(epoch===__apiGetEpoch && (r.status===404 || r.status===503) &&
             /(^|\.)(feature_disabled|disabled|unconfigured)$/.test(data && data.code)){
            __apiDisabledPaths[disabledKey]=__apiGetClone(result);
          }
          return result;
        } catch(e){
          __tmNetIssue(path,0);
          return failure(ctl && ctl.signal.aborted?"timeout":"network");
        } finally { if(timer) clearTimeout(timer); }
      }).catch(function(){return failure("network");}).then(function(value){
        delete __apiGetInflight[key];
        if(value.ok && epoch===__apiGetEpoch) __apiGetCache[key]={at:Date.now(),value:__apiGetClone(value)};
        return value;
      });
      __apiGetInflight[key]=req;
      return req.then(__apiGetClone);
    },
    /* 写路径（目前只有反馈在用）：POST JSON，4s 超时；2xx 且能解析 JSON 才返回对象，
       其余一律 null——调用方据此决定队列里留还是标已同步，不假装成功。 */
      post: function(path, body, asResult){
      /* loop 心跳不修改任务/记忆/建议数据：不清 GET 缓存，避免刚拉完的建议/列表被心跳触发重复刷新；其它写仍立即失效。 */
      var clearGetOnWrite = String(path).split("?")[0] !== "/api/tomorrow/proactive/tick";
      if (clearGetOnWrite) { __apiGetClear(); }
      var b = this.base();
        if(b === null || typeof fetch !== "function"){ return Promise.resolve(asResult ? { ok:false, status:0, data:{ code:"offline", message:"本地模式，没有连接服务" } } : null); }
      return apiSessionToken().then(function(token){
        var ctl = null, timer = null;
        try {
          if(typeof AbortController !== "undefined"){ ctl = new AbortController(); timer = setTimeout(function(){ ctl.abort(); }, 10000); }
          var opts = { method:"POST", headers: apiSessionHeader(token, "POST", path), body: JSON.stringify(body || {}) };
          opts.headers["Content-Type"] = "application/json";
          if(ctl){ opts.signal = ctl.signal; }
          return fetch(b + path, opts)
            .then(function(r){
              if(timer){ clearTimeout(timer); }
              if(!r || !r.ok){
                if(!r || r.status >= 500){ __tmNetIssue(path, r && r.status); }
                if(!asResult || !r){ return null; }
                return r.json().catch(function(){ return {}; }).then(function(j){ return { ok:false, status:r.status, data:j || {} }; });
              }
              __tmNetOk();
              if(asResult){
                return r.json().catch(function(){ return {}; }).then(function(j){ return { ok:true, status:r.status, data:j || {} }; });
              }
              if(path === TomorrowAPI.endpoints.pushSubscribe && body && body.action === "consent"){
                return r.json().then(function(j){ return j && j.object === "push-consent" && j.ok === true ? j : null; }, function(){ return null; });
              }
              return r.json().then(function(j){ return j || { ok:true }; }, function(){ return { ok:true }; });
            })
            .catch(function(){ if(timer){ clearTimeout(timer); } __tmNetIssue(path, 0); return asResult ? { ok:false, status:0, data:{ code:ctl && ctl.signal.aborted ? "timeout" : "network", message:ctl && ctl.signal.aborted ? "服务超时" : "网络不通" } } : null; });
        } catch(e){ __tmNetIssue(path, 0); return Promise.resolve(asResult ? { ok:false, status:0, data:{ code:"network", message:"网络不通" } } : null); }
      }).then(function(value){
        /* task-120 P2-3：写成功后再次递增 GET epoch 并清缓存。发送前清一次只能挡住写前旧 GET；
           写进行中启动的 GET 可能用发送前的新 epoch 把旧值回填缓存——完成时再清一次，令这些旧 GET 无法入缓存/命中。
           失败也清（超时/断网可能已提交，宁可重读）；proactive/tick 维持不触碰缓存。 */
        if (clearGetOnWrite) { __apiGetClear(); }
        return value;
      });
    },
    /* 撤回路径：DELETE（反馈撤回在用，端点 DELETE /api/feedback/{id} 后端已有）。
       2.5s 超时，与 GET 同档；2xx 才算删成功返回 true，其余一律 false——
       调用方据此决定本地真删还是留在撤回队列里重试，不假装成功。 */
    /* P0 任务系统（2026-12-12）：PATCH JSON（任务组织字段 / 看板拖拽）。
       与 post 同语义：非 2xx 返回 null，调用方不假装成功。 */
    patch: function(path, body){
      __apiGetClear();
      var b = this.base();
      if(b === null || typeof fetch !== "function"){ return Promise.resolve(null); }
      return apiSessionToken().then(function(token){
        var ctl = null, timer = null;
        try {
          if(typeof AbortController !== "undefined"){ ctl = new AbortController(); timer = setTimeout(function(){ ctl.abort(); }, 10000); }
          var opts = { method:"PATCH", headers: apiSessionHeader(token, "PATCH", path), body: JSON.stringify(body || {}) };
          opts.headers["Content-Type"] = "application/json";
          if(ctl){ opts.signal = ctl.signal; }
          return fetch(b + path, opts)
            .then(function(r){
              if(timer){ clearTimeout(timer); }
              if(!r || !r.ok){ if(!r || r.status >= 500){ __tmNetIssue(path, r && r.status); } return null; }
              __tmNetOk();
              return r.json().then(function(j){ return j || { ok:true }; }, function(){ return { ok:true }; });
            })
            .catch(function(){ if(timer){ clearTimeout(timer); } __tmNetIssue(path, 0); return null; });
        } catch(e){ __tmNetIssue(path, 0); return Promise.resolve(null); }
      }).then(function(value){ __apiGetClear(); return value; });
    },
      del: function(path, asResult){
        __apiGetClear();
        var b = this.base();
        if(b === null || typeof fetch !== "function"){ return Promise.resolve(asResult ? { ok:false, status:0, data:{ code:"offline", message:"本地模式，没有连接服务" } } : false); }
        return apiSessionToken().then(function(token){
          var ctl = null, timer = null;
          try {
            if(typeof AbortController !== "undefined"){ ctl = new AbortController(); timer = setTimeout(function(){ ctl.abort(); }, 10000); }
            var opts = { method:"DELETE", headers:apiSessionHeader(token, "DELETE", path) };
            if(ctl){ opts.signal = ctl.signal; }
            return fetch(b + path, opts)
              .then(function(r){
                if(timer){ clearTimeout(timer); }
                if(r && r.ok){
                  __tmNetOk();
                  return asResult ? r.json().catch(function(){ return {}; }).then(function(j){ return { ok:true, status:r.status, data:j || {} }; }) : true;
                }
                if(!r || r.status >= 500){ __tmNetIssue(path, r && r.status); }
                if(!asResult){ return false; }
                if(!r){ return { ok:false, status:0, data:{ code:"network" } }; }
                return r.json().catch(function(){ return {}; }).then(function(j){ return { ok:false, status:r.status, data:j || {} }; });
              })
              .catch(function(){ if(timer){ clearTimeout(timer); } __tmNetIssue(path, 0); return asResult ? { ok:false, status:0, data:{ code:ctl && ctl.signal.aborted ? "timeout" : "network" } } : false; });
          } catch(e){ __tmNetIssue(path, 0); return Promise.resolve(asResult ? { ok:false, status:0, data:{ code:"network" } } : false); }
        }).then(function(value){ __apiGetClear(); return value; });
      },
    /* 带状态码的 DELETE（资源库 x9 等需要区分 2xx 成功 / 404 已不存在 / 其它失败）；
       与 del 同语义：非 2xx 不抛异常、不伪装成功，返回 {ok,status,data} 供调用方决定本地是否保留。 */
      delResult: function(path){
        return this.del(path, true);
      },
    /* 带状态码的写/读结果（task-115）：用于设置同步/偏好开关等需要区分 200/409/403 的场景；非 2xx 不抛异常、不伪装成功。 */
    sendResult: function(method, path, body){
      /* 复用已审的统一请求入口（同一 fetch 调用点），不新增 raw fetch。 */
      if(method === "GET"){ return this.getResult(path); }
      if(method === "POST"){ return this.post(path, body, true); }
      return Promise.resolve({ ok:false, status:405, data:{ code:"unsupported_method", message:"不支持的请求方法" } });
    },
    /* 主题/字号/语音同步（task-115）：先读最新设置快照，带 operationId + expectedVersion/expectedHash 写入。
       CAS 覆盖范围（task-120 澄清）：仅 MANAGE_BYPASS=1 时 POST /settings 走管理偏好 CAS 权威；
       MANAGE_BYPASS=0 时服务端忽略这些快照字段，仍写旧 explicitPrefs 表（非 managed CAS），GET 读回只是合并视图。
       409 只重读重试一次；失败明确返回给调用方提示，不静默。 */
    syncSettings: function(fields){
      var self = this;
      if(self.base() === null){ return Promise.resolve({ ok:true, skipped:true, status:0, data:{ skipped:"local" } }); }
      function post(snapshot){
        var body = {};
        Object.keys(fields || {}).forEach(function(k){ body[k] = fields[k]; });
        if(snapshot && Number.isSafeInteger(snapshot.version) && typeof snapshot.contentHash === "string"){
          body.operationId = "setting-sync-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
          body.expectedVersion = snapshot.version;
          body.expectedHash = snapshot.contentHash;
        }
        return self.sendResult("POST", "/api/tomorrow/settings", body);
      }
      return self.sendResult("GET", "/api/tomorrow/settings").then(function(g){
        if(!g || !g.ok || !g.data){ return g || { ok:false, status:0, data:{ code:"offline", message:"设置状态不可读" } }; }
        return post(g.data).then(function(r){
          if(r && r.ok){ return r; }
          if(r && r.status === 409 && r.data && r.data.code === "version_conflict"){
            return self.sendResult("GET", "/api/tomorrow/settings").then(function(g2){ return g2 && g2.ok && g2.data ? post(g2.data) : r; });
          }
          return r;
        });
      });
    }
  };
  window.TomorrowAPI = TomorrowAPI; /* 记忆删除小文件（tomorrow-memory-delete.js）用的本机钩子：读写本机会话缓存、刷新页面 */ window.TomorrowLocal = { convs: function(){ return S.convs || []; }, active: function(){ return S.activeConv; }, live: function(id){ return id === S.activeConv ? chatBody : (convFrags[id] || null); }, save: function(){ save(); }, refresh: function(pages){ refreshMain(pages); } }; window.__tmRefreshMain = function(pages){ refreshMain(pages); }; /* PF-01：TCK 今天卡写入后同步主链今天页（today-tck.js 调用） */

  var __apiGetCache = {}, __apiGetInflight = {}, __apiGetTtlMs = 1200, __apiGetEpoch = 0;
  function __apiGetClear(){ __apiGetCache = {}; __apiGetEpoch += 1; }
  function __apiGetClone(value){
    if(value === null || value === undefined){ return value; }
    try { if(typeof structuredClone === "function"){ return structuredClone(value); } } catch(e) {}
    try { return JSON.parse(JSON.stringify(value)); } catch(e) { return value; }
  }
  try { document.addEventListener("tomorrow:data-changed", function(){ __apiGetClear(); }); } catch(e) {}

  /* Phase 4：请求失败感知（不打断操作） + 脱敏诊断。连续网络/5xx 失败显示底部提示；任一成功/上线自动恢复。 */
  var __tmNetFailures = 0, __tmNetLastAt = 0, __tmNetLastPath = '', __tmNetLastStatus = 0;
  function __tmNetBanner(show, text){
    try {
      if (typeof document === 'undefined' || !document.body) { return; }
      var el = document.getElementById('tmNetBanner');
      if (!show) { if (el) { el.hidden = true; } return; }
      if (!el) {
        el = document.createElement('div');
        el.id = 'tmNetBanner';
        el.setAttribute('role', 'status');
        el.style.cssText = 'position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:80;max-width:92vw;padding:8px 12px;border-radius:999px;background:rgba(20,20,20,.92);color:#fff;font-size:12px;line-height:1.4;box-shadow:0 2px 10px rgba(0,0,0,.2)';
        document.body.appendChild(el);
      }
      el.textContent = text || '网络不稳，部分内容可能没更新；恢复后会自动刷新。';
      el.hidden = false;
    } catch (e) {}
  }
  function __tmNetOk(){
    __tmNetFailures = 0; __tmNetLastAt = 0; __tmNetLastPath = ''; __tmNetLastStatus = 0;
    try { __tmNetBanner(false); } catch (e) {}
  }
  function __tmNetIssue(path, status){
    var now = Date.now();
    if (now - __tmNetLastAt > 20000) { __tmNetFailures = 1; } else { __tmNetFailures += 1; }
    __tmNetLastAt = now; __tmNetLastPath = String(path || '').split('?')[0].slice(0, 120); __tmNetLastStatus = Number(status) || 0;
    if (__tmNetFailures >= 2) { __tmNetBanner(true); }
  }
  window.__tmDiag = {
    snapshot: function(){ return { object: 'frontend-diag', net: { failures: __tmNetFailures, lastAt: __tmNetLastAt || null, lastPath: __tmNetLastPath || null, lastStatus: __tmNetLastStatus || 0 }, banner: !!(document.getElementById && document.getElementById('tmNetBanner') && !document.getElementById('tmNetBanner').hidden) }; }
  };
  try {
    window.addEventListener('offline', function(){ __tmNetBanner(true, '当前离线：内容可能不是最新的，恢复后会继续。'); });
    window.addEventListener('online', function(){ __tmNetOk(); });
  } catch (e) {}


  /* ================= 消息反馈（按主流反馈模式做全套）=================
     两层信号，都进同一条反馈流 S.msgFeedback（接后端时 POST /api/feedback，全景页「反馈机制」卡有同一份交接说明）：
     ① 表情反应（轻信号 · 双向）：长按 / 右键任意消息 → 菜单（表情行 + 展开更多 + 回复 / 复制 / 共享）；
        用户点给 Tomorrow 的消息；Tomorrow 也会点给用户的消息——由脑 plan.avatar.reaction 映射成表情
        （AI_RX_EMOJI），在 brainRespond 里落到 lastUserWrap 上，角标带迷你形象图区分。
        同一人对同一条只有一个反应：点别的替换、点同一个取消。
     ② 轻重判断（重信号 · 单向）：每条 Tomorrow 回复下方常驻「有帮助 / 不对」；有帮助即时记；
        不对先开原因面板（多选原因 + 可选补充），提交才记、关掉不记；再点已选中的 = 撤回。
     流程：记录先落本地且 synced=false（= outbox 待同步队列，没接后端 / 断网不丢）→ flushFeedback 逐条上报，
     触发点：产生后立即 / 页面打开 / 保存接口地址后 / 全景页「立即同步」；2xx 才标 synced=true，后端按 id 幂等去重。
     撤回：DELETE /api/feedback/{id} 端点已有——已同步的记录撤回时标 pendingDelete（界面立刻按已撤回算），
     flushFeedbackDeletes 随同一批触发点调 DELETE，成功才本地真删，失败留队列重试；
     没填地址或记录还没同步上去（后端还没有它）时直接本地删，与旧行为一致。
     与卡片反馈分开：明天页卡片的「有用 / 不感兴趣 / 忽略」是 S.feedback（卡片级）；这里是 S.msgFeedback（消息级）。 */
  if(!Array.isArray(S.msgFeedback)){ S.msgFeedback = []; }
  /* N5：老存档无 notify 键时懒初始化（与 msgFeedback 同款，不做迁移） */
  if(!S.notify || typeof S.notify !== "object"){
    S.notify = { enabled:false, pushNow:false, pushBrief:false, pushRemind:false };
  }
  ["enabled","pushNow","pushBrief","pushRemind"].forEach(function(k){ if(typeof S.notify[k] !== "boolean"){ S.notify[k] = false; } });
  var FB_REASONS = { wrong_judgment:"判断不对", wrong_timing:"时机不对", fact_error:"内容有误", too_verbose:"太啰嗦", too_intrusive:"太打扰", other:"其他" };
  /* ---------- 批次3 ①：反馈三轴（记录级，独立可选；未选轴不传）----------
     字段名与取值以服务端 server/tomorrow/feedbackAxes.js 为准（实测该端点收的是记录级三轴：
     helpfulness ∈ yes|partial|no，factualAccuracy ∈ correct|incorrect，
     timing ∈ right_time|too_early|too_late；三轴彼此独立，只把选过的轴放进 POST body 顶层）。
     面板挂在点踩原因面板（#fbSheet）底部；提交时随 rating 反馈一起走 flushFeedback 的
     POST /api/tomorrow/feedback，不动既有 kind/reasonCode/reasons 字段。 */
  var FB_AXIS_META = [
    { field:"helpfulness", label:"有用度", options:[{ v:"yes", t:"有用" }, { v:"partial", t:"一半" }, { v:"no", t:"没用" }] },
    { field:"factualAccuracy", label:"准确性", options:[{ v:"correct", t:"准确" }, { v:"incorrect", t:"不准确" }] },
    { field:"timing", label:"时机", options:[{ v:"right_time", t:"合适" }, { v:"too_early", t:"太早" }, { v:"too_late", t:"太晚" }] }
  ];
  var FB_AXIS_TEXT = {};
  function fbAxesReset(){
    $$("#fbAxes .fb-chip").forEach(function(ch){ ch.classList.remove("on"); ch.setAttribute("aria-pressed", "false"); });
  }
  function fbAxesSelected(){
    var axes = {};
    $$("#fbAxes .fb-chip.on").forEach(function(ch){
      var field = ch.getAttribute("data-axis"), value = ch.getAttribute("data-axis-value");
      if(field && value){ axes[field] = value; }
    });
    return axes;
  }
  function fbAxisLabel(field, value){
    var meta = FB_AXIS_TEXT[field];
    return meta && meta[value] ? meta[value] : String(value || "");
  }
  (function buildFbAxes(){
    var box = $("#fbAxes");
    if(!box){ return; }
    FB_AXIS_META.forEach(function(meta){
      var row = document.createElement("div");
      row.className = "fb-axis";
      row.setAttribute("data-axis-row", meta.field);
      row.style.cssText = "display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap";
      var lab = document.createElement("span");
      lab.className = "fb-sub";
      lab.style.cssText = "margin:0;min-width:52px";
      lab.textContent = meta.label;
      row.appendChild(lab);
      FB_AXIS_TEXT[meta.field] = {};
      meta.options.forEach(function(opt){
        FB_AXIS_TEXT[meta.field][opt.v] = opt.t;
        var b = document.createElement("button");
        b.className = "fb-chip"; b.type = "button";
        b.setAttribute("data-axis", meta.field); b.setAttribute("data-axis-value", opt.v);
        b.setAttribute("aria-pressed", "false"); b.textContent = opt.t;
        b.addEventListener("click", function(){
          var was = b.classList.contains("on");
          $$("[data-axis]", row).forEach(function(x){ x.classList.remove("on"); x.setAttribute("aria-pressed", "false"); });
          if(!was){ b.classList.add("on"); b.setAttribute("aria-pressed", "true"); }
        });
        row.appendChild(b);
      });
      box.appendChild(row);
    });
  })();
  var reactionContract = window.TomorrowReactions;
  var REACTION_TOAST = {
    thumbs_up:"收到 👍 你觉得这条有用",
    heart:"记下了 ❤️ 你喜欢这种",
    celebrate:"收到 🎉 这条让你高兴",
    wave:"收到 👋 回你一个",
    got_it:"收到 👌 你知道了",
    looking_into_it:"收到 👀 你在看这条",
    using_browser:"收到 🌐"
  };
  var reactionRevision = 0;
  var sendingReactions = new Set(); /* 在途上报的反馈 id（reaction 与 rating 都记）：撤回 DELETE 必须等 POST 落定，否则 DELETE 先到回 404、旧评价随后落库成孤儿 */
  /* 脑的 avatar.reaction → Tomorrow 给用户消息点的表情（确认 / 鼓励 / 回应语气） */
  var AI_RX_EMOJI = { greet:"wave", thanks:"heart", praise:"celebrate", happy:"heart", question:"looking_into_it", tired:"heart", soft:"heart", help:"got_it", do:"got_it" };
  var msgSeq = 0, fbSeq = 0;
  var pendingFbDecision = null; /* brainRespond 在 streamBotMsg 前写入：这条回复当时的判断给法，进快照给后端归因 */
  var pendingFbOutcome = null; /* B3：反问分支的合同决定是 later，但实际结果是 ask/nodata——反馈归因时两个都记 */
  function ensureMsgId(wrap){
    var id = wrap.getAttribute("data-mid");
    if(!id){ id = "m-" + Date.now().toString(36) + "-" + (++msgSeq); wrap.setAttribute("data-mid", id); }
    return id;
  }
  function bubbleText(wrap){ var b = wrap.querySelector(".bubble"); return b ? b.textContent.trim() : ""; }
  function fbNewId(){ return "fb-" + Date.now().toString(36) + "-" + (++fbSeq); }

  /* ---------- 记录：判断（rating） ---------- */
  function ratingFind(msgId){
    var f = null;
    S.msgFeedback.forEach(function(r){ if(r.kind !== "reaction" && r.msgId === msgId){ f = r; } });
    return f;
  }
  /* 反馈学习可见化（2026-12-19）：与 server/tomorrow/replyStyle.js 同口径——60 天内同一原因的「不对」≥2 次，
     下一轮起系统提示里就会带上对应的说话口味。这里只把「会不会生效」如实告诉他，不另存任何东西。 */
  var STYLE_PROMISE = { too_verbose:"先给结论，3 句内说完", too_intrusive:"少追问、不主动塞一串建议", fact_error:"没把握的不说死，说清依据", wrong_judgment:"先确认我理解的情况，再给建议" };
  function styleLearnedToast(reasons){
    var since = Date.now() - 60 * 86400e3, learned = [], pending = [];
    (reasons || []).forEach(function(r){
      if(!STYLE_PROMISE[r]){ return; }
      var n = 0;
      S.msgFeedback.forEach(function(f){
        if(f.kind === "rating" && f.rating === "down" && !f.pendingDelete && Array.isArray(f.reasons) && f.reasons.indexOf(r) >= 0 && Date.parse(f.createdAt) >= since){ n++; }
      });
      if(n >= 2){ learned.push(STYLE_PROMISE[r]); } else { pending.push(r); }
    });
    if(learned.length){ return "记住了：以后" + learned.join("；"); }
    if(pending.length){ return "反馈记下了；同样的问题再标一次，我就改说法"; }
    return "谢谢，反馈记下了";
  }
  function saveRating(data){
    var ex = ratingFind(data.msgId);
    if(ex && ex.pendingDelete){ ex = null; } /* 旧记录正在撤回队列里等 DELETE 结果，新反馈另起一条，别写回它身上 */
    var snap = { text:(data.text || "").trim().slice(0, 200), decision:data.decision || null, outcome:data.outcome || null };
    /* 批次3 ①：三轴随记录一起存（只在用户选了轴时存；空对象表示这次没选，flushFeedback 不传） */
    var axes = data.axes && typeof data.axes === "object" ? data.axes : {};
    if(ex && (ex.synced || ex.sendAttempted)){
      /* 已同步（或可能已到服务端）的记录改评不能复用 id：服务端同 id 不同载荷回 409，永远同步不上。
         旧记录进撤回队列（DELETE 成功才真删），新评价另起新 id；上报等撤回落定后再发（flushFeedback 里守卫）。 */
      ex.pendingDelete = true;
      ex = null;
    }
    if(ex){
      ex.rating = data.rating; ex.reasons = data.reasons; ex.comment = data.comment;
      ex.snapshot = snap; ex.synced = false; ex.createdAt = new Date().toISOString();
      if(Object.keys(axes).length){ ex.axes = axes; } else { delete ex.axes; }
    } else {
      var rec = { id:fbNewId(), kind:"rating", msgId:data.msgId, target:data.target, by:"user",
        rating:data.rating, reasons:data.reasons, comment:data.comment, snapshot:snap,
        createdAt:new Date().toISOString(), synced:false };
      if(Object.keys(axes).length){ rec.axes = axes; }
      S.msgFeedback.push(rec);
    }
    save(); flushFeedback(); renderFeedbackPanel();
    logActivity("反馈 · 你把一条回复标为" + (data.rating === "up" ? "「有帮助」" : "「不对」"));
  }
  function removeRecord(rec){
    /* 撤回接线（DELETE /api/feedback/{id} 端点已有）：记录已同步到后端、且填了接口地址时，
       不直接本地删——先标 pendingDelete：界面立刻按已撤回处理（计数 / 回执 / 按钮态 / 角标都不再算它），
       本地记录等 DELETE 成功后才真正删；失败就留在队列里，flushFeedbackDeletes 随页面打开 /
       保存地址 / 手动同步（都走 flushFeedback 的触发点）重试。
       没填接口地址、或记录还没同步上去（后端还没有它）→ 直接本地删，保持旧行为。 */
    if(rec.pendingDelete){ flushFeedbackDeletes(); return; } /* 已在撤回队列里，催一次就行 */
    if(apiOn() && (rec.synced || (rec.kind === "reaction" && rec.sendAttempted))){
      rec.pendingDelete = true;
      save(); renderFeedbackPanel();
      flushFeedbackDeletes();
      return;
    }
    var i = S.msgFeedback.indexOf(rec);
    if(i >= 0){ S.msgFeedback.splice(i, 1); }
    save(); renderFeedbackPanel();
  }
  /* ---------- 撤回队列：逐条 DELETE，成功才本地真删 ---------- */
  var fbDelFlushing = false;
  function flushFeedbackDeletes(){
    if(!apiOn() || fbDelFlushing){ return; }
    var pending = S.msgFeedback.filter(function(r){ return r.pendingDelete && !sendingReactions.has(r.id); });
    if(!pending.length){ return; }
    fbDelFlushing = true;
    var chain = Promise.resolve(), removed = 0;
    pending.forEach(function(rec){
      chain = chain.then(function(){
        var deletion = withdrawFeedback(rec.id).then(function(r){
          return r.ok || (!rec.synced && r.status === 404); /* 没同步过的记录服务端本就没有，404 即已达成撤回 */
        });
        return deletion.then(function(ok){
          if(ok){
            var i = S.msgFeedback.indexOf(rec);
            if(i >= 0){ S.msgFeedback.splice(i, 1); removed++; }
          }
        });
      });
    });
    chain.then(function(){
      fbDelFlushing = false;
      if(removed){
        reactionRevision++;
        save(); renderFeedbackPanel();
        /* 撤回落定：把对话里各条的角标与回执小字重画一遍（被撤回的那条回到无记录态） */
        $$("#chatBody .msg").forEach(function(w){ paintRxBadge(w); var p = fbPainters[w.getAttribute("data-mid")]; if(p){ p(); } });
        flushFeedback();
      }
    });
  }

  /* ---------- 记录：表情反应（reaction，双向） ---------- */
  function rxFind(msgId, by){
    var f = null;
    S.msgFeedback.forEach(function(r){ if(r.kind === "reaction" && !r.pendingDelete && r.msgId === msgId && r.by === by && (r.conversationId || "main") === (S.activeConv || "main")){ f = r; } });
    return f;
  }
  function restoreMessageReactions(item, conversationId){
    if(!Array.isArray(item.reactions)){ return; }
    var sameMessage = function(r){ return r.kind === "reaction" && r.msgId === item.id && (r.conversationId || "main") === conversationId; };
    // Keep local changes (including pending withdrawals) until their receipts arrive.
    var dirty = new Set(S.msgFeedback.filter(function(r){ return sameMessage(r) && (!r.synced || r.pendingDelete); }).map(function(r){ return r.by; }));
    S.msgFeedback = S.msgFeedback.filter(function(r){ return !sameMessage(r) || dirty.has(r.by); });
    item.reactions.forEach(function(r){
      if(!dirty.has(r.by)){
        S.msgFeedback.push({ id:r.id, kind:"reaction", by:r.by, emoji:r.emoji, reactionCode:r.reactionCode, msgId:item.id,
          conversationId:conversationId, target:item.role === "user" ? "user_msg" : "chat_reply", synced:true, createdAt:r.createdAt });
      }
    });
  }
  function setReaction(wrap, by, value){
    var entry = reactionContract && reactionContract.resolve(value);
    if(!wrap || !entry){ return; }
    reactionRevision++;
    var msgId = ensureMsgId(wrap);
    var ex = rxFind(msgId, by);
    if(ex){ removeRecord(ex); }
    if(!ex || reactionContract.resolve(ex.reactionCode || ex.emoji) !== entry){
      S.msgFeedback.push({ id:fbNewId(), kind:"reaction", msgId:msgId,
        target: wrap.classList.contains("user") ? "user_msg" : (wrap._fbTarget || "chat_reply"),
        by:by, emoji:entry.emoji, reactionCode:entry.code, conversationId:S.activeConv || "main",
        snapshot:{ text:bubbleText(wrap).slice(0, 200), decision:null },
        createdAt:new Date().toISOString(), synced:false });
      save();
    }
    paintRxBadge(wrap); flushFeedback(); renderFeedbackPanel();
  }
  function paintRxBadge(wrap){
    var msgId = wrap.getAttribute("data-mid"); if(!msgId){ return; }
    var bubble = wrap.querySelector(".bubble"); if(!bubble){ return; }
    var badge = wrap.querySelector(".rx-badge");
    var rs = S.msgFeedback.filter(function(r){ return r.kind === "reaction" && r.msgId === msgId && !r.pendingDelete && (r.conversationId || "main") === (S.activeConv || "main"); });
    if(!rs.length){ if(badge){ badge.remove(); } return; }
    if(!badge){
      badge = document.createElement("button");
      badge.type = "button"; badge.className = "rx-badge"; badge.setAttribute("aria-label", "查看这条消息的反应");
      wrap.insertBefore(badge, bubble.nextSibling);
      badge.addEventListener("click", function(){ openMsgMenu(wrap); });
    }
    // Legacy feedback can contain free text. Escape it before inserting the badge.
    badge.innerHTML = rs.map(function(record){
      var r = { by:record.by, emoji:esc(record.emoji || "") };
      return '<span class="rx-one">' + (r.by === "ai" ? '<img class="rx-av" src="/assets/ob-2239d67fc50e0d4b.webp" alt="" aria-hidden="true">' : "") + '<span class="rx-emo">' + r.emoji + "</span></span>";
    }).join("") + (rs.length > 1 ? '<span class="rx-count">' + rs.length + '</span>' : "");
    badge.setAttribute("data-count", String(rs.length));
    var mineRx = rs.filter(function(r){ return r.by === "user"; })[0];
    badge.setAttribute("aria-label", mineRx ? ("这条消息的表情反应，你已经选了 " + (mineRx.emoji || "") + "，点开可换或取消") : "查看这条消息的反应");
  }

  /* ---------- 上报队列（outbox）：逐条 POST，成功才标 synced ---------- */
  var fbFlushing = false;
  var fbFlushRequested = false;
  function flushFeedback(manual){
    var pending = S.msgFeedback.filter(function(r){ return !r.synced && !r.pendingDelete; }); /* 待删的记录不再上报，只等 DELETE */
    if(!apiOn()){
      if(manual){ showToast(pending.length ? "还没填接口地址，反馈先存在本地队列里" : "还没有反馈记录"); }
      return;
    }
    flushFeedbackDeletes(); /* 撤回队列与上报共用触发点：页面打开 / 保存地址 / 手动同步走到这里时一并重试 DELETE */
    if(!pending.length){ if(manual){ showToast("没有待同步的反馈"); } return; }
    if(fbFlushing){ fbFlushRequested = true; return; }
    fbFlushing = true;
    var sent = 0, chain = Promise.resolve();
    pending.forEach(function(rec){
      chain = chain.then(function(){
        if(rec.pendingDelete || S.msgFeedback.indexOf(rec) < 0){ return; }
        if(rec.kind === "reaction"){
          var waiting = S.msgFeedback.some(function(other){ return other.pendingDelete && other.kind === "reaction"
            && other.msgId === rec.msgId && other.by === rec.by && (other.conversationId || "main") === (rec.conversationId || "main"); });
          if(waiting){ return; }
        } else {
          /* 改评的新记录等旧记录撤回落定再上报，避免服务端同时留两条；撤回成功后 flushFeedbackDeletes 会再触发上报 */
          var waitingRating = S.msgFeedback.some(function(other){ return other !== rec && other.pendingDelete && other.kind !== "reaction" && other.msgId === rec.msgId; });
          if(waitingRating){ return; }
        }
        sendingReactions.add(rec.id);
        rec.sendAttempted = true; save();
        var body = { id:rec.id, kind:rec.kind || "rating", msgId:rec.msgId, target:rec.target, by:rec.by || "user",
          snapshot:rec.snapshot, createdAt:rec.createdAt };
        if(rec.kind === "reaction"){ body.emoji = rec.emoji; body.reactionCode = rec.reactionCode; body.conversationId = rec.conversationId || "main"; }
        else { body.rating = rec.rating; body.reasons = rec.reasons || []; body.comment = rec.comment || ""; }
        /* 批次3 ①：三轴独立字段——只把用户选过的轴放进 body，未选的轴一个都不传（旧记录/老后端兼容） */
        if(rec.axes && typeof rec.axes === "object"){
          Object.keys(rec.axes).forEach(function(axis){ if(rec.axes[axis]){ body[axis] = rec.axes[axis]; } });
        }
        return TomorrowAPI.post(TomorrowAPI.endpoints.feedback, body).then(function(res){
          sendingReactions.delete(rec.id);
          if(rec.kind === "reaction"){ reactionRevision++; }
          if(res && res.ok !== false){ rec.synced = true; delete rec.lastSyncFailed; sent++; }
          else if(rec.kind === "reaction"){ rec.lastSyncFailed = true; }
          if(rec.pendingDelete){ flushFeedbackDeletes(); }
        });
      });
    });
    chain.then(function(){
      fbFlushing = false;
      if(sent){
        save();
        $$("#chatBody .msg").forEach(function(w){ paintRxBadge(w); var p = fbPainters[w.getAttribute("data-mid")]; if(p){ p(); } });
        renderFeedbackPanel();
      }
      /* 表情反应没同步上时如实说，不假装成功（记录还在队列里，下次会重试） */
      var failedRx = S.msgFeedback.filter(function(r){ return r.kind === "reaction" && r.lastSyncFailed && !r.synced && !r.pendingDelete; });
      if(failedRx.length){ showToast("反应没存上，稍后再点一次"); }
      if(manual){ showToast(sent ? ("已同步 " + sent + " 条反馈") : "同步没成功，反馈还留在队列里"); }
      if(fbFlushRequested){ fbFlushRequested = false; flushFeedback(); }
    });
  }

  /* ---------- 回复下方的轻重判断行（有帮助 / 不对） ---------- */
  var FB_THUMB = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>';
  var fbPainters = {};
  function attachFeedback(wrap, target){
    if(!wrap || wrap.querySelector(".fb-row")){ return; }
    var bubble = wrap.querySelector(".bubble"); if(!bubble){ return; }
    var msgId = ensureMsgId(wrap);
    var row = document.createElement("div");
    row.className = "fb-row";
    row.innerHTML = '<button class="fb-btn up" type="button" aria-label="有帮助" aria-pressed="false">' + FB_THUMB + "</button>" +
      '<button class="fb-btn down" type="button" aria-label="不对" aria-pressed="false">' + FB_THUMB + "</button>" +
      '<span class="fb-state" hidden></span>';
    wrap.appendChild(row);
    var upBtn = row.querySelector(".up"), downBtn = row.querySelector(".down"), stateEl = row.querySelector(".fb-state");
    function paint(){
      var rec = ratingFind(msgId);
      if(rec && rec.pendingDelete){ rec = null; } /* 正在撤回队列里的记录，界面按已撤回显示 */
      upBtn.classList.toggle("on", !!rec && rec.rating === "up");
      downBtn.classList.toggle("on", !!rec && rec.rating === "down");
      upBtn.setAttribute("aria-pressed", !!rec && rec.rating === "up" ? "true" : "false");
      downBtn.setAttribute("aria-pressed", !!rec && rec.rating === "down" ? "true" : "false");
      if(rec){ stateEl.hidden = false; stateEl.textContent = "已记下 · " + (rec.synced ? "已同步" : "待同步"); }
      else { stateEl.hidden = true; stateEl.textContent = ""; }
    }
    fbPainters[msgId] = paint;
    upBtn.addEventListener("click", function(){
      var rec = ratingFind(msgId);
      if(rec && rec.pendingDelete){ rec = null; }
      if(rec && rec.rating === "up"){ removeRecord(rec); paint(); showToast("已撤回反馈"); return; }
      saveRating({ msgId:msgId, target:target, rating:"up", reasons:[], comment:"", decision:wrap._fbDecision || null, outcome:wrap._fbOutcome || null, text:bubbleText(wrap) });
      paint(); showToast("谢谢反馈，记下了");
    });
    downBtn.addEventListener("click", function(){
      var rec = ratingFind(msgId);
      if(rec && rec.pendingDelete){ rec = null; }
      if(rec && rec.rating === "down"){ removeRecord(rec); paint(); showToast("已撤回反馈"); return; }
      openFbSheet({ msgId:msgId, target:target, decision:wrap._fbDecision || null, outcome:wrap._fbOutcome || null, text:bubbleText(wrap), onSaved:paint });
    });
    paint();
  }

  /* ---------- 点踩原因面板 ---------- */
  var fbSheetCtx = null;
  function openFbSheet(ctx){
    fbSheetCtx = ctx;
    $$("#fbChips .fb-chip").forEach(function(ch){ ch.classList.remove("on"); ch.setAttribute("aria-pressed", "false"); });
    fbAxesReset();
    var ta = $("#fbComment"); if(ta){ ta.value = ""; }
    $("#fbSheet").hidden = false;
  }
  function closeFbSheet(){ var s = $("#fbSheet"); if(s){ s.hidden = true; } fbSheetCtx = null; }
  $$("#fbChips .fb-chip").forEach(function(ch){
    ch.addEventListener("click", function(){
      var on = ch.classList.toggle("on");
      ch.setAttribute("aria-pressed", on ? "true" : "false");
    });
  });
  var fbCancelBtn = $("#fbCancel"); if(fbCancelBtn){ fbCancelBtn.addEventListener("click", closeFbSheet); }
  var fbScrimEl = $("#fbScrim"); if(fbScrimEl){ fbScrimEl.addEventListener("click", closeFbSheet); }
  var fbSubmitBtn = $("#fbSubmit");
  if(fbSubmitBtn){
    fbSubmitBtn.addEventListener("click", function(){
      if(!fbSheetCtx){ closeFbSheet(); return; }
      var reasons = [];
      $$("#fbChips .fb-chip.on").forEach(function(ch){ reasons.push(ch.getAttribute("data-reason")); });
      saveRating({ msgId:fbSheetCtx.msgId, target:fbSheetCtx.target, rating:"down", reasons:reasons,
        comment:($("#fbComment").value || "").trim(), decision:fbSheetCtx.decision, outcome:fbSheetCtx.outcome, text:fbSheetCtx.text,
        axes:fbAxesSelected() /* 批次3 ①：选过的三轴随 feedback body 上传 */ });
      var cb = fbSheetCtx.onSaved;
      closeFbSheet();
      if(cb){ cb(); }
      showToast(styleLearnedToast(reasons));
    });
  }

  /* ---------- 长按菜单（表情行 + 展开更多 + 回复 / 复制 / 共享） ---------- */
  var mmCtx = null;
  (function buildMsgMenu(){
    var rx = $("#mmRx"), more = $("#mmRxMore");
    if(!rx || !more){ return; }
    rx.innerHTML = (reactionContract ? reactionContract.entries : []).map(function(e){ return '<button class="mm-emo" type="button" data-emo="' + e.code + '" aria-label="' + e.label + '" title="' + e.label + '">' + e.emoji + "</button>"; }).join("");
    $$("#msgMenu .mm-emo[data-emo]").forEach(function(b){
      b.addEventListener("click", function(){
        if(mmCtx){
          var code = b.getAttribute("data-emo");
          var prev = rxFind(mmCtx.msgId, "user");
          var same = !!prev && reactionContract && reactionContract.resolve(prev.reactionCode || prev.emoji) === reactionContract.resolve(code);
          setReaction(mmCtx.wrap, "user", code);
          showToast(same ? "已取消这个表情" : (REACTION_TOAST[code] || "收到"));
        }
        closeMsgMenu();
      });
    });
    $("#mmScrim").addEventListener("click", closeMsgMenu);
    $("#mmReply").addEventListener("click", function(){ if(mmCtx){ setQuote(mmCtx); } closeMsgMenu(); });
    $("#mmCopy").addEventListener("click", function(){ if(mmCtx){ copyText(mmCtx.text, false); } closeMsgMenu(); });
    $("#mmShare").addEventListener("click", function(){ if(mmCtx){ shareText(mmCtx.text, "Tomorrow 消息"); } closeMsgMenu(); });
    $("#mmSave").addEventListener("click", function(){ if(mmCtx){ addToLibrary("msg", mmCtx.text); showToast("已存到资源库"); } closeMsgMenu(); });
  })();
  function openMsgMenu(wrap){
    if(!wrap){ return; }
    /* 长按前若系统已经选中了文字，打开我们的菜单时一并清掉，避免整页蓝色高亮 */
    try { if(window.getSelection){ window.getSelection().removeAllRanges(); } } catch(e){}
    var bubble = wrap.querySelector(".bubble"); if(!bubble){ return; }
    var menu = $("#msgMenu"), card = $("#mmCard"); if(!menu || !card){ return; }
    ensureMsgId(wrap);
    mmCtx = { wrap:wrap, msgId:wrap.getAttribute("data-mid"), who:wrap.classList.contains("user") ? "user" : "bot", text:bubbleText(wrap) };
    var mine = rxFind(mmCtx.msgId, "user");
    $$("#msgMenu .mm-emo[data-emo]").forEach(function(b){
      var chosen = !!mine && reactionContract.resolve(mine.reactionCode || mine.emoji) === reactionContract.resolve(b.getAttribute("data-emo"));
      b.classList.toggle("on", chosen); b.setAttribute("aria-pressed", chosen ? "true" : "false");
    });
    $("#mmRxMore").hidden = true;
    menu.hidden = false;
    var r = bubble.getBoundingClientRect(), W = 272, H = card.offsetHeight || 250;
    var vw = window.innerWidth, vh = window.innerHeight;
    var left = Math.max(12, Math.min(r.left, vw - W - 12));
    var top = r.bottom + 8;
    if(top + H > vh - 12){ top = Math.max(12, r.top - H - 8); }
    card.style.left = left + "px"; card.style.top = top + "px";
    if(navigator.vibrate){ try { navigator.vibrate(8); } catch(e){} }
  }
  function closeMsgMenu(){ var m = $("#msgMenu"); if(m){ m.hidden = true; } mmCtx = null; }
  /* 长按 480ms 打开（移动 >10px / 抬手取消）；桌面右键同样打开 */
  var lpTimer = null, lpX = 0, lpY = 0;
  function lpClear(){ if(lpTimer){ clearTimeout(lpTimer); lpTimer = null; } }
  document.addEventListener("pointerdown", function(e){
    if(!e.target.closest){ return; }
    var b = e.target.closest("#chatBody .bubble");
    if(!b || e.target.closest(".fb-row") || e.target.closest(".rx-badge") || e.target.closest(".draft-card")){ return; }
    lpX = e.clientX; lpY = e.clientY;
    var wrap = b.closest(".msg");
    lpClear();
    lpTimer = setTimeout(function(){ lpTimer = null; openMsgMenu(wrap); }, 480);
  });
  document.addEventListener("pointerup", lpClear);
  document.addEventListener("pointercancel", lpClear);
  document.addEventListener("pointermove", function(e){
    if(lpTimer && (Math.abs(e.clientX - lpX) > 10 || Math.abs(e.clientY - lpY) > 10)){ lpClear(); }
  });
  document.addEventListener("contextmenu", function(e){
    if(!e.target.closest){ return; }
    var b = e.target.closest("#chatBody .bubble");
    if(b){ e.preventDefault(); openMsgMenu(b.closest(".msg")); }
  });
  document.addEventListener("keydown", function(e){
    if(e.key === "Escape"){ closeMsgMenu(); closeFbSheet(); }
  });

  /* ---------- 引用回复 / 复制 / 共享 ---------- */
  var pendingQuote = null;
  function setQuote(ctx){
    pendingQuote = { msgId:ctx.msgId, who:ctx.who, text:ctx.text.slice(0, 80) };
    var bar = $("#quoteBar"); if(!bar){ return; }
    $("#quoteBarText").textContent = (ctx.who === "user" ? "你" : "Tomorrow") + "：" + pendingQuote.text;
    bar.hidden = false;
    if(composerInput){ composerInput.focus(); }
  }
  function clearQuote(){ pendingQuote = null; var bar = $("#quoteBar"); if(bar){ bar.hidden = true; } }
  var qbClose = $("#quoteBarClose"); if(qbClose){ qbClose.addEventListener("click", clearQuote); }
  function copyText(t, silent){
    function done(){ if(!silent){ showToast("已复制"); } }
    function fallback(){
      var ta = document.createElement("textarea");
      ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); done(); }
      catch(e){ showToast("复制没成功，长按文字也能复制"); }
      ta.remove();
    }
    if(navigator.clipboard && navigator.clipboard.writeText){ navigator.clipboard.writeText(t).then(done, fallback); }
    else { fallback(); }
  }
  function shareText(t, title){
    var payload = { text: t };
    if(title){ payload.title = title; }
    if(navigator.share){ navigator.share(payload).catch(function(){}); }
    else { copyText(t, true); showToast("已复制"); }
  }

  /* ---------- 全景页反馈卡（统计 + 最近记录；交接说明在页面 HTML 里） ---------- */
  function renderFeedbackPanel(){
    var st = $("#fbStats"), list = $("#fbList");
    if(!st || !list){ return; }
    var up = 0, down = 0, rx = 0, pending = 0;
    var live = S.msgFeedback.filter(function(r){ return !r.pendingDelete; }); /* 待删（撤回中）的记录不计入统计与列表 */
    live.forEach(function(r){
      if(r.kind === "reaction"){ rx++; }
      else if(r.rating === "up"){ up++; } else { down++; }
      if(!r.synced){ pending++; }
    });
    if(!live.length){
      st.textContent = "还没有反馈记录。长按对话里任意一条消息可以点表情、回复、复制；每条 Tomorrow 回复下面还有「有帮助 / 不对」。";
      list.innerHTML = "";
      return;
    }
    st.textContent = "判断反馈 " + (up + down) + " 条（有帮助 " + up + " · 不对 " + down + "）· 表情反应 " + rx + " 条（双向）· 待同步 " + pending + " 条" +
      (apiOn() ? "" : "（本地模式，先存本地队列）");
    list.innerHTML = live.slice(-5).reverse().map(function(r){
      var title;
      if(r.kind === "reaction"){ title = (r.by === "ai" ? "Tomorrow 回应了你的消息 " : "你回应了 Tomorrow ") + r.emoji; }
      else {
        title = (r.rating === "up" ? "有帮助" : "不对") +
          (r.rating === "down" && r.reasons && r.reasons.length ? "：" + r.reasons.map(function(k){ return FB_REASONS[k] || k; }).join("、") : "");
        /* 批次3 ①：把这次选过的三轴在记录里显示出来（没选轴的旧记录保持原样） */
        if(r.axes && typeof r.axes === "object"){
          var axisParts = [];
          ["helpfulness", "factualAccuracy", "timing"].forEach(function(field){
            if(r.axes[field]){ axisParts.push(fbAxisLabel(field, r.axes[field])); }
          });
          if(axisParts.length){ title += "（三轴：" + axisParts.join(" · ") + "）"; }
        }
      }
      var sub = r.snapshot && r.snapshot.text ? r.snapshot.text.slice(0, 60) : "";
      return '<div class="sys-row"><div class="tx"><b>' + esc(title) + "</b>" + (sub ? "<p>" + esc(sub) + "</p>" : "") +
        '<p class="obs">' + esc((r.createdAt || "").slice(0, 10)) + " · " + (r.synced ? "已同步" : "待同步") + "</p></div></div>";
    }).join("");
  }
  var fbSyncBtn = $("#fbSyncBtn");
  if(fbSyncBtn){ fbSyncBtn.addEventListener("click", function(){ flushFeedback(true); }); }

  function findTask(id){ for(var i=0;i<S.tasks.length;i++){ if(S.tasks[i].id===id){ return S.tasks[i]; } } return null; }
  function deferLabel(){ return S.prefs.defer9 ? "明天 9:00" : "1 小时后"; }
  /* B9：没实际算出的判断输入一律显示「待定」，不拿写死值冒充算过 */
  /* 判断依据取值：兼容字符串/对象（{label,value,source}），取人类可读的那层 */
  function inputValue(v){
    if(v == null) return '';
    if(typeof v === 'string') return v;
    if(typeof v === 'object') return v.label || v.value || v.text || '';
    return String(v);
  }
  function inputOr(v){ return v ? v : "待定"; }
  /* 显示标签说明（判断行展开 / 任务详情判断记录 / 卡片折叠区三处同）：判断输入 timing 的显示标签用「此刻」，
     不用「时机」——它算的是此刻适不适合打扰（白天、没开安静时段 → 合适）；而投递理由里的「时机未到」
     说的是约定的投递时间还没到。两个词不是一个意思，并排出现会读着矛盾，所以只改显示标签；
     合同字段仍是 timing，值（合适 / 不合适 / 可延后…）仍按现有规则算，不动。 */
  /* B9：上下文 / 关系只从真实本地状态匹配——关系库里的人、在册任务与日程；
     匹配不上就「待定」。容量与时机仍按现有规则算，不走这里。 */
  function brainMatch(text){
    var t = text || "";
    var relation = "待定", context = "待定";
    S.people.forEach(function(p){
      if(relation !== "待定"){ return; }
      if(p.name && t.indexOf(p.name) >= 0){
        relation = p.name + (p.tier && TIER_LABEL[p.tier] ? " · " + TIER_LABEL[p.tier] : "");
      } else if(p.role && t.indexOf(p.role) >= 0){
        relation = (p.name || p.role) + (p.tier && TIER_LABEL[p.tier] ? " · " + TIER_LABEL[p.tier] : "");
      }
    });
    S.tasks.forEach(function(tk){
      if(context !== "待定"){ return; }
      if(tk.title && tk.title.length >= 2 && t.indexOf(tk.title) >= 0){ context = "与「" + tk.title + "」相关"; }
    });
    if(context === "待定"){
      S.ref.schedule.forEach(function(sch){
        if(context !== "待定"){ return; }
        if(sch.n && sch.n.length >= 2 && t.indexOf(sch.n) >= 0){ context = "与「" + sch.n + "」相关"; }
      });
    }
    return { context:context, relation:relation };
  }

  /* ---------- Tab 切换 ---------- */
  var pages = { chat: $("#page-chat"), today: $("#page-today"), tasks: $("#page-tasks"), memory: $("#page-memory"), mine: $("#page-mine") };
  var detailActions = $("#detailActions");
  function goTab(name){
    if(name !== "memory"){ voiceNoteCancelRecording(); }
    if(name === "insight" || name === "relations" || name === "system" || name === "search" || name === "activity" || name === "ideas" || name === "library" || name === "viz" || name === "guardian"){ openSub(name); return; }
    closeSubs();
    document.documentElement.setAttribute("data-tab", name);
    $$(".tab").forEach(function(t){
      var on = t.getAttribute("data-tab") === name;
      t.classList.toggle("active", on);
      if(on){ t.setAttribute("aria-current","page"); } else { t.removeAttribute("aria-current"); }
    });
    /* 桌面边栏与底部 Tab 同步高亮（同一套 goTab 驱动） */
    $$("[data-nav]").forEach(function(t){
      var on = t.getAttribute("data-nav") === name;
      t.classList.toggle("active", on);
      if(on){ t.setAttribute("aria-current","page"); } else { t.removeAttribute("aria-current"); }
    });
    Object.keys(pages).forEach(function(k){ pages[k].classList.toggle("active", k === name); });
    /* N3 主链远程装载：打开主链页时拉后端数据（有接口地址才发；失败回落本地+显式标注） */
    if(name === "today"){
      if(typeof window.__tmLoadTck === "function"){ try { window.__tmLoadTck(); } catch(_){} }
      if(typeof mainChainOnOpen === "function"){ mainChainOnOpen("page-today", "page-today"); }
    }
    /* 先用已取到的缓存渲染，再拉新；避免「数据已在内存、页面还是初始空状态」的一瞬假空 */
    if(name === "tasks"){ renderTasks(); if(typeof mainChainOnOpen === "function"){ mainChainOnOpen("page-tasks", "page-tasks"); } }
    if(name === "mine" && typeof window.__tmRenderHabitGoals === "function"){ window.__tmRenderHabitGoals("mine"); }
    if(name === "memory"){ renderFacts(); renderTaboos(); if(typeof mainChainOnOpen === "function"){ mainChainOnOpen("page-memory", "page-memory"); } }
    if(name !== "tasks"){
      detailActions.classList.remove("show");
      var dv = $("#taskDetailView"), lv = $("#taskListView");
      if(dv && !dv.hidden){ dv.hidden = true; lv.hidden = false; currentDetail = null; }
    }
    window.scrollTo(0,0);
  }
  /* ---------- 子页面（照见 / 关系）：手机从明天页/记忆页入口进，桌面从边栏进 ---------- */
  /* P0：用量与节奏（读 usage / quota / timing-feedback 三个只读接口） */
  function fmtCost(v){ var n = Number(v || 0); return "¥" + n.toFixed(2); }
  /* timingProfile.avoid 的权威形状是时段名字符串数组（如 ["下午"]）；兼容旧对象形状 {name,from,to}。 */
  function timingAvoidText(list){
    if(!Array.isArray(list)){ return ""; }
    return list.map(function(a){
      if(typeof a === "string"){ return a.trim(); }
      if(a && typeof a === "object"){
        if(typeof a.name === "string" && a.name.trim()){ return a.name.trim(); }
        if(a.from != null && a.to != null){ return String(a.from) + ":00-" + String(a.to) + ":00"; }
      }
      return "";
    }).filter(Boolean).join("、");
  }
  function renderUsage(){
    var sum = $("#usageSummary"), quota = $("#usageQuota"), timing = $("#usageTiming");
    if(!sum || !window.TomorrowAPI || !TomorrowAPI.get){ return; }
    sum.innerHTML = '<p class="small" style="margin:0">正在读…</p>';
    TomorrowAPI.get("/api/tomorrow/usage").then(function(d){
      if(!d || !d.object){ sum.innerHTML = '<p class="small" style="margin:0">暂时读不到用量。</p>'; return; }
      var by = d.byKind || {};
      var names = { chat: "对话", labels: "自动标签", fetch: "读网页", search: "搜索", asr: "语音识别", tts: "语音合成" };
      var lines = Object.keys(names).filter(function(k){ return by[k] && ((by[k].n || 0) > 0 || (by[k].cost || 0) > 0); })
        .map(function(k){ return '<p class="small" style="margin:4px 0 0">' + names[k] + '：' + (by[k].n || 0) + ' 次 · ' + fmtCost(by[k].cost) + '</p>'; }).join("");
      sum.innerHTML = '<p class="small" style="margin:0"><b>合计 ' + fmtCost(d.totalCost) + '</b> · 共 ' + (d.events || 0) + ' 次真实调用</p>' + lines;
    }).catch(function(){ sum.innerHTML = '<p class="small" style="margin:0">暂时读不到用量。</p>'; });
    TomorrowAPI.get("/api/tomorrow/quota").then(function(d){
      if(!d || d.object !== "quota"){ quota.innerHTML = '<p class="small" style="margin:0">暂时读不到节奏状态。</p>'; return; }
      var label = d.state === "exhausted" ? "更主动地提出不同意见" : (d.state === "nearing" ? "更多追问，减少附和" : "正常交流");
      quota.textContent = label;
      if(d.rule || d.note){
        var details = document.createElement("details");
        var title = document.createElement("summary");
        title.textContent = "查看对话规则";
        details.appendChild(title);
        [d.note,d.rule].forEach(function(text){
          if(!text) return;
          var line = document.createElement("p");
          line.className = "small"; line.textContent = text;
          details.appendChild(line);
        });
        quota.appendChild(details);
      }
    }).catch(function(){ quota.innerHTML = '<p class="small" style="margin:0">暂时读不到节奏状态。</p>'; });
    TomorrowAPI.get("/api/tomorrow/timing/feedback").then(function(d){
      if(!d || !Array.isArray(d.buckets)){ timing.innerHTML = '<p class="small" style="margin:0">暂时读不到时机反馈。</p>'; return; }
      var total = Number(d.n || 0);
      if(!total){ timing.innerHTML = '<p class="small" style="margin:0">还没有反馈过。提醒卡片上点“不合适”，它会记住哪个时段别打扰你。</p>'; return; }
      var avoid = timingAvoidText(d.avoid);
      var buckets = d.buckets.filter(function(b){ return (b.well || 0) + (b.poor || 0) > 0; })
        .map(function(b){ return '<p class="small" style="margin:4px 0 0">' + b.name + '：合适 ' + (b.well || 0) + ' · 不合适 ' + (b.poor || 0) + '</p>'; }).join("");
      timing.innerHTML = '<p class="small" style="margin:0">已收到 ' + total + ' 条反馈' + (avoid ? ' · 要避开的时段：' + esc(avoid) : '') + '</p>' + buckets;
    }).catch(function(){ timing.innerHTML = '<p class="small" style="margin:0">暂时读不到时机反馈。</p>'; });
  }
  // 复用 review-card 的原始挂载点、切换状态和生成锁。
  var reviewHome = null;
  var reviewChunkState = document.querySelector('script[data-tm-lazy="defer-lazy"]') ? "waiting" : "ready";
  function reviewChunkChanged(e){
    if(!e.detail || e.detail.id !== "defer-lazy") return;
    reviewChunkState = e.type === "tm:lazy-loaded" ? "ready" : "failed";
    if(!$("#page-review").hidden) showReview();
  }
  document.addEventListener("tm:lazy-loaded", reviewChunkChanged);
  document.addEventListener("tm:lazy-load-failed", reviewChunkChanged);
  function showReview(){
    var card = $("#reviewCard"), notice = $("#reviewNotice"), retry = $("#reviewRetry");
    if(!card || typeof window.__reviewCardReload !== "function"){
      notice.hidden = false;
      notice.textContent = reviewChunkState === "waiting" ? "正在加载复盘…" : "复盘未能加载，请检查网络后刷新页面。";
      retry.hidden = true;
      return;
    }
    if(!reviewHome){
      reviewHome = document.createComment("review");
      card.before(reviewHome);
      notice.before(card);
    }
    notice.hidden = !card.hidden;
    notice.textContent = "正在读取复盘…"; retry.hidden = true;
    window.__reviewCardReload(true).then(function(){
      notice.hidden = !card.hidden;
      retry.hidden = !card.hidden;
      if(card.hidden) notice.textContent = "没有读到复盘，请检查网络或确认是否已开通。";
    });
  }
  $("#reviewRetry").addEventListener("click", showReview);
  // 旧聊天回执和通知仍通过这个日期定位入口打开日历。
  document.addEventListener("DOMContentLoaded", function(){
    var locate = window.__tmOpenSchedDay;
    if(typeof locate !== "function") return;
    window.__tmOpenSchedDay = function(start){
      if($("#page-calendar").hidden) openSub("calendar", true);
      locate(start);
    };
  });
  var subOrigin = null;
  function openSub(name, locatingDay){
    var el = document.getElementById("page-" + name);
    if(!el){ return; }
    var origin = subOrigin || document.activeElement;
    // 登录版使用原始 section 标签定位账号入口，读屏名称跟随可见标题。
    if(name === "insight") el.setAttribute("aria-labelledby","insightTitle");
    closeSubs();
    subOrigin = origin;
    el.hidden = false;
    var body = $(".sp-body",el);
    if(body) body.scrollTop = 0;
    var backButton = $(".back-btn",el);
    if(backButton) backButton.focus({preventScroll:true});
    if(name === "review") showReview();
    if(name === "calendar" && !locatingDay && window.__tmRefreshSched) window.__tmRefreshSched();
    document.querySelectorAll("[data-nav]").forEach(function (button) {
      var selected = button.getAttribute("data-nav") === name;
      button.classList.toggle("active", selected);
      if (selected) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
    });
    if(name === "insight"){ if(typeof renderInsights === "function"){ renderInsights(); } if(typeof mainChainOnOpen === "function"){ mainChainOnOpen("page-insight", "page-insight"); } } else if(name === "relations"){ if(typeof renderRelations === "function"){ renderRelations(); } if(typeof mainChainOnOpen === "function"){ mainChainOnOpen("page-relations", "page-relations"); } } else if(name === "system"){ if(typeof renderSystem === "function"){ renderSystem(); } if(typeof mainChainOnOpen === "function"){ mainChainOnOpen("page-system", "page-system"); } }
    else if(name === "activity"){ renderActivity(); var fp = $("#feedPromptBtn"); if(fp && !fp._bound){ fp._bound = true; fp.addEventListener("click", openFeedPrompt); } } else if(name === "ideas"){ renderIdeas(); } else if(name === "library"){ x9Fetch(); renderLibrary(); }
    else if(name === "search"){ var gi = $("#gsInput"); renderSearch(gi ? gi.value : ""); if(gi){ gi.focus({preventScroll:true}); } }
    else if(name === "viz"){ renderViz(); } else if(name === "guardian"){ renderGuardian(); } else if(name === "usage"){ renderUsage(); }
  }
  function returnFromSub(){
    var origin = subOrigin;
    closeSubs();
    var tab = document.documentElement.getAttribute("data-tab");
    $$("[data-nav]").forEach(function(button){
      var selected = button.getAttribute("data-nav") === tab;
      button.classList.toggle("active",selected);
      if(selected) button.setAttribute("aria-current","page"); else button.removeAttribute("aria-current");
    });
    if(origin && origin.isConnected && origin.getClientRects().length) origin.focus({preventScroll:true});
  }
  function closeSubs(){
    subOrigin = null;
    if(reviewHome){ reviewHome.replaceWith($("#reviewCard")); reviewHome = null; }
    ["page-calendar","page-review","page-insight","page-relations","page-system","page-rel-detail","page-search","page-activity","page-ideas","page-library","page-viz","page-guardian","page-usage","page-profile","page-account-security"].forEach(function(id){ var el = document.getElementById(id); if(el){ el.hidden = true; } });
  }
  document.addEventListener("click", function(e){
    var sub = e.target && e.target.closest ? e.target.closest("[data-sub]") : null;
    if(sub){ openSub(sub.getAttribute("data-sub")); return; }
    var back = e.target && e.target.closest ? e.target.closest("[data-sub-back]") : null;
    if(back){ returnFromSub(); }
  });
  /* 开关整行可点：点行内文字/空白也切换（开关本身、按钮、链接、输入框除外，避免重复触发） */
  document.addEventListener("click", function(e){
    var row = e.target && e.target.closest ? e.target.closest(".pref-row") : null;
    if(!row || e.target.closest("button,a,input,select,textarea,label")){ return; }
    var sw = row.querySelector(".switch:not(:disabled)");
    if(sw){ sw.click(); }
  });
  $$(".tab").forEach(function(t){ t.addEventListener("click", function(){ goTab(t.getAttribute("data-tab")); }); });
  $$("[data-nav]").forEach(function(t){ t.addEventListener("click", function(){ goTab(t.getAttribute("data-nav")); }); });
  var sbAp = $("#sbAppearance");
  if(sbAp){ sbAp.addEventListener("click", function(){ var b = $("#appearanceOpen"); if(b){ b.click(); } }); }
  $$("[data-goto]:not([data-nav])").forEach(function(b){ b.addEventListener("click", function(){ goTab(b.getAttribute("data-goto")); }); });

  /* ---------- 大标题随滚动收起（iOS Large Title：任务 / 记忆页头） ---------- */
  var pageHeads = $$(".page-head");
  if(pageHeads.length){
    window.addEventListener("scroll", function(){
      var compact = window.scrollY > 28;
      pageHeads.forEach(function(h){ h.classList.toggle("compact", compact); });
    }, { passive:true });
  }

  /* ---------- 卡片折叠（事件委托：动态渲染的卡片也生效） ---------- */
  document.addEventListener("click", function(e){
    var btn = e.target && e.target.closest ? e.target.closest("[data-fold]") : null;
    if(!btn){ return; }
    var body = btn.nextElementSibling;
    if(!body){ return; }
    var open = body.classList.toggle("open");
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    if(open){ body.style.maxHeight = (body.scrollHeight + 32) + "px"; }
    else { body.style.maxHeight = ""; }
  });

  /* ---------- 参考数据折叠 ---------- */
  var refToggle = $("#refToggle"), refBody = $("#refBody");
  if(refToggle){ refToggle.addEventListener("click", function(){
    var open = refBody.classList.toggle("open");
    refToggle.setAttribute("aria-expanded", open ? "true" : "false");
  }); }

  /* ---------- 卡片收缩淡出（完成/延后/禁提后可撤回恢复） ---------- */
  function shrinkAway(card, restoreDisplay){
    card.classList.add("leaving");
    setTimeout(function(){ card.style.display = "none"; card.classList.remove("leaving"); }, reduced ? 10 : 380);
    return function(){ card.style.display = restoreDisplay || ""; };
  }
