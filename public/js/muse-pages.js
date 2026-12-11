/* ============================================================================
   Tomorrow H5 · muse-pages —— 其余子页 + 服务端接线 + 启动
   多对话与分类导航 · 搜索 / 动态 / 点子 / 资源库 · 云端守护 · 情境可视化
   · C1 真链路接线（chat / plan / 写路径 / 语音）· 启动
   · N6 画像页与八模块（文件末尾的独立 IIFE）
   依赖：muse-core.js、muse-chat.js（先加载）。
   ============================================================================ */
'use strict';
  /* ================= 多对话（主对话 + 旁聊）· 分类导航 · 新板块（搜索 / 动态 / 点子 / 资源库）· 情境可视化 =================
     对话结构：S.convs 每条一个对话（main 主对话 + 若干 side 旁聊），各自独立存消息——
     会话内切换靠搬运真实 DOM 节点（监听与反馈状态不丢），落盘靠 chatBody 快照 html（刷新后恢复内容，
     恢复时 rebindChat 重绑快捷提问 / 反馈行 / 反应角标）。S.activeConv 记当前对话。
     分类（边栏 / 抽屉 / 底栏同一套）：搜索 → 对话组（搜索对话 + 主对话 / 旁聊）→ 发现组（明天 / 动态 / 照见 / 关系 / 全景）
     → 事务组（任务 / 记忆 / 点子 / 资源库）→ 我的组（我的 / 形象与外观 / 云端守护）；底栏只放五个主入口，标签图标与边栏一致。 */
  if(!Array.isArray(S.convs) || !S.convs.length){ S.convs = [{ id:"main", kind:"main", title:"主对话", html:"", updated:0 }]; }
  if(!S.convs.some(function(c){ return c.kind === "main"; })){ S.convs.unshift({ id:"main", kind:"main", title:"主对话", html:"", updated:0 }); }
  if(!Array.isArray(S.library)){ S.library = []; }
  if(!Array.isArray(S.vizPages)){ S.vizPages = []; }
  function convById(id){ return S.convs.filter(function(c){ return c.id === id; })[0] || null; }
  function convMain(){ return S.convs.filter(function(c){ return c.kind === "main"; })[0]; }
  if(!convById(S.activeConv)){ S.activeConv = "main"; }
  var convFrags = {};
  var convQuery = { sb:"", dr:"" };
  function convMsgs(conv){
    var out = [];
    function grab(root){
      if(!root){ return; }
      $$(".msg", root).forEach(function(m){
        var b = $(".bubble", m); if(!b){ return; }
        var t = (b.textContent || "").trim();
        if(t){ out.push({ user:m.classList.contains("user"), text:t }); }
      });
    }
    if(conv.id === S.activeConv){ grab(chatBody); }
    else if(convFrags[conv.id]){ grab(convFrags[conv.id]); }
    else if(conv.html){ var d = document.createElement("div"); d.innerHTML = conv.html; grab(d); }
    return out;
  }
  function convTitle(conv){
    if(conv.kind === "main"){ return "主对话"; }
    if(conv.title){ return conv.title; }
    var ms = convMsgs(conv);
    for(var i = 0; i < ms.length; i++){ if(ms[i].user){ return ms[i].text.slice(0, 14); } }
    return "新旁聊";
  }
  function persistConv(conv){
    if(!conv || conv.id !== S.activeConv){ return; }
    conv.html = chatBody.innerHTML;
    conv.updated = Date.now();
    if(conv.kind === "side" && !conv.title){
      var ms = convMsgs(conv);
      for(var i = 0; i < ms.length; i++){ if(ms[i].user){ conv.title = ms[i].text.slice(0, 14); break; } }
    }
  }
  function rebindChat(){
    $$("[data-chip]", chatBody).forEach(function(chip){
      if(chip._cb){ return; }
      chip._cb = true;
      chip.addEventListener("click", function(){
        if(streaming){ return; }
        addUserMsg(chip.getAttribute("data-chip"));
        botReply(chip.getAttribute("data-chip"));
      });
    });
    $$("[data-vizchip]", chatBody).forEach(function(chip){
      if(chip._cb){ return; }
      chip._cb = true;
      chip.addEventListener("click", function(){
        if(streaming){ return; }
        addUserMsg("帮我生成一张可视化页");
        handleVizRequest("可视化");
      });
    });
    $$(".msg", chatBody).forEach(function(w){
      var badge = w.querySelector(".rx-badge");
      if(badge){ badge.remove(); }
      paintRxBadge(w);
      if(!w.classList.contains("user")){
        var row = w.querySelector(".fb-row");
        if(row){
          row.remove();
          var mid = w.getAttribute("data-mid");
          if(mid){ delete fbPainters[mid]; }
          attachFeedback(w, "chat_reply");
        }
      }
    });
  }
  function sideStarterHtml(){
    return '<div class="conv-note-msg">旁聊 · 和主对话分开记，专门聊一件事；主对话那边不受影响。</div>' +
      '<div class="chips" aria-label="快捷提问">' +
      '<button class="chip" type="button" data-chip="今天还有什么安排？">今天还有什么安排？</button>' +
      '<button class="chip" type="button" data-chip="帮我记一件事">帮我记一件事</button>' +
      '<button class="chip" type="button" data-chip="帮我回一条消息">帮我回消息</button>' +
      '<button class="chip" type="button" data-vizchip="1">生成可视化页</button></div>';
  }
  function switchConv(id, focus){
    var target = convById(id); if(!target){ return; }
    if(id === S.activeConv){
      closeSubs(); goTab("chat"); closeDrawer();
      if(focus && composerInput){ setTimeout(function(){ composerInput.focus(); }, 90); }
      return;
    }
    if(streaming){ if(streamTimer){ clearInterval(streamTimer); } finishStream(); }
    var cur = convById(S.activeConv);
    if(cur){ persistConv(cur); }
    var frag = document.createDocumentFragment();
    while(chatBody.firstChild){ frag.appendChild(chatBody.firstChild); }
    if(cur){ convFrags[cur.id] = frag; }
    S.activeConv = id;
    lastUserWrap = null; lastBotWrap = null;
    if(convFrags[id]){
      var f = convFrags[id]; delete convFrags[id];
      while(f.firstChild){ chatBody.appendChild(f.firstChild); }
    } else if(target.html){
      chatBody.innerHTML = target.html;
      rebindChat();
    } else {
      chatBody.innerHTML = sideStarterHtml();
      rebindChat();
      persistConv(target);
    }
    save();
    renderConvLists();
    closeSubs(); goTab("chat"); closeDrawer();
    scrollDrawer();
    if(focus && composerInput){ setTimeout(function(){ composerInput.focus(); }, 90); }
  }
  function newSideConv(){
    var conv = { id:"side-" + Date.now().toString(36), kind:"side", title:"", html:"", updated:Date.now() };
    S.convs.push(conv); save();
    logActivity("对话 · 开了一个新旁聊");
    switchConv(conv.id, true);
    showToast("开了个新旁聊，和主对话分开记");
  }
  function convMatches(conv, q){
    if(!q){ return true; }
    var ql = q.toLowerCase();
    if(convTitle(conv).toLowerCase().indexOf(ql) >= 0){ return true; }
    return convMsgs(conv).some(function(m){ return m.text.toLowerCase().indexOf(ql) >= 0; });
  }
  function convItemEl(conv){
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "conv-item" + (conv.id === S.activeConv ? " on" : "");
    var ms = convMsgs(conv);
    var prev = ms.length ? ms[ms.length - 1].text : (conv.kind === "main" ? "主线对话 · 一直都在" : "还没开始聊");
    btn.innerHTML = '<span class="ct"></span><span class="cp"></span>';
    $(".ct", btn).textContent = convTitle(conv);
    $(".cp", btn).textContent = prev.slice(0, 42);
    btn.setAttribute("aria-label", "切换到" + convTitle(conv));
    btn.addEventListener("click", function(){ switchConv(conv.id); });
    return btn;
  }
  function renderConvLists(){
    [["sb","sbConvMain","sbConvSides","sbConvEmpty","sbConvNoHit"],["dr","drConvMain","drConvSides","drConvEmpty","drConvNoHit"]].forEach(function(cfg){
      var mainBox = document.getElementById(cfg[1]), sideBox = document.getElementById(cfg[2]);
      if(!mainBox || !sideBox){ return; }
      var q = (convQuery[cfg[0]] || "").trim();
      mainBox.innerHTML = ""; sideBox.innerHTML = "";
      var main = convMain(), mainShown = false;
      if(main && convMatches(main, q)){ mainBox.appendChild(convItemEl(main)); mainShown = true; }
      var sides = S.convs.filter(function(c){ return c.kind === "side"; }).slice().sort(function(a, b){ return (b.updated || 0) - (a.updated || 0); });
      var shown = 0;
      sides.forEach(function(c){ if(convMatches(c, q)){ sideBox.appendChild(convItemEl(c)); shown++; } });
      var emptyEl = document.getElementById(cfg[3]), noHitEl = document.getElementById(cfg[4]);
      if(emptyEl){ emptyEl.hidden = !!q || sides.length > 0; }
      if(noHitEl){ noHitEl.hidden = !(q && !shown && !mainShown); }
    });
  }
  var sbConvQ = $("#sbConvSearch"), drConvQ = $("#drConvSearch");
  if(sbConvQ){ sbConvQ.addEventListener("input", function(){ convQuery.sb = sbConvQ.value; renderConvLists(); }); }
  if(drConvQ){ drConvQ.addEventListener("input", function(){ convQuery.dr = drConvQ.value; renderConvLists(); }); }
  var sbNewBtn = $("#sbNewSide"), drNewBtn = $("#drNewSide");
  if(sbNewBtn){ sbNewBtn.addEventListener("click", newSideConv); }
  if(drNewBtn){ drNewBtn.addEventListener("click", newSideConv); }
  /* 对话变化即落盘（防抖：流式输出时等停下来再存最终版） */
  var convSaveTimer = null;
  new MutationObserver(function(){
    clearTimeout(convSaveTimer);
    convSaveTimer = setTimeout(function(){
      var c = convById(S.activeConv);
      if(c){ persistConv(c); save(); renderConvLists(); }
    }, 600);
  }).observe(chatBody, { childList:true, subtree:true, characterData:true });
  /* 打开时恢复上次停留的对话（主对话的静态内容与已存快照一致时不动）；
     静态 data-chip 已在对话段绑定过，这里只做标记防重绑；data-vizchip 由 rebindChat 统一绑定 */
  $$("[data-chip]", chatBody).forEach(function(c){ c._cb = true; });
  (function initConvRestore(){
    var act = convById(S.activeConv);
    if(act && act.html && !$(".msg", chatBody)){
      chatBody.innerHTML = act.html;
    }
    rebindChat();
    renderConvLists();
  })();

  /* ---------- 动态（活动流落盘 + 渲染） ---------- */
  function logActivity(text){
    if(!Array.isArray(S.activity)){ S.activity = []; }
    S.activity.unshift({ t:Date.now(), text:text });
    if(S.activity.length > 60){ S.activity.length = 60; }
    save();
  }
  if(!Array.isArray(S.activity)){
    /* 首次：从已有的真实记录回填（反馈时间 / 旁聊创建时间），不编造 */
    var backfill = [];
    S.msgFeedback.forEach(function(r){
      var t = Date.parse(r.createdAt || "") || 0;
      if(!t){ return; }
      if(r.kind === "reaction"){ backfill.push({ t:t, text:"反馈 · 你给一条消息点了 " + (r.emoji || "表情") }); }
      else { backfill.push({ t:t, text:"反馈 · 你把一条回复标为" + (r.rating === "up" ? "「有帮助」" : "「不对」") }); }
    });
    S.convs.forEach(function(c){ if(c.kind === "side" && c.updated){ backfill.push({ t:c.updated, text:"对话 · 开了一个旁聊" }); } });
    backfill.sort(function(a, b){ return b.t - a.t; });
    S.activity = backfill.slice(0, 60);
  }
  function relTime(t){
    var d = Date.now() - (t || 0);
    if(d < 60000){ return "刚刚"; }
    if(d < 3600000){ return Math.floor(d / 60000) + " 分钟前"; }
    if(d < 86400000){ return Math.floor(d / 3600000) + " 小时前"; }
    var dt = new Date(t);
    return (dt.getMonth() + 1) + " 月 " + dt.getDate() + " 日";
  }
  function renderActivity(){
    var box = $("#activityList"); if(!box){ return; }
    box.innerHTML = "";
    if(!S.activity.length){
      box.innerHTML = '<div class="card"><p class="empty-note">还没有动态。这里只记真实发生过的事：你交代的任务、记下的记忆、给过的反馈、收藏和生成的页面，都会按时间排在这里。先去对话里说一件事，第一条动态就会出现。</p></div>';
      return;
    }
    var card = document.createElement("div");
    card.className = "card act-list";
    S.activity.forEach(function(a){
      var row = document.createElement("div");
      row.className = "act-row";
      row.innerHTML = '<span class="act-dot" aria-hidden="true"></span><span class="act-tx"></span><span class="act-tm"></span>';
      $(".act-tx", row).textContent = a.text;
      $(".act-tm", row).textContent = relTime(a.t);
      card.appendChild(row);
    });
    box.appendChild(card);
  }

  /* ---------- 云端守护（24 小时电脑 · 后端 B4 的状态面：状态只读真实来源，没接云端就如实未连接；
     后台记录与动态共用 S.activity 同一条事件流，不另编一份云端活动） ---------- */
  function guardianStatusUrl(){
    var b = TomorrowAPI.base();
    return b ? (b + "/api/tomorrow/guardian/status") : "/api/tomorrow/guardian/status";
  }
  function guardianStatusGet(){
    if(typeof fetch !== "function"){ return Promise.resolve(null); }
    try{
      return fetch(guardianStatusUrl(), { cache:"no-store" })
        .then(function(r){ return r && r.ok ? r.json() : null; })
        .then(function(d){
          if(!d || d.object !== "guardian-status" || typeof d.running !== "boolean"){ return null; }
          if(!Array.isArray(d.scope) || !Array.isArray(d.log)){ return null; }
          return d;
        })
        .catch(function(){ return null; });
    }catch(e){ return Promise.resolve(null); }
  }
  function renderGuardian(){
    var st = $("#guardStatus"); if(!st){ return; }
    st.innerHTML = '<div class="card"><p class="empty-note">正在读取守护状态…</p></div>';
    guardianStatusGet().then(function(status){
      paintGuardian(st, status);
    });
  }
  function paintGuardian(st, status){
    var base = TomorrowAPI.base();
    var lastLocal = (Array.isArray(S.activity) && S.activity.length) ? S.activity[0] : null;
    var online = !!(status && status.running);
    var hb = status && status.lastHeartbeat ? String(status.lastHeartbeat) : null;
    var hbLabel = hb ? (isNaN(Date.parse(hb)) ? hb : relTime(Date.parse(hb))) : "暂无心跳记录";
    function srow(label, value, note){
      return '<div class="sys-row"><div class="tx"><b>' + esc(label) + '</b><p>' + esc(value) + '</p>' +
        (note ? '<p class="obs">' + esc(note) + '</p>' : '') + '</div></div>';
    }
    st.innerHTML =
      '<div class="guard-head"><span class="guard-pill"><span class="guard-dot" aria-hidden="true"></span>' +
        (status ? (online ? "云端运行中" : "未连接云端") : "未接入守护") + '</span>' +
      '<span class="guard-sub">24 小时守护 · 后端状态端点' + (status ? "已读" : "读不到 · 本机回落") + '</span></div>' +
      (status
        ? srow("连接状态", online ? "云端守护运行中" : "守护进程未运行 · 未连接云端", "状态端点如实返回 running=" + (online ? "true" : "false") + "，不假装在线。") +
          srow("云端电脑", online ? "已接进云端电脑" : "未连接 · 无云端电脑", "running=false 时没有云端电脑在处理；本机照常可用。") +
          srow("上次活跃（云端心跳）", hbLabel, hb ? "心跳来自守护状态端点。" : "端点返回 lastHeartbeat=null，说明还没有心跳生产者，不编时间。") +
          srow("守护范围（端点声明）", (Array.isArray(status.scope) && status.scope.length) ? status.scope.join(" / ") : "端点未声明", "这是设计声明的范围，不是已运行证据。")
        : srow("连接状态", "未接入守护 · 状态端点读不到", "守护状态接口失败，页面不回退成假在线；显示本机真实状态。") +
          srow("云端电脑", "未连接 · 无云端电脑", "读不到状态端点时按未接入处理。") +
          srow("上次活跃（云端心跳）", "暂无心跳记录", "没有真实心跳来源。")) +
      srow("接口地址", base ? ("已填：" + base) : "未填 · 走同源状态端点", base ? "状态端点按已填地址读取。" : "未填后端地址时，guardian 页直接读同源 /api/tomorrow/guardian/status。") +
      srow("本地最近动态", lastLocal ? (lastLocal.text + "（" + relTime(lastLocal.t) + "）") : "暂无", "这是这台设备上真实发生过的事，和下面的后台记录同一条流。") +
      '<p class="small" style="margin-top:10px">你现在用的判断、任务和简报都跑在本机这边；云端 24 小时守护接进来之后，不用打开页面它也会持续采集、判断、备简报，状态会在这里从「未连接」变成真实心跳。</p>';
    /* 守护范围底部回执：端点声明的范围 + 已定偏好实时算，没定就如实说没定 */
    var gp = $("#guardScopePrefs");
    if(gp){
      var on = PREF_DEFS.filter(function(d){ return S.prefs[d.key]; });
      var scopeLine = status
        ? "<b>端点声明的守护范围</b>：" + esc((Array.isArray(status.scope) && status.scope.length) ? status.scope.join(" / ") : "未声明") + "。"
        : "<b>守护状态端点读不到</b>：当前未接入守护，下面只显示本机偏好，不冒充云端范围。";
      gp.innerHTML = scopeLine + "<br>" + (on.length
        ? "<b>你已经定下的安静规则</b>：" + on.map(function(d){ return esc(d.label); }).join("；") + "。守护范围会按这几条执行。"
        : "你还没定安静规则：夜间推不推、延后的事几点再给、没把握的事要不要先问，都还没设置——在记忆页的偏好里打开后，这里会跟着显示。");
    }
    /* 后台工作记录：端点 log 优先；端点 log 空时再显示本机动态，并明确区分来源 */
    var rec = $("#guardRecords"); if(!rec){ return; }
    rec.innerHTML = "";
    var log = (status && Array.isArray(status.log)) ? status.log : [];
    if(log.length){
      var ln = document.createElement("p");
      ln.className = "guard-note";
      ln.textContent = "下面是守护状态端点返回的后台记录（真实来源）。";
      rec.appendChild(ln);
      var lc = document.createElement("div");
      lc.className = "card act-list";
      log.slice(0, 20).forEach(function(a){
        var row = document.createElement("div");
        row.className = "act-row";
        row.innerHTML = '<span class="act-dot" aria-hidden="true"></span><span class="act-tx"></span><span class="act-tm"></span>';
        $(".act-tx", row).textContent = a.text || a.message || "（无描述）";
        $(".act-tm", row).textContent = a.at ? (isNaN(Date.parse(a.at)) ? String(a.at) : relTime(Date.parse(a.at))) : "";
        lc.appendChild(row);
      });
      rec.appendChild(lc);
      return;
    }
    if(!Array.isArray(S.activity) || !S.activity.length){
      rec.innerHTML = '<div class="card"><p class="empty-note">' + (status
        ? "守护状态端点返回的后台记录为空（没有真守护进程），本机也还没有真实动态。等有任务、记忆、反馈或收藏产生，这里才会出现；不凭空编它在你不在时做过什么。"
        : "守护状态端点读不到，本机也还没有真实动态。未接入守护，不编后台活动。") + '</p></div>';
      return;
    }
    var note = document.createElement("p");
    note.className = "guard-note";
    note.textContent = status
      ? "守护状态端点的后台记录为空（没有真守护进程）；下面是本机真实动态，来源已区分，不把本机活动冒充云端记录。"
      : "守护状态端点读不到；下面是本机真实动态，未接入守护，不冒充云端记录。";
    rec.appendChild(note);
    var card = document.createElement("div");
    card.className = "card act-list";
    S.activity.slice(0, 20).forEach(function(a){
      var row = document.createElement("div");
      row.className = "act-row";
      row.innerHTML = '<span class="act-dot" aria-hidden="true"></span><span class="act-tx"></span><span class="act-tm"></span>';
      $(".act-tx", row).textContent = a.text;
      $(".act-tm", row).textContent = relTime(a.t);
      card.appendChild(row);
    });
    rec.appendChild(card);
  }
  var guardActBtn = $("#guardGotoActivity");
  if(guardActBtn){ guardActBtn.addEventListener("click", function(){ closeSubs(); openSub("activity"); }); }
  var guardMemBtn = $("#guardGotoMemory");
  if(guardMemBtn){ guardMemBtn.addEventListener("click", function(){ closeSubs(); goTab("memory"); }); }

  /* ---------- 点子（全部由真实状态推导，没依据不出现） ---------- */
  function renderIdeas(){
    var box = $("#ideaList"); if(!box){ return; }
    box.innerHTML = "";
    var ideas = [];
    var goTasks = function(){ closeSubs(); goTab("tasks"); };
    var failed = S.tasks.filter(function(t){ return t.exec && t.exec.key === "failed"; });
    var pending = S.tasks.filter(function(t){ return t.disp && t.disp.key === "pending"; });
    var deferred = S.tasks.filter(function(t){ return t.disp && t.disp.key === "deferred"; });
    if(failed.length){ ideas.push({ t:"先看看失败的那件", d:"有 " + failed.length + " 个任务失败了，原因都写在任务里，先处理它，免得一直挂着。", btn:"去看任务", act:goTasks }); }
    if(pending.length >= 2){ ideas.push({ t:"待处置的攒了 " + pending.length + " 件", d:"挑最要紧的一件先办，剩下的延后也不会丢。", btn:"去挑一件", act:goTasks }); }
    if(deferred.length){ ideas.push({ t:"延后的事要不要提前", d:"有 " + deferred.length + " 件延后的事在排队，今天有空的话可以提前一件。", btn:"去看看", act:goTasks }); }
    var heldCards = S.cards.filter(function(c){ return c.decision === "later" || c.decision === "drop"; });
    if(heldCards.length){ ideas.push({ t:"有卡片当时被压下了", d:heldCards.length + " 张卡没直接给你，在明天页下面留了痕，可以唤醒一张看看。", btn:"去明天页", act:function(){ closeSubs(); goTab("today"); } }); }
    if(!S.name){ ideas.push({ t:"告诉我怎么称呼你", d:"有了称呼，打招呼和提醒都会自然很多。", btn:"去填称呼", act:function(){ closeSubs(); goTab("mine"); var po = $("#profileOpen"); if(po){ po.click(); } } }); }
    if(!S.dims.some(function(d){ return d.value; })){ ideas.push({ t:"补上你的作息规律", d:"知道你什么时候精力好、什么时候不想被打扰，我分轻重会准很多。", btn:"去补上", act:function(){ closeSubs(); goTab("mine"); } }); }
    if(!S.people.length){ ideas.push({ t:"把常联系的人记下来", d:"聊到谁的时候随口告诉我，我会把关系远近记下来，判断该不该打扰时用得上。", btn:"去对话", act:function(){ closeSubs(); goTab("chat"); } }); }
    if(!ideas.length){
      box.innerHTML = '<div class="card"><p class="empty-note">暂时没有新点子。任务、记忆和卡片攒起来之后，我想到的建议会放这里。</p></div>';
      return;
    }
    ideas.forEach(function(it){
      var card = document.createElement("div");
      card.className = "card idea-card";
      card.innerHTML = '<h3></h3><p></p><div class="idea-act"><button class="btn btn-ghost" type="button"></button></div>';
      $("h3", card).textContent = it.t;
      $("p", card).textContent = it.d;
      var b = $("button", card);
      b.textContent = it.btn;
      b.addEventListener("click", it.act);
      box.appendChild(card);
    });
  }

  /* ---------- 资源库（收藏落盘 + 渲染；含生成的可视化页入口） ---------- */
  function addToLibrary(kind, text){
    text = (text || "").trim(); if(!text){ return; }
    if(!Array.isArray(S.library)){ S.library = []; }
    S.library.unshift({ id:"lib-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 999), kind:kind, text:text.slice(0, 300), at:Date.now() });
    save();
    logActivity("资源库 · 收藏了一条" + (kind === "card" ? "卡片" : "消息"));
  }
  function renderLibrary(){
    var box = $("#libraryList"); if(!box){ return; }
    box.innerHTML = "";
    if(S.vizPages.length){
      var h = document.createElement("h3");
      h.className = "gs-sec"; h.textContent = "生成的页面";
      box.appendChild(h);
      var vg = document.createElement("div");
      vg.className = "card gs-group";
      S.vizPages.forEach(function(p){
        var b = document.createElement("button");
        b.type = "button"; b.className = "gs-row";
        b.setAttribute("data-vizopen", p.id);
        b.innerHTML = '<span class="gs-main"></span><span class="gs-sub"></span>';
        $(".gs-main", b).textContent = p.title;
        $(".gs-sub", b).textContent = VIZ_KIND[p.kind].label + " · " + relTime(p.at);
        vg.appendChild(b);
      });
      box.appendChild(vg);
      var h2 = document.createElement("h3");
      h2.className = "gs-sec"; h2.textContent = "收藏";
      box.appendChild(h2);
    }
    if(!S.library.length){
      var emp = document.createElement("div");
      emp.className = "card";
      emp.innerHTML = '<p class="empty-note">还没有收藏。在对话里长按一条消息选「收藏」，或在明天页的卡片上点「收藏」，就会存到这里。</p>';
      box.appendChild(emp);
      return;
    }
    S.library.forEach(function(it){
      var card = document.createElement("div");
      card.className = "card lib-card";
      card.innerHTML = '<div class="lib-top"><span class="tag tag-brief"></span><span class="lib-tm"></span></div><p class="lib-tx"></p><div class="lib-act"><button class="btn btn-quiet" type="button">删除</button></div>';
      $(".tag", card).textContent = it.kind === "card" ? "卡片" : "消息";
      $(".lib-tm", card).textContent = relTime(it.at);
      $(".lib-tx", card).textContent = it.text;
      $("button", card).addEventListener("click", function(){
        S.library = S.library.filter(function(x){ return x.id !== it.id; });
        save(); renderLibrary(); showToast("已从资源库删除");
      });
      box.appendChild(card);
    });
  }

  /* ---------- 全站搜索（对话 / 任务 / 卡片 / 记忆，点结果直达） ---------- */
  function renderSearch(q){
    var box = $("#gsResults"); if(!box){ return; }
    q = (q || "").trim();
    box.innerHTML = "";
    if(!q){ box.innerHTML = '<p class="empty-note" style="padding:4px">输入关键词，搜全部对话、任务、卡片和记忆。</p>'; return; }
    var ql = q.toLowerCase(), total = 0;
    function group(title){
      var sec = document.createElement("div");
      var h = document.createElement("h3");
      h.className = "gs-sec"; h.textContent = title;
      var wrap = document.createElement("div");
      wrap.className = "card gs-group";
      sec.appendChild(h); sec.appendChild(wrap);
      box.appendChild(sec);
      return wrap;
    }
    function row(wrap, main, sub, fn){
      total++;
      var b = document.createElement("button");
      b.type = "button"; b.className = "gs-row";
      b.innerHTML = '<span class="gs-main"></span><span class="gs-sub"></span>';
      $(".gs-main", b).textContent = main;
      $(".gs-sub", b).textContent = sub || "";
      b.addEventListener("click", fn);
      wrap.appendChild(b);
    }
    var chatHits = [];
    S.convs.forEach(function(c){
      convMsgs(c).forEach(function(m){ if(m.text.toLowerCase().indexOf(ql) >= 0){ chatHits.push({ conv:c, m:m }); } });
    });
    if(chatHits.length){
      var w = group("对话");
      chatHits.slice(0, 12).forEach(function(h){
        row(w, h.m.text.slice(0, 60), (h.m.user ? "你" : "Tomorrow") + " · " + convTitle(h.conv), function(){ closeSubs(); switchConv(h.conv.id); });
      });
    }
    var taskHits = S.tasks.filter(function(t){ return (t.title || "").toLowerCase().indexOf(ql) >= 0; });
    if(taskHits.length){
      var w2 = group("任务");
      taskHits.slice(0, 8).forEach(function(t){ row(w2, t.title, t.time || "", function(){ closeSubs(); goTab("tasks"); }); });
    }
    var cardHits = S.cards.filter(function(c){ return ((c.title || "") + " " + (c.why || "")).toLowerCase().indexOf(ql) >= 0; });
    if(cardHits.length){
      var w3 = group("卡片");
      cardHits.slice(0, 8).forEach(function(c){ row(w3, c.title, c.timeLabel || "", function(){ closeSubs(); goTab("today"); }); });
    }
    var factHits = S.facts.filter(function(f){ return (f.text || "").toLowerCase().indexOf(ql) >= 0; });
    if(factHits.length){
      var w4 = group("记忆");
      factHits.slice(0, 8).forEach(function(f){ row(w4, f.text, f.source || "", function(){ closeSubs(); goTab("memory"); }); });
    }
    if(!total){ box.innerHTML = '<p class="empty-note" style="padding:4px">没有找到和「' + esc(q) + '」相关的内容。</p>'; }
  }
  var gsInputEl = $("#gsInput");
  if(gsInputEl){ gsInputEl.addEventListener("input", function(){ renderSearch(gsInputEl.value); }); }

  /* ================= 情境可视化（#55 界面动态生成的 UI 侧：按情境选模板，从真实数据渲染） =================
     三类模板：brief 简报 / report 汇报 / compare 对比。对话里说「生成简报 / 做个汇报 / 对比一下 / 生成可视化页」
     或点快捷提问的「生成可视化页」，就生成一张可视化卡进对话（S.vizPages 落盘），点开是完整的子页（page-viz），
     内容按打开时的真实数据渲染；没数据时页面如实空状态。接后端时：#55 给出 {kind, title, data} 合同即可，
     renderViz 只换数据源，模板不用动。 */
  var VIZ_KIND = {
    brief:{ label:"简报", tag:"tag-brief" },
    report:{ label:"汇报", tag:"tag-run" },
    compare:{ label:"对比", tag:"tag-now" }
  };
  var currentVizId = null;
  function vizTitle(kind){
    var d = new Date();
    if(kind === "brief"){ return (d.getMonth() + 1) + " 月 " + d.getDate() + " 日简报"; }
    if(kind === "report"){ return "进展汇报"; }
    return "对比：全部都推 vs 按判断给";
  }
  function vizPreview(kind){
    if(kind === "brief"){ return "卡片 " + S.cards.length + " 张 · 待处置任务 " + S.tasks.filter(function(t){ return t.disp && t.disp.key === "pending"; }).length + " 件 · 日程 " + S.ref.schedule.length + " 个"; }
    if(kind === "report"){ return "任务共 " + S.tasks.length + " 件 · 动态 " + (S.activity ? S.activity.length : 0) + " 条 · 事实记忆 " + S.facts.length + " 条"; }
    var held = S.cards.filter(function(c){ return c.decision === "later" || c.decision === "drop"; }).length;
    return "卡片 " + S.cards.length + " 张 · 其中被延后或压下 " + held + " 张";
  }
  function createVizPage(kind){
    var page = { id:"viz-" + Date.now().toString(36), kind:kind, title:vizTitle(kind), at:Date.now() };
    S.vizPages.unshift(page);
    if(S.vizPages.length > 20){ S.vizPages.length = 20; }
    save();
    logActivity("可视化 · 生成了一张「" + VIZ_KIND[kind].label + "」页");
    return page;
  }
  function appendVizCard(page){
    var card = document.createElement("div");
    card.className = "viz-card";
    card.innerHTML = '<div class="viz-top"><span class="tag ' + VIZ_KIND[page.kind].tag + '">可视化 · ' + VIZ_KIND[page.kind].label + '</span><span class="viz-tm">刚刚生成</span></div>' +
      '<h3></h3><p class="viz-prev"></p>' +
      '<button class="btn btn-primary viz-open" type="button" data-vizopen="' + page.id + '">打开完整页</button>';
    $("h3", card).textContent = page.title;
    $(".viz-prev", card).textContent = vizPreview(page.kind);
    chatBody.appendChild(card);
    scrollDrawer();
  }
  function handleVizRequest(text){
    var kind = "brief";
    if(/对比/.test(text)){ kind = "compare"; }
    else if(/汇报|报告|进展/.test(text)){ kind = "report"; }
    else if(/简报|早报/.test(text)){ kind = "brief"; }
    setAvatarState("thinking");
    setStatus("正在生成可视化页…");
    var reply = kind === "compare" ? "好，我把「全部都推」和「按判断给」做成一张对比页，点卡片就能打开完整版。想要简报或汇报，跟我说一声就行。"
      : kind === "report" ? "好，我把任务、动态和记忆的进展汇成一张汇报页，点卡片打开完整版。"
      : "好，我按现在真实的数据生成一张简报页，点卡片打开完整版。想要汇报或对比，跟我说「做个汇报」「对比一下」就行。";
    streamBotMsg(reply, function(){
      appendVizCard(createVizPage(kind));
      setAvatarState("idle");
    });
  }
  function openViz(id){
    var page = S.vizPages.filter(function(p){ return p.id === id; })[0];
    if(!page){ showToast("这张页面找不到了"); return; }
    currentVizId = id;
    openSub("viz");
  }
  document.addEventListener("click", function(e){
    var b = e.target && e.target.closest ? e.target.closest("[data-vizopen]") : null;
    if(b){ openViz(b.getAttribute("data-vizopen")); }
  });
  function vizEmpty(box, text){
    var c = document.createElement("div");
    c.className = "card";
    c.innerHTML = '<p class="empty-note"></p>';
    $(".empty-note", c).textContent = text;
    box.appendChild(c);
  }
  function vizStatGrid(box, stats){
    var g = document.createElement("div");
    g.className = "viz-stats";
    stats.forEach(function(s){
      var d = document.createElement("div");
      d.className = "viz-stat";
      d.innerHTML = '<b></b><span></span>';
      $("b", d).textContent = s.v;
      $("span", d).textContent = s.k;
      g.appendChild(d);
    });
    box.appendChild(g);
  }
  function vizSection(box, title){
    var h = document.createElement("h3");
    h.className = "gs-sec"; h.textContent = title;
    box.appendChild(h);
    var card = document.createElement("div");
    card.className = "card";
    box.appendChild(card);
    return card;
  }
  function vizBarRow(card, label, aVal, bVal, max){
    var row = document.createElement("div");
    row.className = "viz-cmp-row";
    row.innerHTML = '<span class="viz-cmp-lab"></span>' +
      '<span class="viz-cmp-col"><i style="width:' + (max ? Math.round(aVal / max * 100) : 0) + '%"></i><em>' + aVal + '</em></span>' +
      '<span class="viz-cmp-col alt"><i style="width:' + (max ? Math.round(bVal / max * 100) : 0) + '%"></i><em>' + bVal + '</em></span>';
    $(".viz-cmp-lab", row).textContent = label;
    card.appendChild(row);
  }
  function renderViz(){
    var box = $("#vizBody"); if(!box){ return; }
    var page = S.vizPages.filter(function(p){ return p.id === currentVizId; })[0];
    var titleEl = $("#vizTitle");
    box.innerHTML = "";
    if(!page){ vizEmpty(box, "这张页面找不到了，回到对话里重新生成一张吧。"); return; }
    if(titleEl){ titleEl.textContent = page.title; }
    var head = document.createElement("div");
    head.className = "card viz-head";
    head.innerHTML = '<span class="tag ' + VIZ_KIND[page.kind].tag + '">可视化 · ' + VIZ_KIND[page.kind].label + '</span><h3></h3><p class="viz-note">按打开时的真实数据渲染 · 生成于 ' + relTime(page.at) + '</p>';
    $("h3", head).textContent = page.title;
    box.appendChild(head);
    if(page.kind === "brief"){
      if(!S.cards.length && !S.tasks.length && !S.ref.schedule.length && !S.brief){
        vizEmpty(box, "还没有可简报的内容——先在对话里聊几句、记几件事，这里就会有东西了。");
        return;
      }
      vizStatGrid(box, [
        { v:S.cards.length, k:"今日卡片" },
        { v:S.tasks.filter(function(t){ return t.disp && t.disp.key === "pending"; }).length, k:"待处置任务" },
        { v:S.ref.schedule.length, k:"今日日程" },
        { v:S.silence.length, k:"没说的留痕" }
      ]);
      var bc = vizSection(box, "简报");
      var bp = document.createElement("p");
      bp.className = "viz-para";
      bp.textContent = S.brief || composeBrief();
      bc.appendChild(bp);
      if(S.ref.schedule.length){
        var sc = vizSection(box, "今天的日程");
        S.ref.schedule.forEach(function(s){
          var r = document.createElement("div");
          r.className = "viz-tl-row";
          r.innerHTML = '<span class="viz-tl-t"></span><span class="viz-tl-x"></span>';
          $(".viz-tl-t", r).textContent = s.t;
          $(".viz-tl-x", r).textContent = s.n;
          sc.appendChild(r);
        });
      }
    } else if(page.kind === "report"){
      if(!S.tasks.length && !(S.activity && S.activity.length) && !S.facts.length){
        vizEmpty(box, "还没有可汇报的进展——任务、动态和记忆攒起来之后，这里会生成一份完整的进展汇报。");
        return;
      }
      vizStatGrid(box, [
        { v:S.tasks.length, k:"任务总数" },
        { v:S.tasks.filter(function(t){ return t.disp && t.disp.key === "done"; }).length, k:"已完成" },
        { v:S.tasks.filter(function(t){ return t.disp && t.disp.key === "pending"; }).length, k:"待处置" },
        { v:S.tasks.filter(function(t){ return t.exec && t.exec.key === "failed"; }).length, k:"失败" }
      ]);
      if(S.tasks.length){
        var tc = vizSection(box, "任务进展");
        S.tasks.slice(0, 10).forEach(function(t){
          var r = document.createElement("div");
          r.className = "viz-tl-row";
          r.innerHTML = '<span class="viz-tl-x"></span><span class="tag ' + t.exec.cls + '">' + t.exec.label + '</span><span class="tag ' + t.disp.cls + '">' + t.disp.label + '</span>';
          $(".viz-tl-x", r).textContent = t.title;
          tc.appendChild(r);
        });
      }
      if(S.activity && S.activity.length){
        var ac = vizSection(box, "最近动态");
        S.activity.slice(0, 8).forEach(function(a){
          var r = document.createElement("div");
          r.className = "act-row";
          r.innerHTML = '<span class="act-dot" aria-hidden="true"></span><span class="act-tx"></span><span class="act-tm"></span>';
          $(".act-tx", r).textContent = a.text;
          $(".act-tm", r).textContent = relTime(a.t);
          ac.appendChild(r);
        });
      }
      var up = S.msgFeedback.filter(function(r){ return r.kind !== "reaction" && r.rating === "up"; }).length;
      var down = S.msgFeedback.filter(function(r){ return r.kind !== "reaction" && r.rating === "down"; }).length;
      var mc = vizSection(box, "记忆与反馈");
      var mp = document.createElement("p");
      mp.className = "viz-para";
      mp.textContent = "事实记忆 " + S.facts.length + " 条 · 禁忌 " + S.taboos.length + " 条 · 关系 " + S.people.length + " 人 · 反馈里标了「有帮助」" + up + " 次、「不对」" + down + " 次。";
      mc.appendChild(mp);
    } else {
      if(!S.cards.length && !S.tasks.length){
        vizEmpty(box, "还没有可对比的数据——卡片和任务攒起来之后，这里会把「全部都推」和「按判断给」并排比给你看。");
        return;
      }
      var total = S.cards.length;
      var nowN = S.cards.filter(function(c){ return c.decision === "now" || c.decision === "reform"; }).length;
      var laterN = S.cards.filter(function(c){ return c.decision === "later"; }).length;
      var dropN = S.cards.filter(function(c){ return c.decision === "drop"; }).length;
      var cc = vizSection(box, "卡片：全部都推 vs 按判断给");
      var lg = document.createElement("div");
      lg.className = "viz-legend";
      lg.innerHTML = '<span><i class="lg-a"></i>全部都推</span><span><i class="lg-b"></i>按判断给</span>';
      cc.appendChild(lg);
      vizBarRow(cc, "立即给你", total, nowN, total);
      vizBarRow(cc, "延后再给", 0, laterN, total);
      vizBarRow(cc, "不给（留痕）", 0, dropN, total);
      var note = document.createElement("p");
      note.className = "viz-note";
      note.textContent = "全部都推 = 每张卡都立刻打扰你；按判断给 = 只有要紧的立刻给，其余延后或只留痕。";
      cc.appendChild(note);
      if(S.tasks.length){
        var dc = vizSection(box, "任务：处置分布");
        [["待处置","pending"],["已延后","deferred"],["已完成","done"]].forEach(function(pair){
          var n = S.tasks.filter(function(t){ return t.disp && t.disp.key === pair[1]; }).length;
          var r = document.createElement("div");
          r.className = "viz-tl-row";
          r.innerHTML = '<span class="viz-tl-x"></span><span class="viz-tl-n">' + n + ' 件</span>';
          $(".viz-tl-x", r).textContent = pair[0];
          dc.appendChild(r);
        });
      }
    }
  }

  /* ================= C1 真链路接线（Claude · 2026-11-30） =================
     原则：连上服务（同源 "" 或填了地址）时，对话、写操作、语音一律走后端；只有显式本地模式
     （window.TOMORROW_API_BASE === null）才用页面内的本地规则脑，并在回复上标「离线 · 本地规则」。
     任何后端失败都明说失败、不改本地、不拿本地脑冒充（红线 3：不静默 mock）。 */
  function apiOn(){ return TomorrowAPI.base() !== null; }
  function uuid(){
    if(window.crypto && crypto.randomUUID){ try { return crypto.randomUUID(); } catch(e){} }
    var h = "0123456789abcdef", o = "";
    for(var i = 0; i < 32; i++){ o += h[Math.floor(Math.random() * 16)]; }
    return o.slice(0,8) + "-" + o.slice(8,12) + "-4" + o.slice(13,16) + "-a" + o.slice(17,20) + "-" + o.slice(20,32);
  }
  function apiStream(method, path, body, signal){
    var b = TomorrowAPI.base();
    return apiSessionToken().then(function(tk){
      var h = {}; if(tk){ h["x-p5-session"] = tk; }
      var o = { method: method, headers: h, cache: "no-store" };
      if(signal){ o.signal = signal; }
      if(body !== undefined){ h["Content-Type"] = "application/json"; o.body = JSON.stringify(body); }
      return fetch(b + path, o).then(function(r){ if(r.status === 401){ __apiSessionToken = null; } return r; });
    });
  }
  function apiSend(method, path, body){
    if(!apiOn()){ return Promise.resolve({ ok:false, status:0, data:{ message:"本地模式，没有连接服务" } }); }
    var ctl = new AbortController(), tm = setTimeout(function(){ ctl.abort(); }, 15000);
    var once = function(){
      return apiStream(method, path, body, ctl.signal).then(function(r){
        return r.json().catch(function(){ return {}; }).then(function(j){ return { ok:r.ok, status:r.status, data:j || {} }; });
      });
    };
    return once().then(function(res){ return res.status === 401 ? once() : res; })
      .catch(function(e){ return { ok:false, status:0, data:{ message: ctl.signal.aborted ? "服务超时" : ("网络不通：" + ((e && e.message) || e)) } }; })
      .then(function(res){ clearTimeout(tm); return res; });
  }
  var ERR_TEXT = { illegal_transition:"当前状态不能直接这样改（先恢复到待处置）", illegal_action:"不支持这个操作" };
  function apiErr(r){ var d = (r && r.data) || {}; var m = d.message || d.error || ("请求失败（" + (r ? r.status : "?") + "）"); return ERR_TEXT[m] || m; }
  function sseConsume(resp, onEvent){
    var reader = resp.body.getReader(), dec = new TextDecoder(), buf = "";
    function pump(){
      return reader.read().then(function(r){
        buf += r.done ? dec.decode() : dec.decode(r.value, { stream:true });
        var m;
        while((m = /\r?\n\r?\n/.exec(buf))){
          var block = buf.slice(0, m.index); buf = buf.slice(m.index + m[0].length);
          var ev = "message", lines = [];
          block.split(/\r?\n/).forEach(function(l){
            if(l.indexOf("event:") === 0){ ev = l.slice(6).trim(); }
            else if(l.indexOf("data:") === 0){ lines.push(l.slice(5).replace(/^ /, "")); }
          });
          if(lines.length){ var data; try { data = JSON.parse(lines.join("\n")); } catch(e){ data = {}; } onEvent(ev, data); }
        }
        if(r.done){ return; }
        return pump();
      });
    }
    return pump();
  }
  function refreshMain(pages){ if(apiOn()){ fetchMainChain(pages); } }
  var lastFeed = null;
  function renderNowPanel(){
    var panel = $("#nowPanel"); if(!panel){ return; }
    panel.hidden = !apiOn();
    var j = S.judge || {}, p = j.params || {}, src = j.source || {};
    $$("#sceneChips [data-scene]").forEach(function(b){ var on = p.context === b.getAttribute("data-scene") && src.context === "explicit"; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on ? "true" : "false"); });
    var c = j.counts, el = $("#judgeCounts");
    var dl = $("#dayLoadLine"), day = lastFeed && lastFeed.judgment && lastFeed.judgment.day;
    if(dl){ dl.textContent = day ? ("今天 " + day.dayLoad.count + " 个日程" + (day.dayLoad.next ? " · 下一个：" + day.dayLoad.next.title : "") + (day.quiet.active ? " · 安静时段中（不急的先给一句）" : "")) : ""; }
    if(el){ el.textContent = c ? ("现在给 " + c.keep + " · 改形态 " + c.reform + " · 延后 " + c.defer + " · 不给 " + c.drop + "（延后≠不给，都在下面能找回）") : ""; }
  }
  $$("#sceneChips [data-scene]").forEach(function(b){
    b.addEventListener("click", function(){
      var sc = b.getAttribute("data-scene");
      apiSend("POST", "/api/tomorrow/scene", { scene: sc }).then(function(r){
        if(!r.ok){ showToast("没切成：" + apiErr(r)); return; }
        showToast("此刻：" + b.textContent + "——卡片按这个情境重新判断了");
        refreshMain(["page-today"]);
      });
    });
  });
  function fmtWhen(iso){
    var t = Date.parse(iso); if(!Number.isFinite(t)){ return String(iso || ""); }
    var d = new Date(t); return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  /* ---------- 主链读口映射（服务端形状 → 页面形状；全部带 remote 标记，写操作据此走后端） ---------- */
  var FEED_DEC = { give_now:"now", give_brief:"reform", later:"later", skip:"drop" };
  function mapFeedItem(it){
    var br = it.brief || {};
    return { id: it.id, taskId: it.id, remote: true, title: it.title || it.id,
      reason: it.reason || "", why: it.reason || "", decision: FEED_DEC[it.decision] || "later",
      timeLabel: it.deferredUntil ? ("稍后 · 到期 " + fmtWhen(it.deferredUntil)) : "",
      conclusion: br.conclusion || it.title || "", basis: String(it.source || "").replace(/^原文依据：/, ""),
      uncertain: (br.uncertainties || []).join("；"), sources: (br.evidence || []).slice(0, 3),
      disposition: it.disposition || "pending", taskState: it.taskState || "pending",
      feedbackItems: it.feedbackItems || [], inputs: judgmentInputs(it.judgment), judgment: it.judgment || null,
      group: it.judgment ? it.judgment.group : null, woken: !!(it.judgment && it.judgment.woken) };
  }
  /* judge4：判断卡「判断输入」四芯片直接用服务端 params（未设显示「未设」，来源非你确认的标「推断/默认」） */
  var J_LBL = { capacity:{ ok:"够", tight:"紧", full:"满了" }, context:{ work:"工作", commute:"通勤", home:"居家", rest:"休息" }, relation:{ core:"核心", mid:"周边", low:"外围" }, timing:{ yes:"合适", later:"可延后", no:"不行" } };
  var J_SRC = { explicit:"", inferred:"·推断", "default":"·默认" };
  function judgmentInputs(j){
    if(!j || !j.params){ return null; }
    var p = j.params, src = p.source || {}, o = {};
    ["capacity","context","relation","timing"].forEach(function(k){
      o[k] = p[k] ? (J_LBL[k][p[k]] + (J_SRC[src[k]] || "")) : "未设";
    });
    return o;
  }
  function applyFeedCards(v, d){
    if(d && d.judgment){ S.judge = { params: d.judgment.params, source: d.judgment.source, counts: d.judgment.counts }; }
    S.cards = v;
    v.forEach(function(c){
      var kinds = (c.feedbackItems || []).map(function(f){ return f.kind; });
      if(kinds.indexOf("not_interested") >= 0){ S.feedback[c.id] = "不感兴趣"; }
      else if(kinds.indexOf("dismiss") >= 0){ S.feedback[c.id] = "忽略"; }
      else if(S.feedback[c.id] !== "有用"){ delete S.feedback[c.id]; }
    });
  }
  var EXEC_MAP = { running:{cls:"tag-run",label:"执行 · 执行中",key:"running"}, succeeded:{cls:"tag-ok",label:"执行 · 执行完成",key:"succeeded"}, failed:{cls:"tag-fail",label:"执行 · 执行失败",key:"failed"}, queued:{cls:"tag-mute",label:"执行 · 排队中",key:"queued"}, needs_reconciliation:{cls:"tag-fail",label:"执行 · 结果待核对",key:"failed"} };
  var DISP_MAP = { done:{cls:"tag-ok",label:"处置 · 已完成",key:"done"}, deferred:{cls:"tag-later",label:"处置 · 延后",key:"deferred"}, pending:{cls:"tag-now",label:"处置 · 待处置",key:"pending"} };
  function mapTaskItem(t){
    var res = t.result || {}, items = Array.isArray(res.items) ? res.items : [];
    var ok = t.status === "succeeded";
    var steps = [{ t:"整理成草案", d:"你确认后建成任务", s:"ok" }].concat(items.map(function(x){
      return { t: x.what, d: x.when || "时间待确认", s: ok ? "ok" : (t.status === "failed" ? "fail" : "wait") };
    }));
    var ev = res.evidence || {};
    return { id: t.id, remote: true, title: t.name || res.title || t.id,
      time: t.createdAt ? relTime(Date.parse(t.createdAt)) : "",
      exec: EXEC_MAP[t.status] || EXEC_MAP.queued, disp: DISP_MAP[t.disposition || "pending"] || DISP_MAP.pending,
      progress: Number.isFinite(t.progress) && t.progress >= 0 && t.progress <= 100 ? t.progress : null,
      conclusion: res.title || t.name || "", basis: t.description || res.sourceText || "",
      uncertain: (res.uncertainties || []).join("；") || "无。",
      sources: (ev.quotes && ev.quotes.length) ? ev.quotes.slice(0, 3) : ["你在对话里的原话"],
      steps: steps, why: "你确认了草案，我才建成这个任务。", decision: null, inputs: null,
      hint: t.status === "failed" ? ("失败原因：" + ((t.error && (t.error.message || t.error)) || "未知")) : "" };
  }
  function mapFactItem(f){
    return { id: f.factId, remote: true, text: f.text, source: f.source || "你说的",
      version: f.version || 1, scope: f.scope || "global",
      type: f.type || "fact", topic: f.topic || "", goal: f.type === "goal" || f.goal === true,
      updated: (f.version || 1) > 1 && f.updatedAt ? relLastText(f.updatedAt) : "",
      declared: f.provenance === "user_statement" };
  }
  var DEPTH_TIER = { core:"core", peripheral:"often", stranger:"rare" }, TIER_DEPTH = { core:"core", often:"peripheral", rare:"stranger" };
  function mapRelations(d){
    if(d && d.groups){
      var out = [];
      ["core","peripheral","stranger"].forEach(function(dep){
        (d.groups[dep] || []).forEach(function(e){
          out.push({ id: e.id, remote: true, name: e.to, role: e.kind, tier: DEPTH_TIER[dep] || "rare",
            last: e.updatedAt ? String(e.updatedAt) : "", pref: "", taboo: "",
            edge: { from: e.from, to: e.to, kind: e.kind, depth: e.depth, strength: e.strength || 1 } });
        });
      });
      return out;
    }
    var arr = d && (Array.isArray(d) ? d : d.muse);
    return Array.isArray(arr) ? arr : null;
  }

  /* ---------- 对话：路由（记忆指令 / 整理成任务 / 聊天），全部真链路 ---------- */
  function memoryIntent(t){
    if(/(别再提|不要再提|别提了|不再提醒|不要再提醒|以后别提|别再提醒)/.test(t)){
      var topic = t.replace(/别再提醒|不要再提醒|别再提了?|不要再提了?|别提了|不再提醒|以后别提/g, "")
        .replace(/^(这条|这个|那条|这件事|以后|请|麻烦)+/, "").replace(/^[：:，、\s]+/, "").replace(/[，。！!、\s]+$/, "").trim();
      return { kind:"taboo", topic: topic };
    }
    var m = /^(?:请|麻烦)?(?:帮我)?(?:记住|记一下|记一件事|记录一下)[：:，,\s]*([\s\S]*)$/.exec(t);
    if(m){ return { kind:"fact", fact: m[1].trim() }; }
    return null;
  }
  function wantsPlan(t){
    if(/(提醒我|提醒一下|帮我|记得|安排|待办|建个任务|加个任务)/.test(t)){ return true; }
    if(/([？?]|吗|呢)\s*$/.test(t)){ return false; }
    return /(今天|明天|后天|今晚|明早|早上|上午|中午|下午|傍晚|晚上|周[一二三四五六日天]|下周|本周|这周|月底|\d{1,2}\s*[点:：时])/.test(t);
  }
  function serverRespond(text){
    if(streaming){ return Promise.resolve(""); }
    var mi = memoryIntent(text);
    if(mi){ return doMemoryIntent(mi); }
    return wantsPlan(text) ? planTurn(text, true) : chatTurn(text);
  }
  function botBubble(){
    var wrap = document.createElement("div");
    wrap.className = "msg";
    wrap.innerHTML = '<div class="who"><span class="tav" aria-hidden="true">' + tavInner() + '</span><span class="meta">Tomorrow · 刚刚</span></div>' +
      '<div class="bubble"><span class="typing" aria-hidden="true"><i></i><i></i><i></i></span><span class="txt"></span></div>';
    wrap._fbTarget = "chat_reply";
    ensureMsgId(wrap);
    chatBody.appendChild(wrap); lastBotWrap = wrap; scrollDrawer();
    return { wrap: wrap, txt: $(".txt", wrap), typing: $(".typing", wrap),
      tag: function(t){ $(".who", wrap).insertAdjacentHTML("beforeend", '<span class="pro-tag">' + esc(t) + '</span>'); },
      done: function(t, withRetryText){
        if(this.typing.parentNode){ this.typing.remove(); }
        if(t !== undefined){ this.txt.textContent = t; }
        if(withRetryText){ addRetry(wrap, withRetryText); } else { attachFeedback(wrap, "chat_reply"); }
        setStatus(STATUS_IDLE); setAvatarState("idle"); scrollDrawer();
      } };
  }
  function addRetry(wrap, text){
    var btn = document.createElement("button");
    btn.className = "btn btn-ghost"; btn.type = "button"; btn.textContent = "重试"; btn.style.marginTop = "6px";
    btn.addEventListener("click", function(){ if(streaming){ return; } btn.remove(); serverRespond(text); });
    wrap.appendChild(btn);
  }
  function doMemoryIntent(mi){
    var b = botBubble();
    if(mi.kind === "fact"){
      if(!mi.fact){ b.done("记什么？你直接说一句，我记下来、标好来源。"); return Promise.resolve("记什么？你直接说一句。"); }
      return apiSend("POST", "/api/tomorrow/memory", { text: mi.fact, scope:"global", source:"对话 · 你说的" }).then(function(r){
        if(!r.ok){ var m = "没记上：" + apiErr(r) + "。什么都没改。"; b.done(m, "记住：" + mi.fact); return m; }
        var t = "记下了：「" + mi.fact + "」。已进记忆页，标了来源（你说的 · 未核实），版本 v1。";
        b.done(t); logActivity("记忆 · 记下一条事实"); refreshMain(["page-memory"]); return t;
      });
    }
    if(!mi.topic){ b.done("哪件事以后别再提？说一下名字，我转进禁忌区（不删除，可恢复）。"); return Promise.resolve("哪件事以后别再提？"); }
    return apiSend("POST", "/api/tomorrow/taboos", { text: mi.topic, source:"你在对话里说别再提" }).then(function(r){
      if(!r.ok){ var m = "没转成禁忌：" + apiErr(r) + "。什么都没改。"; b.done(m, mi.topic + "别再提了"); return m; }
      var t = "好，「" + mi.topic + "」转进禁忌区了——不删除，只是以后不拿它打扰你；想恢复，去记忆页点「恢复提醒」。";
      b.done(t); logActivity("记忆 · 把「" + mi.topic + "」转入禁忌"); refreshMain(["page-memory","page-today"]); return t;
    });
  }
  var serverAbort = null;
  function chatTurn(text){
    var b = botBubble();
    streaming = true; streamWrap = b.wrap; streamDoneCb = null; refreshSend();
    setStatus("正在回复…"); setAvatarState("thinking");
    var ctl = new AbortController(); serverAbort = ctl;
    var model = null, out = "", gotDelta = false;
    return apiStream("POST", TomorrowAPI.endpoints.chat, { text: text, noTools: true }, ctl.signal).then(function(resp){
      if(!resp.ok || !resp.body){
        return resp.json().catch(function(){ return {}; }).then(function(j){ throw new Error(j.message || ("聊天请求失败（" + resp.status + "）")); });
      }
      return sseConsume(resp, function(ev, data){
        if(ev === "turn.started"){ model = data.model || null; }
        else if(ev === "message.delta"){
          if(!gotDelta){ gotDelta = true; if(b.typing.parentNode){ b.typing.remove(); } b.wrap.classList.add("streaming"); setAvatarState("speaking"); }
          out += data.delta || ""; b.txt.textContent = out; scrollDrawer();
        }
        else if(ev === "tool.refused"){ out += "\n（这个动作要你确认后走任务链，没有直接执行）"; b.txt.textContent = out; }
        else if(ev === "turn.failed"){ throw new Error(data.message || "模型回复失败"); }
        else if(ev === "turn.cancelled"){ throw new Error("已停止生成"); }
      });
    }).then(function(){
      serverAbort = null;
      if(b.typing.parentNode){ b.typing.remove(); }
      if(!out.trim()){ throw new Error("服务没有返回内容"); }
      if(!model || model.requestMode !== "real"){ b.tag("演示回复 · 真实模型未启用"); }
      if(streaming){ finishStream(); }
      if(S.prefs.typeRead && !vsOpen){ speakText(out); }
      return out;
    }).catch(function(e){
      serverAbort = null;
      var aborted = ctl.signal.aborted;
      if(b.typing.parentNode){ b.typing.remove(); }
      b.wrap.classList.remove("streaming");
      b.txt.textContent = (out ? out + "\n\n" : "") + (aborted ? "（已停止生成）" : ("没连上 Tomorrow 的回复服务：" + ((e && e.message) || e) + "。这条没有被处理。"));
      if(!aborted){ addRetry(b.wrap, text); }
      streaming = false; streamWrap = null; streamTimer = null; refreshSend();
      setStatus(STATUS_IDLE); setAvatarState("idle");
      return aborted ? out : "刚才没连上服务，这句没处理成。";
    });
  }

  /* ---------- 整理成任务：/plan → runs/stream（SSE）→ 确认卡（补答 clarify / 确认 confirm / 取消） ---------- */
  function planTurn(text, allowChat){
    setStatus("正在整理成清单…"); setAvatarState("thinking");
    return apiSend("POST", "/api/tomorrow/plan", { text: text, operationId: "plan-" + uuid() }).then(function(r){
      if(r.ok && r.data && r.data.draft){ return showPlan(r.data, null); }
      if(allowChat && r.status === 400 && r.data && r.data.code === "run.preview_failed"){ return chatTurn(text); }
      var b = botBubble(), m = "整理没成功：" + apiErr(r) + "。没有建任何任务。";
      b.done(m, text); return m;
    });
  }
  function draftSummary(d){
    var items = (d && d.items) || [];
    return "清单：" + ((d && d.title) || "") + "\n" + items.map(function(x, i){ return "第" + (i + 1) + "项：" + x.what + (x.when ? "（" + x.when + "）" : "（时间待确认）"); }).join("\n");
  }
  function showPlan(data, note){
    var b = botBubble();
    var st = { wrap: b.wrap, card: null, runId: data.runId || (data.run && data.run.id), draft: data.draft, draftVersion: data.draftVersion, status: "preview", note: note || "", busy: false };
    setStatus("正在整理成清单…");
    var lines = [];
    var stream = apiStream("GET", "/api/tomorrow/runs/" + encodeURIComponent(st.runId) + "/stream?draftVersion=" + st.draftVersion).then(function(resp){
      if(!resp.ok || !resp.body){ throw new Error("stream " + resp.status); }
      var finished = false;
      return sseConsume(resp, function(ev, d){
        if(d.draftVersion !== undefined && d.draftVersion !== st.draftVersion){ throw new Error("草案版本已变化"); }
        if(ev === "run.chunk" && Number.isInteger(d.index)){ lines[d.index] = d.text; if(b.typing.parentNode){ b.typing.remove(); } b.txt.textContent = lines.filter(Boolean).join("\n"); scrollDrawer(); }
        if(ev === "run.done"){ finished = true; }
        if(ev === "run.error" || d.error){ throw new Error((d.error && d.error.message) || "流式整理失败"); }
      }).then(function(){ if(!finished){ throw new Error("流中断"); } });
    }).catch(function(){
      b.txt.textContent = draftSummary(st.draft);
      st.note = "流连接中断，已按保存的草案显示，可以继续确认。";
    });
    return stream.then(function(){
      if(b.typing.parentNode){ b.typing.remove(); }
      var card = document.createElement("div");
      card.className = "draft-card"; card.style.marginTop = "8px";
      b.wrap.appendChild(card); st.card = card;
      renderPlanCard(st);
      attachFeedback(b.wrap, "chat_reply");
      setStatus(STATUS_IDLE); setAvatarState("idle"); scrollDrawer();
      var n = ((st.draft && st.draft.items) || []).length;
      return "我把它整理成 " + n + " 项，放在对话里了。你确认了，我再建成任务。";
    });
  }
  function renderPlanCard(st){
    var d = st.draft || { items: [] }, items = d.items || [];
    var STATUS_T = { preview:"状态：待你确认 · 草案 v" + st.draftVersion, saved:"已建成任务，在任务页能看到", rejected:"已取消，没有建任务", failed:"没成功" };
    var html = '<p class="t">' + esc(d.title || "行动清单") + ' <span class="draft-ver">草案 v' + st.draftVersion + '</span></p>' +
      (d.modeLabel ? '<p class="small">' + esc(d.modeLabel) + '</p>' : '') + '<ol style="margin:8px 0 0 18px;display:flex;flex-direction:column;gap:6px">';
    items.forEach(function(it, i){
      html += '<li><b>' + esc(it.what) + '</b> · ' + (it.when ? esc(it.when) : '<span class="jl-unc">时间待确认</span>') +
        (it.note ? '<span class="small"> · ' + esc(it.note) + '</span>' : '') +
        ((!it.when && st.status === "preview") ? '<form class="plan-clar" data-i="' + i + '" style="display:flex;gap:6px;margin-top:6px"><input class="mini-input" type="text" maxlength="200" placeholder="补上时间，比如：明天上午" aria-label="补答时间" style="flex:1"><button class="btn btn-ghost" type="submit">补上</button></form>' : '') + '</li>';
    });
    html += '</ol>';
    if((d.uncertainties || []).length){ html += '<p class="uncertain" style="margin-top:8px"><span>不确定：' + esc(d.uncertainties.join("；")) + '</span></p>'; }
    if(st.status === "preview"){
      html += '<p class="gate-note" style="margin-top:10px">先问再办：你点「确认」才会建成任务。</p>' +
        '<div class="row"><button class="btn btn-quiet plan-no" type="button"' + (st.busy ? " disabled" : "") + '>不用了</button>' +
        '<button class="btn btn-primary plan-yes" type="button"' + (st.busy ? " disabled" : "") + '>' + (st.busy ? "提交中…" : "确认，建成任务") + '</button></div>';
    }
    html += '<p class="small plan-status" style="margin-top:8px">' + esc(st.note || STATUS_T[st.status] || "") + '</p>';
    st.card.innerHTML = html;
    var yes = $(".plan-yes", st.card), no = $(".plan-no", st.card);
    if(yes){ yes.addEventListener("click", function(){ planDecide(st, "approved"); }); }
    if(no){ no.addEventListener("click", function(){ planDecide(st, "rejected"); }); }
    $$(".plan-clar", st.card).forEach(function(f){
      f.addEventListener("submit", function(e){
        e.preventDefault();
        var v = $("input", f).value.trim(); if(!v || st.busy){ return; }
        st.busy = true; st.note = "正在补上…"; renderPlanCard(st);
        apiSend("POST", "/api/tomorrow/runs/" + encodeURIComponent(st.runId), { action:"clarify", draftVersion: st.draftVersion, itemIndex: parseInt(f.getAttribute("data-i"), 10), when: v, revisionId: "rev-" + uuid() }).then(function(r){
          st.busy = false;
          if(r.ok && r.data.draft){ st.draft = r.data.draft; st.draftVersion = r.data.draftVersion; st.note = "已补上，草案升到 v" + st.draftVersion; }
          else { st.note = "没补上：" + apiErr(r); }
          renderPlanCard(st);
        });
      });
    });
  }
  function planDecide(st, decision){
    if(st.busy){ return; }
    st.busy = true; st.note = decision === "approved" ? "正在建任务…" : "正在取消…"; renderPlanCard(st);
    apiSend("POST", "/api/tomorrow/plan/confirm", { runId: st.runId, decision: decision, draftVersion: st.draftVersion }).then(function(r){
      st.busy = false;
      if(r.ok){
        st.status = decision === "approved" ? "saved" : "rejected"; st.note = "";
        if(decision === "approved"){
          st.note = "已建成任务（" + (r.data.taskId || "") + "），在任务页能看到";
          logActivity("任务 · 新建「" + ((st.draft && st.draft.title) || "") + "」");
          showToast("任务已建，在任务页能看到");
          refreshMain(["page-tasks","page-today"]);
        }
        renderPlanCard(st); return;
      }
      if(r.status === 409){
        return apiSend("GET", "/api/tomorrow/runs/" + encodeURIComponent(st.runId)).then(function(rb){
          if(rb.ok && rb.data.draft){ st.draft = rb.data.draft; st.draftVersion = rb.data.draftVersion; st.note = "草案版本变了，已读回最新版本 v" + st.draftVersion + "，请再确认一次"; }
          else { st.note = "没成功：" + apiErr(r) + "（可重试）"; }
          renderPlanCard(st);
        });
      }
      st.note = "没成功：" + apiErr(r) + "。没有建任务，也没有取消，可重试。"; renderPlanCard(st);
    });
  }
  /* 刷新恢复：最近一份未确认的草案（24 小时内）读回到对话里，不重复执行 */
  function recoverOpenRun(){
    apiSend("GET", "/api/tomorrow/runs?limit=5").then(function(r){
      if(!r.ok || !Array.isArray(r.data.items)){ return; }
      var open = r.data.items.filter(function(x){ return ["previewing","awaiting_confirm"].indexOf(x.status) >= 0 && x.draftVersion > 0 && (Date.now() - Date.parse(x.createdAt)) < 864e5; })[0];
      if(!open || S.recoveredRun === open.id){ return; }
      return apiSend("GET", "/api/tomorrow/runs/" + encodeURIComponent(open.id)).then(function(rb){
        if(!rb.ok || !rb.data.draft){ return; }
        S.recoveredRun = open.id; save();
        showPlan({ runId: open.id, draft: rb.data.draft, draftVersion: rb.data.draftVersion }, "上次整理的草案还没确认，读回来了：确认就建任务，不用就点「不用了」。");
      });
    });
  }
  function serverCreateTask(title){
    apiSend("POST", "/api/tomorrow/plan", { text: title, operationId: "plan-" + uuid() }).then(function(r){
      if(!r.ok || !r.data.draft){ showToast("没建成：" + apiErr(r)); return; }
      return apiSend("POST", "/api/tomorrow/plan/confirm", { runId: r.data.runId, decision:"approved", draftVersion: r.data.draftVersion }).then(function(c){
        if(!c.ok){ showToast("没建成：" + apiErr(c)); return; }
        showToast("已建成任务，在任务页能看到"); logActivity("任务 · 新建「" + title + "」"); refreshMain(["page-tasks","page-today"]);
      });
    });
  }

  /* ---------- 写路径：卡片 / 任务 / 记忆 / 禁忌 / 偏好 / 关系 ---------- */
  function afterWrite(r, okMsg, pages){
    if(!r.ok){ showToast("没改成：" + apiErr(r) + "（什么都没变）"); return false; }
    if(okMsg){ showToast(okMsg); }
    refreshMain(pages || ["page-today","page-tasks"]); return true;
  }
  function remoteCardAct(c, act){
    var id = encodeURIComponent(c.taskId || c.id), p;
    if(act === "done"){ p = apiSend("POST", "/api/tomorrow/tasks/" + id, { action:"complete" }).then(function(r){ afterWrite(r, "已标记完成，任务页同步更新了"); }); }
    else if(act === "later"){ p = apiSend("POST", "/api/tomorrow/tasks/" + id, { action:"defer" }).then(function(r){ afterWrite(r, "已延后——存着，不丢；随时可提前"); }); }
    else if(act === "wake"){
      p = (c.disposition === "deferred"
        ? apiSend("POST", "/api/tomorrow/tasks/" + id, { action:"restore" })
        : apiSend("POST", "/api/tomorrow/tasks/" + id + "/state", { state:"pending" })).then(function(r){ afterWrite(r, "已提前到现在"); });
    }
    else if(act === "mute"){ p = apiSend("POST", "/api/tomorrow/tasks/" + id + "/state", { state:"muted" }).then(function(r){ afterWrite(r, "已记为不再提醒，可在记忆页禁忌区恢复", ["page-today","page-tasks","page-memory"]); }); }
    return p;
  }
  function remoteCardFeedback(c, v){
    var kind = v === "不感兴趣" ? "not_interested" : "dismiss";
    if(S.feedback[c.id] === v){
      var rec = (c.feedbackItems || []).filter(function(f){ return f.kind === kind; })[0];
      if(!rec){ delete S.feedback[c.id]; save(); renderTodayCards(); return; }
      return apiSend("DELETE", "/api/tomorrow/feedback/" + encodeURIComponent(rec.id)).then(function(r){ if(afterWrite(r, "已撤回反馈", ["page-today"])){ delete S.feedback[c.id]; } });
    }
    return apiSend("POST", "/api/tomorrow/feedback", { taskId: c.taskId || c.id, kind: kind }).then(function(r){
      afterWrite(r, "已记下你的反馈：" + v + (kind === "not_interested" ? "（同主题会降为简洁形态，可撤回）" : "（这张降为不给，可撤回）"), ["page-today"]);
    });
  }
  function remoteTaskAct(task, a){
    var map = { done:"complete", later:"defer", restore:"restore" };
    if(!map[a]){ return; }
    apiSend("POST", "/api/tomorrow/tasks/" + encodeURIComponent(task.id), { action: map[a] }).then(function(r){
      if(afterWrite(r, a === "done" ? "已标记完成" : a === "later" ? "已延后——存着，不丢" : "已恢复到待处置")){ closeDetail(); }
    });
  }
  function remoteAddFact(text, source){
    return apiSend("POST", "/api/tomorrow/memory", { text: text, scope:"global", source: source }).then(function(r){
      if(afterWrite(r, "已记进事实记忆，标了来源和版本", ["page-memory"])){ logActivity("记忆 · 记下一条事实"); }
    });
  }
  function remoteFixFact(f, v){
    return apiSend("PATCH", "/api/tomorrow/memory/" + encodeURIComponent(f.id), { text: v, scope: f.scope || "global", version: f.version, source: "更正 · " + (f.source || "") }).then(function(r){
      if(r.status === 409){ showToast("这条在别处改过了，已读回最新版本，请再改一次"); refreshMain(["page-memory"]); return; }
      afterWrite(r, "已更正，现在是 v" + ((r.data && r.data.fact && r.data.fact.version) || (f.version + 1)), ["page-memory"]);
    });
  }
  function remoteFactToTaboo(f){
    /* 记忆不删除：事实标为 taboo（负向记忆）+ 建同主题屏蔽规则（让判断链真的不再提）；两步都可恢复 */
    return apiSend("PATCH", "/api/tomorrow/memory/" + encodeURIComponent(f.id), { text: f.text, scope: f.scope || "global", version: f.version, type:"taboo", source: f.source || null }).then(function(r){
      if(!r.ok){ afterWrite(r); return; }
      return apiSend("POST", "/api/tomorrow/taboos", { text: f.text, source:"你从事实记忆移入" }).then(function(t){
        afterWrite(t, "已移入禁忌：不再提醒，但没有删除", ["page-memory","page-today"]);
      });
    });
  }
  function remoteRestoreTaboo(id){
    var tb = S.taboos.filter(function(x){ return x.id === id; })[0];
    return apiSend("DELETE", "/api/tomorrow/taboos?id=" + encodeURIComponent(id)).then(function(r){
      if(!afterWrite(r, "已恢复提醒", ["page-memory","page-today","page-tasks"])){ return; }
      var fact = tb && (S.tabooFacts || []).filter(function(x){ return x.text === tb.text; })[0];
      if(fact){ apiSend("PATCH", "/api/tomorrow/memory/" + encodeURIComponent(fact.id), { text: fact.text, scope: fact.scope || "global", version: fact.version, type:"fact", source: fact.source || null }).then(function(){ refreshMain(["page-memory"]); }); }
    });
  }
  /* 偏好：四个开关 ↔ 后端显式偏好（文本）。规则版 feed 目前只用到含「简洁」的那条，其余如实说明 */
  var PREF_TEXT = { quietNight:"晚上 10 点后不推新卡（急事除外）", defer9:"明天的事明天 9 点再推", brief3:"简报简洁：不超过 3 句", askFirst:"没把握的事先问我再发" };
  function syncPrefsFromServer(){
    return apiSend("GET", "/api/tomorrow/preferences").then(function(r){
      if(!r.ok || !Array.isArray(r.data.items)){ return; }
      S.prefIds = {};
      Object.keys(PREF_TEXT).forEach(function(k){
        var hit = r.data.items.filter(function(p){ return p.text === PREF_TEXT[k]; })[0];
        S.prefs[k] = !!hit; if(hit){ S.prefIds[k] = hit.id; }
      });
      save(); renderPrefs();
    });
  }
  function remoteTogglePref(d){
    var on = !S.prefs[d.key]; S.prefIds = S.prefIds || {};
    var req = on ? apiSend("POST", "/api/tomorrow/preferences", { text: PREF_TEXT[d.key] })
      : (S.prefIds[d.key] ? apiSend("DELETE", "/api/tomorrow/preferences/" + encodeURIComponent(S.prefIds[d.key])) : Promise.resolve({ ok:true, status:200, data:{} }));
    req.then(function(r){
      if(!r.ok){ showToast("没存上：" + apiErr(r) + "（开关没变）"); return; }
      S.prefs[d.key] = on;
      if(on && r.data.preference){ S.prefIds[d.key] = r.data.preference.id; } else if(!on){ delete S.prefIds[d.key]; }
      save(); renderPrefs(); renderToday();
      showToast("「" + d.label + "」已" + (on ? "打开" : "关闭") + (d.key === "brief3" ? "，明天页的判断跟着变了" : "，已存到你的偏好（规则版判断目前只用到「简洁」这一条）"));
      refreshMain(["page-today"]);
    });
  }
  function relKind(role, fallback){
    var m = { "事实":"fact", "意图":"intent", "动态":"dynamic", fact:"fact", intent:"intent", dynamic:"dynamic" };
    return m[role] || fallback;
  }
  function remoteRelEdit(p, nm, role, tier, sec){
    var old = p.edge, next = { from: old.from, to: nm, kind: relKind(role, old.kind), depth: TIER_DEPTH[tier] || old.depth, strength: old.strength || 1 };
    if(next.to === old.to && next.kind === old.kind && next.depth === old.depth){ showToast("没有改动"); return; }
    apiSend("POST", "/api/tomorrow/relations", next).then(function(r){
      if(!r.ok){ afterWrite(r); return; }
      return apiSend("DELETE", "/api/tomorrow/relations", { from: old.from, to: old.to, kind: old.kind, depth: old.depth }).then(function(d){
        afterWrite(d, "已保存，关系同步到后端了", ["page-relations"]); if(sec){ sec.hidden = true; }
      });
    });
  }
  function remoteRelDelete(p, sec){
    apiSend("DELETE", "/api/tomorrow/relations", { from: p.edge.from, to: p.edge.to, kind: p.edge.kind, depth: p.edge.depth }).then(function(r){
      if(afterWrite(r, "已从关系里移除「" + p.name + "」", ["page-relations"]) && sec){ sec.hidden = true; }
    });
  }
  function remoteRelNote(p, v){
    apiSend("POST", "/api/tomorrow/relations", { from: p.edge.from, to: p.edge.to, kind: p.edge.kind, depth: p.edge.depth }).then(function(r){
      if(afterWrite(r, "已记一笔：最近互动更新了（后端记次数和时间；备注文字只在本机）", ["page-relations"])){
        p.last = "刚刚 · " + v; save(); var sec = $("#page-rel-detail"); if(sec){ sec.hidden = true; }
      }
    });
  }

  /* ---------- 语音：16k PCM 录音 → 后端 ASR；文字 → 后端 TTS 朗读（用户在场时才调用） ---------- */
  function pcmRecorder(opts){
    opts = opts || {};
    var stream = null, ctx = null, src = null, proc = null, chunks = [], rate = 48000, heard = false, silentMs = 0, startedAt = 0, stopped = false;
    return {
      start: function(){
        if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){ return Promise.reject(new Error("这台设备的浏览器不支持录音")); }
        return navigator.mediaDevices.getUserMedia({ audio:{ channelCount:1, echoCancellation:true, noiseSuppression:true } }).then(function(s){
          stream = s;
          var AC = window.AudioContext || window.webkitAudioContext;
          ctx = new AC(); rate = ctx.sampleRate;
          src = ctx.createMediaStreamSource(s); proc = ctx.createScriptProcessor(4096, 1, 1);
          startedAt = Date.now();
          proc.onaudioprocess = function(e){
            if(stopped){ return; }
            var d = e.inputBuffer.getChannelData(0); chunks.push(new Float32Array(d));
            var sum = 0, n = 0; for(var i = 0; i < d.length; i += 4){ sum += d[i] * d[i]; n++; }
            var rms = Math.sqrt(sum / n), ms = d.length / rate * 1000;
            if(rms > 0.02){ heard = true; silentMs = 0; } else if(heard){ silentMs += ms; }
            if(opts.onAuto && ((heard && silentMs >= (opts.silenceMs || 650)) || Date.now() - startedAt >= 29000)){ var f = opts.onAuto; opts.onAuto = null; setTimeout(f, 0); }
          };
          src.connect(proc); proc.connect(ctx.destination);
        });
      },
      stop: function(){
        stopped = true;
        try { if(proc){ proc.disconnect(); } if(src){ src.disconnect(); } } catch(e){}
        if(stream){ stream.getTracks().forEach(function(t){ t.stop(); }); }
        var p = ctx ? ctx.close().catch(function(){}) : Promise.resolve();
        return p.then(function(){ return toPcm16k(chunks, rate); });
      }
    };
  }
  function toPcm16k(chunks, rate){
    var len = 0; chunks.forEach(function(c){ len += c.length; });
    var all = new Float32Array(len), o = 0; chunks.forEach(function(c){ all.set(c, o); o += c.length; });
    var ratio = rate / 16000, n = Math.floor(len / ratio), out = new Int16Array(n);
    for(var i = 0; i < n; i++){
      var s0 = Math.floor(i * ratio), e0 = Math.min(len, Math.floor((i + 1) * ratio)), acc = 0, k = 0;
      for(var j = s0; j < e0; j++){ acc += all[j]; k++; }
      var v = Math.max(-1, Math.min(1, k ? acc / k : 0));
      out[i] = v < 0 ? v * 0x8000 : v * 0x7FFF;
    }
    return out.buffer;
  }
  function asrSend(buf){
    if(!buf || buf.byteLength < 3200){ return Promise.resolve({ ok:false, status:0, message:"录音太短，没听到内容" }); }
    return apiSessionToken().then(function(tk){
      var h = { "Content-Type":"audio/pcm" }; if(tk){ h["x-p5-session"] = tk; }
      return fetch(TomorrowAPI.base() + "/api/tomorrow/voice/asr", { method:"POST", headers: h, body: buf });
    }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if(r.ok && j.ok && j.text){ return { ok:true, text: j.text }; }
        return { ok:false, status: r.status, code: j.code || "", message: j.message || ("识别失败（" + r.status + "）") };
      });
    }).catch(function(){ return { ok:false, status:0, message:"网络不通" }; });
  }
  var ttsAudio = null, ttsWarned = false;
  function speakText(text){
    if(!apiOn() || !text){ return Promise.resolve(false); }
    return apiStream("POST", "/api/tomorrow/voice/tts", { text: String(text).slice(0, 2000) }).then(function(resp){
      var ct = resp.headers.get("content-type") || "";
      if(!resp.ok || ct.indexOf("audio/") !== 0){
        return resp.json().catch(function(){ return {}; }).then(function(j){
          if(!ttsWarned){ ttsWarned = true; showToast("朗读没开：" + (j.message || ("服务返回 " + resp.status)) + "，只显示文字"); }
          return false;
        });
      }
      return resp.blob().then(function(bl){
        return new Promise(function(res){
          var url = URL.createObjectURL(bl), a = new Audio(url); ttsAudio = a;
          a.onended = a.onerror = a.onpause = function(){ URL.revokeObjectURL(url); if(ttsAudio === a){ ttsAudio = null; } res(true); };
          a.play().catch(function(){ res(false); });
        });
      });
    }).catch(function(){ return false; });
  }
  /* ================= /C1 ================= */

  save();
  renderAll();
  flushFeedback(); /* 打开页面先补发一次队列里积压的反馈（没填接口地址时自动跳过） */
  if(apiOn()){ syncPrefsFromServer(); setTimeout(recoverOpenRun, 800); }
  if(S.onboarded){
    onboarding.hidden = true;
    obDone = true;
    setAvatarState("idle"); setStatus(STATUS_IDLE);
  } else {
    obStart();
  }

/* ============ N6：批2 画像页 + 批3 八模块界面（移植自旧 UI B2F/B3，数据走 TomorrowAPI） ============ */
(function () {
  'use strict';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]; }); };
  var MISS = '接口暂时读不到 · 显示的是本机数据';
  var MISS_HTML = '<p class="empty-note">' + MISS + '</p>';
  function apiGet(path) { return window.TomorrowAPI && TomorrowAPI.get ? TomorrowAPI.get(path) : Promise.resolve(null); }
  function card(h3, bodyId) {
    return '<div class="card"><h3 style="font-size:var(--text-base);margin:0 0 8px">' + esc(h3) + '</h3><div id="' + bodyId + '"></div></div>';
  }
  function mountBefore(anchorId, html) {
    var a = document.getElementById(anchorId);
    if (!a) return null;
    var wrap = document.createElement('div');
    wrap.innerHTML = html;
    a.parentNode.insertBefore(wrap.firstChild, a);
    return wrap;
  }
  function ensure(id, html) {
    if (document.getElementById(id)) return document.getElementById(id);
    var d = document.createElement('div');
    d.innerHTML = html;
    var first = d.firstElementChild;
    document.getElementById('appBody' + '') || document.body.appendChild(first);
    return first;
  }

  /* ---- ① 画像页（批2 模块5）：page-profile 子页 ---- */
  var PROFILE_SECTION = null;
  function ensureProfilePage() {
    if (document.getElementById('page-profile')) return;
    var sec = document.createElement('section');
    sec.className = 'subpage';
    sec.id = 'page-profile';
    sec.hidden = true;
    sec.setAttribute('aria-label', '画像');
    sec.innerHTML = '<div class="backbar"><button class="back-btn" type="button" data-subclose="profile" aria-label="返回">‹</button><span class="title">我的画像</span></div>' +
      '<div class="card"><p style="margin:0;font-size:15px;line-height:1.6">画像只从你确认过的事和真实记录里来，不编。称呼、身份、维度、记忆攒起来之后，这里会一层一层长出来；推断出来的会标「推断」，不对就点「改」。</p></div>' +
      '<div id="profileList"></div>' +
      '<h3 class="tier-lab">四我卡位</h3><div class="card"><div id="fourSelfList"></div></div>' +
      '<h3 class="tier-lab">权力-鼓励-压力</h3><div class="card"><div id="powerGrid"></div><p class="small" id="powerNote" style="margin-top:10px">点一个格子，看它是什么意思。</p></div>';
    var minePage = document.getElementById('page-mine');
    if (minePage && minePage.parentNode) { minePage.parentNode.insertBefore(sec, minePage.nextSibling); }
    else { document.body.appendChild(sec); }
    PROFILE_SECTION = sec;
  }
  var SCENE_ZH = { work: '工作', commute: '通勤', rest: '休息' };
  function profGoto(key, layer) {
    function gotoMemory(sel) {
      var m = document.querySelector('[data-goto="memory"]');
      if (m) { m.click(); setTimeout(function () { var t = document.querySelector(sel); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 450); return true; }
      return false;
    }
    if (key === 'tabooCount' || key === 'taboos') { if (gotoMemory('#tabooList')) return; }
    if (typeof key === 'string' && key.indexOf('pref-') === 0 || key === 'prefs') { if (gotoMemory('#prefList')) return; }
    if (key === 'relations') { var r = document.querySelector('[data-goto="relations"], [data-sub="relations"]'); if (r) { r.click(); return; } }
    if (layer === 'identity') { var p = document.querySelector('[data-goto="mine"]'); if (p) { p.click(); } return; }
    if (window.showToast) showToast('这块源头还没接入，改不了——值保持原样，不编。');
  }
  function renderProfile() {
    var box = document.getElementById('profileList');
    if (!box) return;
    apiGet('/api/tomorrow/profile').then(function (p) {
      if (p && Array.isArray(p.layers) && p.layers.length) {
        var html = '';
        p.layers.forEach(function (ly) {
          html += '<div class="card"><h3 class="tier-lab" style="margin-top:0">' + esc(ly.name || '') + '</h3>';
          (Array.isArray(ly.values) ? ly.values : []).forEach(function (v) {
            var srcTag = v.source || (v.inferred ? '推断' : '');
            var val = (v.value === null || v.value === undefined || v.value === '') ? '未设置' : v.value;
            html += '<div class="dim-row"><span class="tx"><b>' + esc(v.label || v.key || '') +
              (srcTag ? '<span class="dim-src">' + esc(srcTag) + '</span>' : '') +
              '</b><span class="val">' + esc(val) + '</span></span>' +
              '<button class="dim-edit" type="button" data-prof-key="' + esc(v.key || '') + '" data-prof-layer="' + esc(ly.key || '') + '">改</button></div>';
          });
          html += '</div>';
        });
        box.innerHTML = html;
        box.querySelectorAll('.dim-edit').forEach(function (btn) {
          btn.addEventListener('click', function () { profGoto(btn.getAttribute('data-prof-key'), btn.getAttribute('data-prof-layer')); });
        });
        return;
      }
      box.innerHTML = MISS_HTML;
    });
  }
  /* ---- ② 批3 八模块 ---- */
  function renderSignals() {
    var box = document.getElementById('signalList');
    if (!box) return;
    apiGet('/api/tomorrow/signals').then(function (d) {
      if (!d || !Array.isArray(d.items)) { box.innerHTML = MISS_HTML; return; }
      if (!d.items.length) {
        box.innerHTML = '<p class="empty-note">还没有接信号。接上日程、天气、消息这些数据源之后，这里会列出它们最后一次上报的时间；判断读的就是这份名单。</p>';
        return;
      }
      box.innerHTML = d.items.map(function (s) {
        return '<div class="mem-item" role="button" tabindex="0"><p class="txt">' + esc(s.name) + ' <span class="tag ' + (s.fresh ? 'tag-ok' : 'tag-warn') + '">' + (s.fresh ? '新鲜' : '已过期') + '</span></p>' +
          '<p class="src">来源：' + esc(s.source || '未记录') + ' · 上次上报：' + esc(s.at || '—') + '</p>' +
          (s.last ? '<p class="cap" hidden>最后一次内容：' + esc(s.last) + '</p>' : '') + '</div>';
      }).join('');
      box.querySelectorAll('.mem-item').forEach(function (row) {
        row.addEventListener('click', function () {
          row.classList.toggle('open');
          var cap = row.querySelector('.cap');
          if (cap) cap.hidden = !row.classList.contains('open');
        });
      });
    });
  }
  function renderExtract() {
    var box = document.getElementById('extractList'), empty = document.getElementById('extractEmpty');
    if (!box) return;
    apiGet('/api/tomorrow/extract').then(function (d) {
      if (!d || !Array.isArray(d.items)) { box.innerHTML = MISS_HTML; if (empty) empty.hidden = true; return; }
      box.innerHTML = d.items.map(function (c) {
        return '<div class="mem-item"><p class="txt">' + esc(c.text) + '</p><p class="src">来源：' + esc(c.source || '未记录') + '</p>' +
          '<div class="row"><button class="btn btn-primary" type="button">确认，进记忆</button><button class="btn btn-quiet" type="button">不对</button></div></div>';
      }).join('');
      if (empty) empty.hidden = d.items.length > 0;
    });
  }
  var BRIEF = null;
  function renderBrief() {
    var text = document.getElementById('briefText');
    if (!text) return;
    apiGet('/api/tomorrow/brief-ladder').then(function (d) {
      if (!d || !d.muse || typeof d.muse.grades !== 'object') { text.innerHTML = '<span style="color:var(--color-ink-3);font-size:13px">' + MISS + '</span>'; return; }
      BRIEF = d.muse;
      var grade = (function () { try { return localStorage.getItem('tm-brief-len') || null; } catch (e) { return null; } })() || BRIEF.grade || 'm';
      text.textContent = BRIEF.grades[grade] || BRIEF.text || '';
      var chips = document.getElementById('briefLenChips');
      if (chips) { var all = chips.querySelectorAll('.av-chip'); for (var i = 0; i < all.length; i++) all[i].classList.toggle('on', all[i].getAttribute('data-brief-len') === grade); }
    });
  }
  function renderFourSelf() {
    var box = document.getElementById('fourSelfList');
    if (!box) return;
    apiGet('/api/tomorrow/four-self').then(function (d) {
      if (!d) { box.innerHTML = MISS_HTML; return; }
      var selves = (d.muse && Array.isArray(d.muse.selves)) ? d.muse.selves : [];
      if (!selves.length) {
        box.innerHTML = '<p class="empty-note">四我还没卡位。等我从你的对话和安排里看出你在不同场合是哪个「我」在做主，这里会列出来；现在是哪个我在场，由当下的场合决定。</p>';
        return;
      }
      box.innerHTML = selves.map(function (s) {
        return '<div class="dim-row"><span class="tx"><b>' + esc(s.name) + (s.active ? '<span class="dim-src">在场</span>' : '') + '</b>' +
          '<span class="val">' + esc((s.scenes || []).join(' · ') || '—') + '</span></span></div>';
      }).join('');
    });
  }
  function renderPower() {
    var box = document.getElementById('powerGrid'), note = document.getElementById('powerNote');
    if (!box) return;
    apiGet('/api/tomorrow/power-pressure').then(function (d) {
      if (!d) { box.innerHTML = MISS_HTML; return; }
      var cells = (d.muse && Array.isArray(d.muse.cells)) ? d.muse.cells : [];
      if (!cells.length) {
        box.innerHTML = '<p class="empty-note">还没定格。等我从你和我的互动里看出我现在该多主动、多鼓励、多施压，这里会亮出当前那一格。</p>';
        return;
      }
      box.innerHTML = '<div class="pp-grid">' + cells.map(function (c) {
        return '<button class="pp-cell' + (c.active ? ' on' : '') + '" type="button" data-cell-note="' + esc(c.note || '') + '"><b>' + esc(c.label) + '</b>' + (c.active ? '<span>当前姿态</span>' : '') + '</button>';
      }).join('') + '</div>';
      box.querySelectorAll('.pp-cell').forEach(function (btn) {
        btn.addEventListener('click', function () { if (note) note.textContent = btn.getAttribute('data-cell-note') || '这一格的意思还没有说明。'; });
      });
    });
  }
  function renderGrowth() {
    var text = document.getElementById('growthText'), list = document.getElementById('growthList');
    if (!text || !list) return;
    apiGet('/api/tomorrow/growth').then(function (d) {
      if (!d) { text.textContent = MISS; list.innerHTML = ''; return; }
      var m = d.muse || {};
      if (!(m.graduated || []).length && !(m.stepped || []).length) {
        text.textContent = '还没有成长的记录。照见攒出发现、你走过最小一步、某一类毕业之后，这里会写你长成了什么样；不记分数、不排进度。';
        list.innerHTML = '';
        return;
      }
      text.textContent = m.text || '';
      list.innerHTML = (m.graduated || []).map(function (g) { return '<div class="dim-row"><span class="tx"><b>' + esc(g) + ' <span class="tag tag-ok">已毕业</span></b></span></div>'; }).join('') +
        (m.stepped || []).map(function (s) { return '<div class="dim-row"><span class="tx"><b>' + esc(s) + ' <span class="tag tag-brief">已走最小一步</span></b></span></div>'; }).join('');
    });
  }
  function renderQuota() {
    var text = document.getElementById('quotaText');
    if (!text) return;
    apiGet('/api/tomorrow/quota').then(function (d) {
      if (!d) { text.textContent = MISS; return; }
      text.textContent = d.note || '正常：该附和就附和，该问就问。';
    });
  }
  var N6_FACTS = null;
  function n6LoadFacts() {
    if (N6_FACTS) return Promise.resolve(N6_FACTS);
    return apiGet('/api/tomorrow/memory?scope=global').then(function (d) {
      var arr = (d && d.ok && Array.isArray(d.items)) ? d.items : [];
      N6_FACTS = {};
      arr.forEach(function (f) { N6_FACTS[String(f.text || '').trim()] = { id: f.factId, version: Number(f.version) || 1 }; });
      return N6_FACTS;
    });
  }
  function attachRefreshButtons() {
    var list = document.getElementById('factList');
    if (!list) return;
    var rows = list.querySelectorAll('.mem-item');
    if (!rows.length) return;
    n6LoadFacts().then(function () {
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (row.getAttribute('data-n6-refresh')) continue;
        var txtEl = row.querySelector('.txt');
        var raw = txtEl ? txtEl.textContent : '';
        var text = raw.replace(/用户声明 · 未核实/g, '').replace(/[‹›\s]+$/, '').trim();
        var rec = N6_FACTS && N6_FACTS[text];
        var capEl = row.querySelector('.cap');
        var capVer = 0;
        if (capEl) { var m = /版本 v(\d+)/.exec(capEl.textContent || ''); if (m) capVer = Number(m[1]); }
        var fid = rec ? rec.id : null;
        var ver = rec ? rec.version : capVer;
        var rowEl = row.querySelector('.row');
        if (!fid || !ver || !rowEl) continue;
        row.setAttribute('data-n6-refresh', '1');
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-quiet';
        btn.textContent = '刷新';
        btn.addEventListener('click', (function (fid2, row2, ver2) {
          return function () {
            var self = this, was = self.textContent;
            self.disabled = true; self.textContent = '正在核对…';
            var done = function () { self.disabled = false; self.textContent = was; };
            if (!window.TomorrowAPI) { done(); return; }
            TomorrowAPI.post('/api/tomorrow/memory/' + encodeURIComponent(fid2) + '/refresh', { version: ver2, evidence: '手动核对' }).then(function (out) {
              if (!out) { if (window.showToast) showToast('没核对上，稍后再试（事实不动）'); done(); return; }
              var src = (out.fact && out.fact.source) || '刷新 · 核对';
              var ps = row2.querySelectorAll('p');
              for (var pi = 0; pi < ps.length; pi++) {
                if (ps[pi].textContent.indexOf('来源') === 0) { ps[pi].textContent = src + ' · 上次核对：刚刚'; break; }
              }
              if (window.showToast) showToast(out.changed ? '已更新' : '还是对的（规则版：无模型重推，仅核对）');
              done();
            });
          };
        })(fid, row, ver));
        rowEl.appendChild(btn);
      }
    });
  }
  var factObs = document.getElementById('factList') ? new MutationObserver(function () { attachRefreshButtons(); }) : null;
  if (factObs) factObs.observe(document.getElementById('factList'), { childList: true, subtree: false });

  /* ---- 锚点落位 + 入口 ---- */
  function mountAll() {
    if (!document.getElementById('signalList')) {
      var sig = document.createElement('div');
      sig.innerHTML = '<h3 class="tier-lab">信号 · 判断读的输入</h3>' + card('', 'signalList');
      var atlasAnchor = document.getElementById('atlasList');
      if (atlasAnchor) { atlasAnchor.parentNode.insertBefore(sig.firstChild, atlasAnchor.parentNode.firstChild); var sc = atlasAnchor.closest('.card'); if (sc) sc.parentNode.insertBefore(sig.lastChild, sc); }
    }
    if (!document.getElementById('extractList')) {
      var ex = document.createElement('div');
      ex.innerHTML = '<div class="card" style="margin-bottom:14px"><h3 style="font-size:var(--text-base);margin-bottom:4px">自动抽取 · 待确认</h3><div id="extractList"></div><p class="small" id="extractEmpty" hidden style="margin-top:10px">还没有自动抽取到的内容。聊着聊着，我会把值得记住的抽出来放这里，你点一下确认才进记忆；不对就点「不对」，不进记忆。</p></div>';
      var fAnchor = document.getElementById('factList');
      if (fAnchor) { var fc = fAnchor.closest('.card'); if (fc) fc.parentNode.insertBefore(ex.firstChild, fc); }
    }
    if (!document.getElementById('briefCard')) {
      var bc = document.createElement('article');
      bc.className = 'card';
      bc.id = 'briefCard';
      bc.style.margin = '0 0 14px';
      bc.innerHTML = '<div class="top"><span class="tag tag-brief">简洁形态 · 简报</span><span class="time">今天</span></div><h3>今日简报</h3>' +
        '<div class="av-chips" role="group" aria-label="简报长度" id="briefLenChips">' +
        '<button class="av-chip" type="button" data-brief-len="s">一句话</button><button class="av-chip on" type="button" data-brief-len="m">三句</button><button class="av-chip" type="button" data-brief-len="l">展开</button></div>' +
        '<p id="briefText" style="font-size:17px;line-height:1.6;margin:8px 0 0"></p>';
      var tAnchor = document.getElementById('todayCards');
      if (tAnchor) tAnchor.parentNode.insertBefore(bc, tAnchor);
    }
    if (!document.getElementById('growthText')) {
      var g = document.createElement('div');
      g.innerHTML = '<h3 style="font-size:var(--text-base);margin:18px 0 8px">成长</h3><div class="card"><p id="growthText" style="margin:0;font-size:15px;line-height:1.6"></p><div id="growthList" style="margin-top:6px"></div></div>';
      var iAnchor = document.getElementById('insightList');
      if (iAnchor) { var ic = iAnchor.closest('.card') || iAnchor; ic.parentNode.appendChild(g.firstChild); ic.parentNode.appendChild(g.lastChild); }
    }
    if (!document.getElementById('quotaText')) {
      var q = document.createElement('div');
      q.innerHTML = '<h2 class="sec-title">提问节奏</h2><div class="card"><p id="quotaText" style="margin:0;font-size:15px;line-height:1.6"></p><p class="small" id="quotaNote" style="margin-top:6px">迎合有个配额：附和多了，Tomorrow 会先问一句、再说真话——迎合不附和。配额用完不是惩罚，是提醒我该认真问你了。</p></div>';
      var pAnchor = document.getElementById('minePrefList') || document.getElementById('notifyCard');
      if (pAnchor) { var pc = pAnchor.closest('.card') || pAnchor; pc.parentNode.insertBefore(q.firstChild, pc); pc.parentNode.insertBefore(q.lastChild, pc); }
    }
    ensureProfilePage();
    /* 我的页入口：我的画像 */
    if (!document.querySelector('[data-sub="profile"]')) {
      var mineEntry = document.createElement('button');
      mineEntry.type = 'button';
      mineEntry.className = 'mine-row';
      mineEntry.setAttribute('data-sub', 'profile');
      mineEntry.innerHTML = '<span class="t"><b>我的画像 · 四层推断</b><span class="sub">从你的资料、维度和记录里长出来的画像，推断的会标出来</span></span><svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>';
      var entryAnchor = document.querySelector('.mine-row[data-sub]');
      if (entryAnchor && entryAnchor.parentNode) entryAnchor.parentNode.insertBefore(mineEntry, entryAnchor);
    }
    renderSignals(); renderExtract(); renderBrief(); renderFourSelf(); renderPower(); renderGrowth(); renderQuota(); renderProfile();
    setTimeout(attachRefreshButtons, 800); /* 主 IIFE 启动渲染已就绪的事实行直接补按钮 */
  }
  function openProfile() {
    ensureProfilePage();
    PROFILE_SECTION.hidden = false;
    renderProfile(); renderFourSelf(); renderPower();
    window.scrollTo(0, 0);
  }
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    if (t.getAttribute && t.getAttribute('data-sub') === 'profile') { openProfile(); return; }
    if (t.getAttribute && t.getAttribute('data-subclose') === 'profile') { if (PROFILE_SECTION) PROFILE_SECTION.hidden = true; return; }
    var bp = t.closest ? t.closest('#briefLenChips [data-brief-len]') : null;
    if (bp && BRIEF) {
      var g = bp.getAttribute('data-brief-len');
      try { localStorage.setItem('tm-brief-len', g); } catch (e2) {}
      var tx = document.getElementById('briefText');
      if (tx) tx.textContent = BRIEF.grades[g] || '';
      var chips = document.getElementById('briefLenChips');
      if (chips) { var all = chips.querySelectorAll('.av-chip'); for (var i = 0; i < all.length; i++) all[i].classList.toggle('on', all[i] === bp); }
    }
  });
  mountAll();
})();
