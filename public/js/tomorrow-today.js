/* ============================================================================
   Tomorrow H5 · tomorrow-today —— 明天页/今天卡片：布局建议、主动开口、容量、批次流、B2 双模式卡
   由 public/tomorrow.html 的原内联主脚本按顶层语句边界切出（源行 3697-4903，行序与词法保持原样）。
   依赖 core；启动在最后一个文件，渲染函数可在加载后调用。
   ============================================================================ */
"use strict";
  /* ================= 明天页 ================= */
  /* A5/G8：全页业务日统一 Asia/Shanghai（UTC+8，无夏令时）；不随设备本地时区漂移。
     服务端 /api/tomorrow/brief 也按同一业务日给卡片数/首卡/待处置与 asOf。 */
  function bizNow(){ return new Date(Date.now() + 8 * 3600000); }
  function bizDateKey(){ var d = bizNow(); return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0"); }
  function greetingWord(){
    var h = bizNow().getUTCHours();
    return h < 6 ? "夜深了" : (h < 11 ? "早上好" : (h < 14 ? "中午好" : (h < 18 ? "下午好" : "晚上好")));
  }
  /* ---------- 布局建议区（消费 /api/tomorrow/layout 的 modelSuggestions；失败/为空不显示，不打扰） ---------- */
  var layoutSuggestionsDone = false;
  function layoutAdoptedKey(){
    var owner = "";
    try { owner = document.documentElement.dataset.authOwner || (typeof TM_OWNER !== "undefined" ? TM_OWNER : "") || localStorage.getItem("tm-owner") || "local"; } catch(e){ owner = "local"; }
    return "tm-layout-adopted." + owner;
  }
  function renderLayoutSuggestions(){
    if(layoutSuggestionsDone || !apiOn()){ return; }
    layoutSuggestionsDone = true;
    if($("#layoutSuggestionCard")){ return; }
    try { if(localStorage.getItem(layoutAdoptedKey())){ return; } } catch(e){}
    TomorrowAPI.get("/api/tomorrow/layout").then(function(d){
      if(!d || !Array.isArray(d.modelSuggestions) || !d.modelSuggestions.length){ return; }
      var page = $("#page-today"); if(!page){ return; }
      var AREA_MAP = { "tab-order":"标签顺序", "visibility":"显示隐藏", "emphasis":"强调" };
      var card = document.createElement("div");
      card.id = "layoutSuggestionCard";
      card.className = "card rise";
      card.style.gridColumn = "1/-1";
      var rows = d.modelSuggestions.map(function(s){
        return '<div style="display:flex;gap:8px;align-items:flex-start;margin:0 0 8px">' +
          '<span class="tag tag-brief" style="flex:none">' + esc(AREA_MAP[s.area] || s.area || "布局") + '</span>' +
          '<div style="flex:1;min-width:0"><b>' + esc(s.change || "") + '</b>' +
          (s.reason ? '<p class="small" style="margin:2px 0 0">' + esc(s.reason) + '</p>' : "") + '</div></div>';
      }).join("");
      card.innerHTML = '<div class="top" style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px">' +
        '<span class="tag tag-brief">模型建议</span><span class="time">布局</span></div>' +
        '<h3 style="font-size:var(--text-lg)">布局建议</h3>' + rows +
        '<div class="card-actions" style="margin-top:8px"><button class="btn btn-primary" type="button" id="layoutAdoptBtn">知道了，不再提示</button></div>';
      var hero = page.querySelector(".hero");
      if(hero && hero.nextSibling){ page.insertBefore(card, hero.nextSibling); }
      else { page.insertBefore(card, page.firstChild); }
      var btn = $("#layoutAdoptBtn");
      if(btn){ btn.addEventListener("click", function(){
        try { localStorage.setItem(layoutAdoptedKey(), JSON.stringify(d.modelSuggestions)); } catch(e){}
        showToast("好，这条建议不再提示了");
        card.hidden = true;
      }); }
    });
  }
  /* ---------- 订阅分发：renderToday 开头 GET /api/tomorrow/feed 读 dayStateApplied.relationPersons，
     非空则今日页顶部加一行小字「今天涉及：X、Y」（后端是增强；读不到不影响本机渲染） ---------- */
  var relationPersons = null, relationPersonsAsked = false;
  function rpName(p){
    if(!p){ return ""; }
    if(typeof p === "string"){ return p.trim(); }
    return String(p.name || p.title || "").trim();
  }
  function relationPersonsFetch(){
    if(!apiOn() || relationPersonsAsked){ return; }
    relationPersonsAsked = true;
    TomorrowAPI.get("/api/tomorrow/feed").then(function(d){
      if(!d || typeof d !== "object"){ return; }
      var rp = d.dayStateApplied && Array.isArray(d.dayStateApplied.relationPersons) ? d.dayStateApplied.relationPersons : [];
      relationPersons = rp.map(rpName).filter(function(s){ return s; });
      renderRelationLine();
    });
  }
  function renderRelationLine(){
    var el = $("#relationLine"); if(!el){ return; }
    var list = relationPersons;
    if(!list && lastFeed && lastFeed.dayStateApplied && Array.isArray(lastFeed.dayStateApplied.relationPersons)){
      list = lastFeed.dayStateApplied.relationPersons.map(rpName).filter(function(s){ return s; });
    }
    if(list && list.length){
      var seen = {}, uniq = [];
      list.forEach(function(n){ if(!seen[n]){ seen[n] = true; uniq.push(n); } });
      el.textContent = "今天可能和" + uniq.join("、") + "有关";
      el.hidden = false;
    } else { el.hidden = true; el.textContent = ""; }
  }
  /* ===== 主动开口（App 内心跳版）2026-12-03 =====
     心跳：切到明天页时调 tick（evaluateProactive 判断该说什么）→ 读 inbox →
     在明天页顶部显示「我注意到…」。不依赖系统推送，纯 App 内。
     一次只说一件（B1 克制）：最多显示 1 条，其余留队列。 */
  var proactiveBusy = false;
  var proactiveLastAt = 0;
  /* 后端只有「整队标记已读」（GET 不带 peek 会标掉最近 5 条），没有单条 ack：
     关闭只在本机记下这条 id，下次 peek 时跳过它、显示下一条，不误标没看过的。
     后端若补单条 ack 接口，这里应改走接口并去掉本机名单。 */
  function proactiveDismissedIds(){
    try { var v = JSON.parse(localStorage.getItem("tm-proactive-dismissed") || "[]"); return Array.isArray(v) ? v : []; } catch(e){ return []; }
  }
  function proactiveMarkDismissed(id){
    if(!id){ return; }
    var ids = proactiveDismissedIds().filter(function(x){ return x !== id; });
    ids.push(id);
    try { localStorage.setItem("tm-proactive-dismissed", JSON.stringify(ids.slice(-50))); } catch(e){}
  }
  function loadProactiveInbox(){
    if(proactiveBusy || Date.now() - proactiveLastAt < 10000){ return; }
    proactiveLastAt = Date.now();
    proactiveBusy = true;
    apiSend("POST", "/api/tomorrow/proactive/tick", {}).catch(function(){}).then(function(){
      return apiSend("GET", "/api/tomorrow/proactive/inbox?peek=1");
    }).then(function(r){
      proactiveBusy = false;
      if(!r || !r.ok || !Array.isArray(r.data.items) || !r.data.items.length){ return; }
      var dismissed = proactiveDismissedIds();
      var next = null;
      for(var i = 0; i < r.data.items.length; i++){
        var it = r.data.items[i];
        var key = String(it.id || it.inboxId || it.key || "");
        if(!key || dismissed.indexOf(key) < 0){ next = it; break; }
      }
      if(next){ renderProactiveCard(next); }
    }).catch(function(){ proactiveBusy = false; });
  }
  function renderProactiveCard(item){
    var host = document.getElementById("liveWidgets") || document.querySelector("#page-today .ob-head") || document.querySelector("#page-today");
    if(!host || document.getElementById("proactiveCard")){ return; }
    var el = document.createElement("div");
    el.id = "proactiveCard"; el.dataset.pid = String(item.id || item.inboxId || item.key || ""); /* 12-10：时机反馈要带 targetId */
    el.className = "proactive-card";
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", "我注意到");
    el.setAttribute("aria-live", "polite");
    el.innerHTML = '<div class="pc-head"><span class="pc-dot"></span><b>我注意到</b><button class="pc-x" type="button" aria-label="收起">×</button></div>' +
      '<p class="pc-text"></p><div class="pc-acts"><button class="pc-btn" type="button" data-pc-open>展开看看</button><button class="pc-btn pc-ghost" type="button" data-pc-skip>现在不用</button></div>';
    /* 用户可见文本：剥掉内部 ID（fact-/task-/rel- 开头的技术标识）——观感优先 */
    var cleanText = String(item.text || "")
      .replace(/[（(]\s*(?:fact|task|rel|mem|sup|ex)-[0-9a-f-]{6,}\s*[）)]/gi, "")
      .replace(/\s{2,}/g, " ").trim();
    el.querySelector(".pc-text").textContent = youText(cleanText) || "有件事值得跟你说一下";
    el.querySelector(".pc-x").addEventListener("click", function(){ dismissProactive(el); });
    var skip = el.querySelector("[data-pc-skip]");
    if(skip) skip.addEventListener("click", function(){ dismissProactive(el); });
    var open = el.querySelector("[data-pc-open]");
    if(open) open.addEventListener("click", function(){
      dismissProactive(el, true);
      var input = document.getElementById("composerInput");
      if(input){ input.focus(); input.value = "展开说说：" + (item.text || "").slice(0, 40); input.dispatchEvent(new Event("input", { bubbles: true })); }
      showToast("把这句话带进对话了，接着问就行");
    });
    host.insertBefore(el, host.firstChild);
    logActivity("主动开口 · 我注意到一条");
  }
  function dismissProactive(el, keepFocus){
    if(!el){ return; }
    proactiveMarkDismissed(el.dataset.pid || "");
    var hadFocus = el.contains(document.activeElement);
    el.style.transition = "opacity .18s, transform .18s";
    el.style.opacity = "0"; el.style.transform = "translateY(-6px)";
    setTimeout(function(){
      if(el.parentNode){ el.remove(); }
      /* 卡片被收起后焦点不能掉回 body：交给今天页标题，读屏会报当前页 */
      if(hadFocus && !keepFocus){ var h = document.querySelector("#page-today .hero-t"); if(h){ h.setAttribute("tabindex", "-1"); try { h.focus(); } catch(e) {} } }
    }, 190);
  }
  // R7.2 QA：首屏授权拿到的本地天气（仅本机 S.context.weather，2 位小数坐标）在 Today 真正用起来。
  // 只展示 12 小时内的结果；过期就不冒充此刻天气（重看引导/重新授权会刷新）。
  function localWeatherForToday(){
    try {
      var w = S && S.context && S.context.weather;
      if (!w || w.ok !== true || typeof w.temp !== "number" || !Number.isFinite(w.temp)) return null;
      var at = Date.parse(w.at || "");
      if (!Number.isFinite(at) || Date.now() - at > 12 * 3600 * 1000) return null;
      return w;
    } catch (e) { return null; }
  }
  function renderToday(){
    loadProactiveInbox();
    relationPersonsFetch(); renderRelationLine();
    renderCapacity();
    /* 头部日期与今日批次/简报同用 Asia/Shanghai 业务日（原用设备本地日，PST 下会差一天） */
    var d = bizNow();
    var wk = ["星期日","星期一","星期二","星期三","星期四","星期五","星期六"][d.getUTCDay()];
    var localWeather = localWeatherForToday();
    var weatherLabel = localWeather ? (Math.round(localWeather.temp) + "°C " + (localWeather.text || "未知天气")) : (S.ref.weather.text || "");
    var hd = $("#heroDate");
    if(hd){ hd.textContent = (d.getUTCMonth() + 1) + " 月 " + d.getUTCDate() + " 日 · " + wk + (weatherLabel ? " · " + weatherLabel : ""); }
    var ht = $(".hero-t");
    if(ht){ ht.textContent = greetingWord() + (S.name ? "，" + S.name : "") + "。"; }
    var shown = givenCards().length;
    var lede = $("#heroLede");
    if(lede){
      var ledeParts = [];
      if(localWeather){ ledeParts.push("本地天气 " + esc(Math.round(localWeather.temp) + "°C " + (localWeather.text || "未知天气")) + "。"); }
      else if(S.ref.weather.note){ ledeParts.push(esc(S.ref.weather.note)); }
      if(shown){ ledeParts.push('今天有 <span class="n">' + shown + ' 张卡片</span>需要你知道，压下的在下面留痕。'); }
      else { ledeParts.push("今天还没有卡片要给你，有新的我会放在这里。"); }
      lede.innerHTML = ledeParts.join("");
    }
    /* A5/G1：今日简报/早报/晚报/健康都读服务端同源实时快照（每次 renderToday 重取，不用 localStorage 旧 S.brief 冒充今天） */
    renderTodayBriefLive();
    renderCounts();
    renderNowPanel();
    renderTodayBatches();
    renderTodayCards();
    renderSilence();
    renderRef();
    render34();
    renderLayoutSuggestions();
    renderAsk();
    hgRenderToday();
  }
  /* ---------- A5 今日简报实时同源（GET /api/tomorrow/brief；无跨请求缓存） ----------
     服务端把「卡片数/首卡/待处置/业务日/asOf/dataVersion」用同一份 counts 生成文案；
     本机只负责展示。数据变化后任意 refreshMain(['page-today']) 会重新 renderToday → 重新取快照；
     同日旧快照仅作加载中的占位（其文案自带「更新于 HH:mm」），跨日不显示。 */
  var TODAY_BRIEF_LIVE = null, todayBriefLiveSeq = 0;
  function todayBriefApply(snap){
    if(!snap || typeof snap !== "object" || !snap.counts) return false;
    TODAY_BRIEF_LIVE = snap;
    var bt = $("#briefText");
    if(bt){
      bt.textContent = snap.liveText || snap.morning || ("今天有 " + snap.counts.cards + " 张卡片等你看。");
      bt.setAttribute("data-as-of", snap.asOf || "");
      bt.setAttribute("data-version", snap.dataVersion || "");
    }
    // 第七轮 V1 after S1-1：hero 也以同一实时快照 counts 为准（不再用本地旧批次/持久化卡片数，避免 23 vs 1）。
    var heroLede = $("#heroLede");
    if(heroLede && snap.counts){
      var c = snap.counts;
      var firstTitle = c.firstCard && c.firstCard.title ? String(c.firstCard.title) : "";
      if(Number(c.cards) > 0){
        heroLede.innerHTML = '今天有 <span class="n">' + Number(c.cards) + ' 张卡片</span>需要你知道' + (firstTitle ? '，最上面是「' + esc(firstTitle) + '」' : '') + '，压下的在下面留痕。';
      } else {
        heroLede.textContent = "今天还没有卡片要给你，有新的我会放在这里。";
      }
    }
    var host = $("#brief3Host");
    if(host){
      host.innerHTML = "";
      var secs = [];
      if(snap.morning) secs.push(["早报", snap.morning]);
      if(snap.evening) secs.push(["晚报", snap.evening]);
      if(snap.health) secs.push(["健康", snap.health]);
      host.hidden = !secs.length;
      secs.forEach(function(pair){
        var s = document.createElement("div"); s.className = "brief3-sec";
        var h = document.createElement("h4"); h.textContent = pair[0];
        var p = document.createElement("p"); p.textContent = String(pair[1] == null ? "" : pair[1]).trim();
        s.appendChild(h); s.appendChild(p); host.appendChild(s);
      });
    }
    return true;
  }
  function renderTodayBriefLive(){
    var bt = $("#briefText");
    if(!apiOn()){ if(bt){ bt.textContent = composeBrief(); } return; }
    var seq = ++todayBriefLiveSeq;
    var fresh = TODAY_BRIEF_LIVE && TODAY_BRIEF_LIVE.businessDate === bizDateKey();
    if(bt && !fresh){ bt.textContent = "正在读取今天的简报…"; }
    TomorrowAPI.get("/api/tomorrow/brief").then(function(d){
      if(seq !== todayBriefLiveSeq){ return; } /* 过期响应不覆盖新结果 */
      if(!d || typeof d !== "object" || !d.counts || !d.businessDate){
        if(bt && !fresh){ bt.textContent = "今天的简报暂时没读到，稍后刷新再试。"; }
        return;
      }
      todayBriefApply(d);
    }).catch(function(){
      if(seq === todayBriefLiveSeq && bt && !fresh){ bt.textContent = "今天的简报暂时没读到，稍后刷新再试。"; }
    });
  }
  /* ---------- B2 #42 主动建议：GET /api/tomorrow/ask → 有内容时今日页顶部插「我可以帮你」卡（采纳=跳对话） ---------- */
  function renderAsk(){
    var host = $("#askHost"); if(!host){ return; }
    if(!apiOn()){ host.innerHTML = ""; host.hidden = true; return; }
    TomorrowAPI.get("/api/tomorrow/ask").then(function(d){
      if(!d || !d.question || /^我理解成[「“]这件事[」”][，,]?对吗[？?]$/.test(d.question.trim())){ host.innerHTML = ""; host.hidden = true; return; }
      var item = '<p style="font-size:var(--text-base);line-height:1.5">' + esc(d.question) + '</p>';
      if(d.note){ item += '<p class="small" style="margin-top:6px">' + esc(d.note) + '</p>'; }
      if(d.rule){ item += '<p class="small" style="margin-top:4px;color:var(--color-ink-4)">' + esc(d.rule) + '</p>'; }
      item += '<div style="margin-top:10px;display:flex;gap:8px"><button class="btn btn-primary" type="button" data-ask-adopt>采纳</button></div>';
      var card = document.createElement("article");
      card.className = "card rise";
      card.innerHTML = '<div class="jcard"><div class="top"><span class="tag tag-brief">主动建议</span><span class="time">我来问你</span></div><h3>我可以帮你</h3>' + item + '</div>';
      host.innerHTML = ""; host.appendChild(card); host.hidden = false;
      var adopt = $("[data-ask-adopt]", card);
      if(adopt){ adopt.addEventListener("click", function(){
        showToast("好，去对话里和我说");
        goTab("chat");
        var inp = $("#composerInput"); if(inp){ setTimeout(function(){ inp.focus(); }, 120); }
      }); }
    });
  }
  /* ---------- B1b #62 屏蔽管理：GET /api/tomorrow/suppression → 我的页列出已屏蔽条目，可撤销（DELETE） ---------- */
  function renderSuppression(){
    var list = $("#suppressionList"), empty = $("#suppressionEmpty");
    var title = $("#suppressionTitle"), card = $("#suppressionCard");
    if(!list){ return; }
    var setShown = function(on){
      if(title){ title.hidden = !on; }
      if(card){ card.hidden = !on; }
    };
    if(!apiOn()){ list.innerHTML = ""; if(empty){ empty.hidden = true; } setShown(false); return; }
    TomorrowAPI.get("/api/tomorrow/suppression").then(function(d){
      if(!d || !Array.isArray(d.rules)){ list.innerHTML = ""; if(empty){ empty.hidden = true; } setShown(false); return; }
      var SCOPE_LABEL = { task:"单任务", theme:"同主题", global:"全局" };
      var active = d.rules.filter(function(r){ return r && r.active; });
      list.innerHTML = "";
      setShown(active.length > 0);
      if(!active.length){ if(empty){ empty.hidden = false; } return; }
      if(empty){ empty.hidden = true; }
      active.forEach(function(r){
        var label = SCOPE_LABEL[r.scope] || r.scope || "屏蔽";
        var name = r.topic || r.taskId || "";
        var el = document.createElement("div");
        el.className = "taboo-item";
        el.innerHTML = '<p style="font-size:var(--text-sm)">' + esc(name || label) + '</p>' +
          '<p style="font-size:var(--text-xs);color:var(--color-ink-4);margin-top:2px">' + esc(label) + (r.reason ? ' · ' + esc(r.reason) : '') + '</p>' +
          '<div style="display:flex;gap:8px;margin-top:8px"><button class="btn btn-ghost" type="button">撤销</button></div>';
        $("button", el).addEventListener("click", function(){
          var btn = this; btn.disabled = true;
          apiSend("DELETE", "/api/tomorrow/suppression?id=" + encodeURIComponent(r.id)).then(function(res){
            if(!res || !res.ok){ btn.disabled = false; showToast("没撤销：" + apiErr(res)); return; }
            showToast("已撤销屏蔽");
            renderSuppression();
          });
        });
        list.appendChild(el);
      });
    });
  }
  /* ---------- B2 #49 容量状态：GET /api/tomorrow/capacity → hero 加小标签（capacity 字段映射中文，失败/无数据不显示） ---------- */
  function renderCapacity(){
    var el = $("#capacityTag"); if(!el){ return; }
    el.hidden = true; el.textContent = "";
    if(!apiOn()){ return; }
    TomorrowAPI.get("/api/tomorrow/capacity").then(function(d){
      if(!d || !d.capacity){ return; }
      var CAP_TEXT = { enough:"今天从容", tight:"今天刚好", full:"今天有点满" };
      var txt = CAP_TEXT[d.capacity];
      if(!txt){ return; }
      el.textContent = txt;
      el.hidden = false;
    });
  }
  /* 卡片处置回执（内存态，刷新后由后端状态接管）：点完四选一，卡面上留一句「已按你说的调整」 */
  var CARD_STATE = {};
  var DISPO_DONE = { now:"好，现在就给你", reform:"好，这类以后说短点（7 天内有效，可撤回）", later:"好，先压着，晚点再给你", drop:"好，这条先不给了，只留个记录" };
  function cardEl(c){
    var el = document.createElement("article");
    var tag = DEC_TAG[c.decision];
    if(c.decision === "drop"){
      el.className = "skip-line";
      el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c7 0 10 7 10 7a13.2 13.2 0 0 1-2.9 3.9M6.6 6.6A13.5 13.5 0 0 0 2 12s3 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>' +
        '<span>1 张卡片判断为不给：' + esc(c.title) + '。' + esc(c.reason) + '</span>';
      /* C1：不给（skip）若由你的反馈造成，行内给撤回入口（红线 5：一切降级可撤回） */
      if(c.remote){ appendCardFeedbackControls(el, c); }
      bindCardMenuOutsideClose();
    appendBrakeControls(el, c); /* 批次3 ②：held 任务在这里也能纠正（feedbackAction 驱动） */
      return el;
    }
    el.className = "card jcard feed-card card--" + (c.decision || "now");
    el.setAttribute("data-card-id", c.id);
    var primary = c.disposition === "done"
      ? '<span class="card-complete-state">已完成</span>'
      : c.decision === "later"
      ? '<button class="btn btn-primary" type="button" data-cact="wake">现在就看</button>'
      : '<button class="btn btn-primary" type="button" data-cact="done">完成</button>';
    var secondary = c.decision === "later"
      ? '<button class="btn btn-quiet" type="button" data-cact="mute">不再提醒</button>'
      : '<button class="btn btn-ghost" type="button" data-cact="later">晚点再说</button>';
    var cardState = CARD_STATE[c.id];
    var html = '<div class="fc-head"><span class="tag ' + tag.cls + '">' + tag.label + (c.decision === "later" ? " · " + deferLabel() + "再给" : "") + '</span><span class="time">' + esc(c.timeLabel || "") + '</span></div>' +
      '<h3 class="fc-title">' + esc(c.title) + '</h3>' +
      /* 批次3 ④：有配方槽位时用 slot.text 作一句话概述；没有配方时保持原来的 conclusion */
      ((c.recipeText || c.conclusion || '').trim() !== (c.title || '').trim()
      ? (function(){
          var full = c.recipeText || c.conclusion || '';
          var brief = c.recipeForm === 'one' || c.decision === 'reform'; /* GPT 收口对齐：give_brief(reform) 卡片正面一句概述，完整在可展开区域 */
          var shown = brief ? firstSentence(full) : full;
          var moreBtn = (brief && shown.length < full.length)
            ? ' <button class="txt-more" type="button" data-more="' + esc(c.id) + '">展开全文</button>' : '';
          return '<p class="conclusion' + (brief ? ' brief' : '') + '" data-full="' + esc(full).replace(/"/g, '&quot;') + '" data-card="' + esc(c.id) + '">' + esc(shown) + moreBtn + '</p>';
        })()
      : '') +
      /* 事实依据区（对标 today 的 blocks）：卡片正面直接摆判断依据——四个条件做成数据格 + 一句为什么给你。
         不下结论只摆依据，用户一眼看清"凭什么"。 */
      /* 事实块（对标 today 的 blocks）：先摆「这件事本身的事实」——时间/来源/我注意到的；
         再摆判断依据（场合/时机）。空值一律不占位，绝不用套话填空。 */
      (function(){
        var cells = [];
        function push(k, v){
          var s = String(v == null ? '' : v).trim();
          if(!s || /^(?:未设|未定|未知|无|—|-|null|undefined|待定|没有明显的行为特征.*)$/.test(s)){ return; }
          cells.push('<div class="fc-fact"><span class="k">' + k + '</span><b>' + esc(s) + '</b></div>');
        }
        push('时间', c.timeLabel || c.when || c.dueLabel);
        push('来源', c.source || c.sourceLabel);
        push('我注意到', c.behaviorLabel ? (c.behaviorLabel + (c.behaviorBasis && !/没有明显/.test(c.behaviorBasis) ? ' · ' + c.behaviorBasis : '')) : '');
        push('场合', inputValue(c.inputs && c.inputs.context));
        push('时机', inputValue(c.inputs && c.inputs.timing));
        push('精力', inputValue(c.inputs && c.inputs.capacity));
        return cells.length ? '<div class="fc-facts" aria-label="这条卡片的事实与依据">' + cells.join('') + '</div>' : '';
      })() +
      (c.reason ? '<p class="fc-why-line">' + esc(c.reason) + '</p>' : '') +
      '<div class="card-actions fc-actions">' + primary + secondary + cardActionButtons(c, 'data-cact') +
      '<button class="btn btn-ghost fc-ask" type="button" data-fc-ask aria-label="问问明天：关于「' + esc(c.title || '这张卡片') + '」">问问明天</button>' +
      '<span class="fc-more-wrap"><button class="fc-more" type="button" data-fc-more aria-haspopup="menu" aria-expanded="false" aria-label="这张卡片的更多操作">⋯</button>' +
      '<span class="fc-more-menu" role="menu" hidden>' +
      '<button type="button" role="menuitem" data-fc-menu="star">收藏</button>' +
      '<button type="button" role="menuitem" data-fc-menu="mute">不再提醒</button>' +
      '<button type="button" role="menuitem" data-fc-menu="useful">反馈：有用</button>' +
      '<button type="button" role="menuitem" data-fc-menu="notint">反馈：不感兴趣</button>' +
      '<button type="button" role="menuitem" data-fc-menu="ignore">反馈：忽略</button>' +
      '</span></span></div>' +
      '<button class="fold-toggle" type="button" aria-expanded="false" data-fold><span>细节与处置</span>' +
      '<svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></button>' +
      '<div class="fold-body"><div class="fc-detail">' +
      (c.reason && String(c.reason).trim() ? '<p class="layer-lab fc-why-label">我为什么现在给你</p><p class="fc-reason">' + esc(c.reason) + '</p>' : '') +
      '<div class="judge" aria-label="我心里的四个条件"><span>精力 <b>' + esc(inputOr(c.inputs && c.inputs.capacity)) + '</b></span><span>场合 <b>' + esc(inputOr(c.inputs && c.inputs.context)) + '</b></span><span>关系 <b>' + esc(inputOr(c.inputs && c.inputs.relation)) + '</b></span><span>时机 <b>' + esc(inputOr(c.inputs && c.inputs.timing)) + '</b></span></div>';
    /* A1：卡片带后台结果时在折叠区显示原值；没有就不显示（不用「待定」顶替，那是真实状态之一） */
    if(c.behaviorLabel){
      html += '<p class="layer-lab">我注意到的</p><p>' + esc(c.behaviorLabel) + ' · ' + esc(c.behaviorBasis) + '</p>';
    }
    if(c.backend){
      html += '<p style="font-size:var(--text-xs);color:var(--color-ink-2);margin-bottom:8px">这件事后来：<b>' + esc(c.backend) + '</b></p>';
    }
    if(c.judgment && c.judgment.order && c.judgment.order.why){
      /* 价值排序可解释（产品原则）：为什么排在这 */
      html += '<p class="layer-lab">为什么排在这</p><p class="order-why" style="font-size:var(--text-sm);color:var(--color-ink-2);line-height:1.5;margin-bottom:8px">' + esc(c.judgment.order.why) +
        (c.judgment.order.dueWhen ? '（预计：' + esc(c.judgment.order.dueWhen) + '）' : '') + '</p>';
    }
    if(c.judgment && c.judgment.steps && c.judgment.steps.length){
      var SM = { pass:"✓", decide:"→", skip:"·", overridden:"↷" };
      html += '<p class="layer-lab">我是怎么想的</p><ol class="jsteps" style="margin:0 0 8px 18px;font-size:var(--text-sm);color:var(--color-ink-2);line-height:1.6">' +
        c.judgment.steps.map(function(st){ return '<li data-step="' + esc(st.status) + '">' + (SM[st.status] || "") + " " + esc(st.text) + '</li>'; }).join("") + '</ol>';
      if(c.judgment.tags && c.judgment.tags.tagWhy){ html += '<p class="small" style="margin-bottom:8px">相关标签：' + esc(c.judgment.tags.tagWhy.join("；")) + '</p>'; }
    }
    if(c.uncertain){
      html += '<p class="uncertain"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16.5h.01"/></svg><span>还没把握的：' + esc(c.uncertain) + '</span></p>';
    }
    if(c.basis && String(c.basis).trim()){
      html += '<p class="layer-lab">依据</p><blockquote>' + esc(c.basis) + '</blockquote>';
    }
    if(c.sources && c.sources.filter(function(x){ return String(x == null ? '' : x).trim(); }).length){
      html += '<p class="layer-lab">出处</p><ul>' + c.sources.filter(function(x){ return String(x == null ? '' : x).trim(); }).map(function(x){ return "<li>" + esc(x) + "</li>"; }).join("") + '</ul>';
    }
    if(S.shadow[c.id]){
      html += '<p class="shadow-note">你之前对类似内容说过「不用多给」，所以这类我会说得短一点。只影响这一类的说法，不影响别的。</p>';
    }
    /* 处置：这条要怎么给你（四选一，当前这种高亮）——写后端 disposition，可撤回 */
    var DISPO = [["now","现在给我"],["reform","说短点"],["later","晚点再说"],["drop","不要了"]];
    html += '<p class="layer-lab fc-dispo-lab">这条要怎么给我</p><div class="fc-dispo" role="group" aria-label="这条要怎么给我">' +
      DISPO.map(function(pair){
        var on = c.decision === pair[0];
        return '<button class="fc-disp' + (on ? " on" : "") + '" type="button" data-disp="' + pair[0] + '" aria-pressed="' + (on ? "true" : "false") + '"' + (on ? ' disabled' : '') + '>' + pair[1] + '</button>';
      }).join("") + '</div>' +
      '<div class="fc-quiet"><button class="fc-quiet-btn" type="button" data-cact="mute">以后别再提这件事</button></div>' +
      '<div class="feed-actions">' +
      '<button class="chip-btn' + (S.feedback[c.id] === "有用" ? " on" : "") + '" type="button" data-feed="有用">有用</button>' +
      '<button class="chip-btn' + (S.feedback[c.id] === "不感兴趣" ? " on" : "") + '" type="button" data-feed="不感兴趣">不感兴趣</button>' +
      '<button class="chip-btn' + (S.feedback[c.id] === "忽略" ? " on" : "") + '" type="button" data-feed="忽略">忽略</button>' +
      '<button class="chip-btn" type="button" data-star="1">收藏</button></div>' +
      (cardState ? '<p class="fc-state">' + esc(cardState) + '</p>' : '') +
      '</div></div>';
    el.innerHTML = html;
    if(c.remote){
      var controls = el.querySelector(".feed-actions");
      appendCardReasonPicker(controls);
      appendReasonLabels(controls, c.feedbackItems || []);
    }
    $$("[data-feed]", el).forEach(function(fb){
      fb.addEventListener("click", function(){
        var v = fb.getAttribute("data-feed");
        if(c.remote && v !== "有用"){
          fb.disabled = true;
          remoteCardFeedback(c, v, selectedReason(el)).finally(function(){ fb.disabled = false; });
          return;
        }
        if(S.feedback[c.id] === v){ delete S.feedback[c.id]; showToast("已撤回反馈"); }
        else {
          S.feedback[c.id] = v;
          if(v === "不感兴趣"){ S.shadow[c.id] = true; }
          showToast("已记下你的反馈：" + v + (v === "不感兴趣" ? "（以后同类我说短一点）" : ""));
        }
        save(); renderTodayCards();
      });
    });
    $$("[data-star]", el).forEach(function(sb){
      sb.addEventListener("click", function(){
        addToLibrary("card", c.title + (c.why ? "——" + c.why : ""));
        showToast("已存到资源库");
      });
    });
    /* 处置四选一：现在给我 / 说短点 / 晚点再说 / 不要了 —— 写后端，成功后卡面给回执 */
    $$("[data-disp]", el).forEach(function(db){
      db.addEventListener("click", function(e){
        e.stopPropagation();
        var want = db.getAttribute("data-disp");
        if(want === c.decision){ return; }
        var old = db.textContent;
        db.disabled = true; db.textContent = "处理中…";
        var p = c.remote ? remoteCardDisposition(c, want) : Promise.resolve(localCardDisposition(c, want));
        Promise.resolve(p).then(function(ok){
          if(ok !== false){ CARD_STATE[c.id] = DISPO_DONE[want] || "已按你说的调整"; }
        }).catch(function(){
          db.disabled = false; db.textContent = old; showToast("没改成，稍后再试（这条没动）");
        });
      });
    });
    /* 点卡片空白处也能展开细节（按钮/反馈/链接不触发） */
    el.addEventListener("click", function(e){
      var t = e.target;
      if(!t || !t.closest){ return; }
      if(t.closest("button, a, select, input, textarea, label, .feed-actions, .fc-dispo, .card-actions")){ return; }
      var ft = el.querySelector(".fold-toggle"), fb = el.querySelector(".fold-body");
      if(!ft || !fb){ return; }
      var open = !fb.classList.contains("open");
      fb.classList.toggle("open", open);
      ft.setAttribute("aria-expanded", open ? "true" : "false");
      if(open){ fb.style.maxHeight = (fb.scrollHeight + 24) + "px"; } else { fb.style.maxHeight = ""; }
    });
    $$("[data-cact]", el).forEach(function(btn){
      btn.addEventListener("click", function(){
        var act = btn.getAttribute("data-cact");
        if(c.remote){
          /* A3：reply/open 走服务端动作审批——confirmationRequired 时原位渲染「确认打开链接」集群 */
          if(act === "reply" || act === "open"){
            performCardAction(c, act, function(pending){
              mountCardConfirm(pending, btn, "", act === "open" ? "确认打开链接" : "确认填入输入框");
            });
            return;
          }
          Promise.resolve(remoteCardAct(c, act)).catch(function(){ showToast("操作未完成，请重试"); }); return;
        }
        var task = c.taskId ? findTask(c.taskId) : null;
        if(act === "done"){
          if(task){ setDisp(task, "done"); }
          S.cards = S.cards.filter(function(x){ return x.id !== c.id; });
          save(); renderToday(); renderTasks();
          showToast("已标记完成，任务页同步更新了");
        }
        if(act === "later"){
          c.decision = "later"; c.timeLabel = "已保存，未丢失";
          if(task){ setDisp(task, "deferred"); }
          save(); renderToday(); renderTasks();
          showToast("已延后，" + deferLabel() + "再给——存着，不丢");
        }
        if(act === "wake"){
          c.decision = "now"; c.timeLabel = "刚刚提前给你";
          if(task){ setDisp(task, "pending"); }
          save(); renderToday(); renderTasks();
          showToast("已提前到现在");
        }
        if(act === "mute"){
          S.cards = S.cards.filter(function(x){ return x.id !== c.id; });
          S.taboos.push({ id:"tb" + Date.now(), text:c.title, source:"你在卡片上点了“不再提醒”", at:"刚刚" });
          if(task){ setDisp(task, "muted"); }
          save(); renderToday(); renderTaboos(); renderTasks();
          showToast("已记为不再提醒，可在记忆页禁忌区恢复");
        }
      });
    });
    /* P1-G：问问明天预填不发送；⋯菜单代理点击折叠区原按钮（收藏/不再提醒/反馈原逻辑不动） */
    var askBtn = el.querySelector('[data-fc-ask]');
    if(askBtn){ askBtn.addEventListener('click', function(){ todayBatchesAsk({ title: c.title || '' }); }); }
    var moreBtn = el.querySelector('[data-fc-more]'), moreMenu = el.querySelector('.fc-more-menu');
    if(moreBtn && moreMenu){
      function closeMore(){ moreMenu.hidden = true; moreBtn.setAttribute('aria-expanded','false'); }
      moreBtn.addEventListener('click', function(ev){
        ev.stopPropagation();
        var willOpen = moreMenu.hidden;
        $$('.fc-more-menu:not([hidden])').forEach(function(m){ m.hidden = true; });
        $$('[data-fc-more]').forEach(function(b){ b.setAttribute('aria-expanded','false'); });
        if(willOpen){ moreMenu.hidden = false; moreBtn.setAttribute('aria-expanded','true'); }
      });
      moreMenu.addEventListener('keydown', function(ev){
        if(ev.key === 'Escape'){ closeMore(); moreBtn.focus(); }
      });
      $$('[data-fc-menu]', moreMenu).forEach(function(mi){
        mi.addEventListener('click', function(){
          closeMore();
          var k = mi.getAttribute('data-fc-menu'), target = null;
          if(k === 'star'){ target = el.querySelector('[data-star]'); }
          else if(k === 'mute'){ target = el.querySelector('.fc-quiet-btn[data-cact="mute"]') || el.querySelector('[data-cact="mute"]'); }
          else { target = el.querySelector('[data-feed="' + (k === 'useful' ? '有用' : k === 'notint' ? '不感兴趣' : '忽略') + '"]'); }
          if(target){ target.click(); }
        });
      });
    }
    bindCardMenuOutsideClose();
    appendBrakeControls(el, c); /* 批次3 ②：overridden 任务在这里显示「撤回纠正」 */
    return el;
  }
  var todayExpanded = false;
  /* judge4（用户裁决 #2）：主 feed 只放「给出的」（现在给 / 改形态）；延后与不给进「今天压下的」按理由分组、可唤醒 */
  function givenCards(){ return S.cards.filter(function(c){ return !c.remote || c.decision === "now" || c.decision === "reform"; }); }
  function heldRemote(){ return S.cards.filter(function(c){ return c.remote && (c.decision === "later" || c.decision === "drop"); }); }
  function renderTodayCards(){
    var box = $("#todayCards"); if(!box){ return; }
    box.innerHTML = "";
    var cards = givenCards();
    if(!cards.length){
      box.innerHTML = '<p class="empty-note">现在没有要立刻给你的。没推给你的也没丢，都在下面「今天压下的」里，随时能找回来。</p>';
      return;
    }
    var list = todayExpanded ? cards : cards.slice(0, 4);
    list.forEach(function(c){ box.appendChild(cardEl(c)); });
    if(cards.length > 4){
      var more = document.createElement("button");
      more.className = "btn btn-ghost"; more.type = "button"; more.style.width = "100%";
      more.textContent = todayExpanded ? "收起" : "查看全部（共 " + cards.length + " 张）";
      more.addEventListener("click", function(){ todayExpanded = !todayExpanded; renderTodayCards(); });
      box.appendChild(more);
    }
  }
  /* ---------- 任务 B：今日页批次流（GET /api/tomorrow/feed/batches + renderEnvelope） ----------
     行为：首次调用拉取批次（limit=5，每批 3–7 张）；成功则渲染批次流并隐藏旧 #todayCards；
     409/410 显示冲突横幅（点刷新重拉）；404/401/网络失败则静默回落到旧 #todayCards（页面行为与补丁前一致）；
     200 但 0 批显示空态。tab 切回来只重渲染缓存，不重复拉取；冲突横幅里的刷新强制重拉。
     反馈走真实链路（task-115）：卡片反馈按钮由渲染器直连独立用户入口 POST /api/tomorrow/feedback/card
     （不依赖管理开关；四类动作同步返回真实 applied/错误码），成功显示“已生效”，失败不假装成功；
     生效后清 GET 缓存并重拉当前批次，让判定变化（不感兴趣/反馈问题/调整偏好）反映到今日页。 */
  var todayBatchesCursor = null;
  var todayBatchesHasMore = false;
  var todayBatchesLoading = false;
var todayBatchesLoadSeq = 0; /* 2026-12-14：防过期响应覆盖新结果（首屏偶发「连不上服务」假错误） */
  var todayBatchesLoaded = false;
  var todayBatchesGroups = [];
  var todayBatchesServerTime = null;
  var todayBatchesBound = false;
  function todayBatchesFmtDay(dayKey){
    if(typeof dayKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dayKey)){ return ''; }
    var d = new Date(Date.UTC(+dayKey.slice(0, 4), +dayKey.slice(5, 7) - 1, +dayKey.slice(8, 10)));
    if(isNaN(d.getTime())){ return ''; }
    return d.toLocaleDateString('zh-CN', { timeZone:'UTC', month:'long', day:'numeric', weekday:'short' });
  }
  function todayBatchesFmtTime(value){
    if(!value){ return ''; }
    var d = new Date(value);
    if(isNaN(d.getTime())){ return ''; }
    return d.toLocaleString('zh-CN', { timeZone:'Asia/Shanghai', hour:'2-digit', minute:'2-digit' });
  }
  function todayBatchesShow(id, on){ var n = document.getElementById(id); if(n){ n.hidden = !on; } }
  function todayBatchesOnFeedback(p){
    var phase = p.done ? '已生效' : (p.accepted ? '已受理/未完成' : '未提交');
    showToast('反馈状态：' + phase);
    /* task-115：反馈生效后清掉 GET 缓存，后续任何 feed/批次读取都拿到新判定与回读；report/adjust 再重拉当前批次反映呈现变化。
       「不感兴趣」不强制重拉：今日浏览视图按设计保留当天历史卡（判定已改 skip，真实推送/默认 feed 不再给），
       重拉会抹掉卡内「已生效」回执，故保留当前 DOM 回执，缓存已失效、切换/刷新即读新状态。 */
    if(p && p.done){
      try { if(window.TomorrowAPI && typeof TomorrowAPI.invalidate === 'function') { TomorrowAPI.invalidate(); } } catch(e){}
      if(p.action === 'report' || p.action === 'adjust'){
        setTimeout(function(){
          try { if(typeof todayBatchesLoadFirst === 'function'){ todayBatchesLoadFirst(true); } } catch(e){}
        }, 260);
      }
    }
  }
  function todayBatchesRenderCard(slot, item){
    if(!window.CardV2Renderer || typeof window.CardV2Renderer.renderEnvelope !== 'function'){
      var bad = document.createElement('div');
      bad.className = 'card';
      bad.textContent = '卡片渲染器未加载，请刷新重试';
      slot.appendChild(bad);
      return;
    }
    var view;
    try{
      view = window.CardV2Renderer.renderEnvelope(
        { card:item.card, taskVersion:item.taskVersion },
        { hostSlots:{}, hostContext:{ taskId:item.id, onFeedback:todayBatchesOnFeedback } }
      );
    }catch(e){
      view = document.createElement('div');
      view.className = 'card';
      view.textContent = '这张卡暂时无法展示';
    }
    slot.appendChild(view);
    /* A3 消费面：把批次条目挂在卡片根上——web.open 拦截器靠它拿真实任务 id 走服务端动作审批 */
    try { view.__batchItem = item; } catch(ignore){}
    todayBatchesDecorateCard(slot, view, item);
  }
  /* ---------- A-K2/A-K3：批次卡收口（宿主后处理，渲染器不动） ----------
     四态分清：加载（骨架）/ 空数据（todayBatchesEmpty）/ 失败（todayBatchesError + 重试）/ 未启用（demo.feature_disabled → 旧卡片流）。
     卡片七要素补最缺的：副标题 / 右上 ⋯ 菜单 / 左侧竖条——全部只用真实数据，缺的字段不占位不编。
     「问问 明天」绑定真实卡片对象：真实任务 id + 标题带进对话输入框（与 performCardAction 的 reply 同一口径）。
     证据空块清理：渲染器边界（依据条目无文字 / 来源无文字 / 空结论段）在这里补一刀，不显示空「依据」。 */
  function todayBatchesAccentForKind(kind){
    var map = { task:'#0a84ff', brief:'#30d158', news:'#ff9f0a', insight:'#5e5ce6', reminder:'#ff375f', memo:'#64d2ff' };
    return Object.prototype.hasOwnProperty.call(map, kind) ? map[kind] : null;
  }
  function todayBatchesCleanFakeEvidence(root){
    var bases = root.querySelectorAll('.card-v2-evidence-details');
    Array.prototype.forEach.call(bases, function(d){
      var ul = d.querySelector('ul.card-v2-evidence-basis');
      if(!ul || !ul.querySelector('li')){ if(d.parentNode){ d.parentNode.removeChild(d); } }
    });
    var srcs = root.querySelectorAll('.card-v2-evidence-source');
    Array.prototype.forEach.call(srcs, function(s){
      if((s.textContent || '').indexOf('：') === -1){ if(s.parentNode){ s.parentNode.removeChild(s); } }
    });
    var rows = root.querySelectorAll('.card-v2-evidence-sources');
    Array.prototype.forEach.call(rows, function(r){
      if(r.children.length <= 1){ if(r.parentNode){ r.parentNode.removeChild(r); } }
    });
    var bodies = root.querySelectorAll('.card-v2-body .card-v2-text');
    Array.prototype.forEach.call(bodies, function(p){
      if(!(p.textContent || '').trim()){ if(p.parentNode){ p.parentNode.removeChild(p); } }
    });
    var ev = root.querySelector('.card-v2-evidence');
    if(ev && !ev.children.length && ev.parentNode){ ev.parentNode.removeChild(ev); }
  }
  function todayBatchesSubtitleText(item){
    var parts = [];
    var timing = (item && item.card && item.card.migration && item.card.migration.timing && item.card.migration.timing.label) || (item && item.calendarLabel) || '';
    if(typeof timing === 'string' && timing.trim()){ parts.push(timing.trim()); }
    var behavior = item && item.behaviorLabel;
    if(typeof behavior === 'string' && behavior.trim()){ parts.push(behavior.trim()); }
    return parts.join(' · ');
  }
  function todayBatchesAsk(item){
    var inp = document.getElementById('composerInput');
    if(!inp){ return; }
    if(inp.value.trim()){ showToast('输入框已有草稿，请先发送或保存，再问问'); return; }
    var title = (item && (item.title || (item.card && item.card.name))) || '';
    var parts = [];
    if(title){ parts.push('关于「' + title + '」'); }
    if(item && item.id){ parts.push('（任务 ' + item.id + '）'); }
    closeSubs(); goTab('chat'); closeDrawer();
    inp.value = parts.length ? parts.join('') + '：' : '';
    autoGrow(); inp.focus();
    showToast('已带上这张卡片，接着问就行');
  }
  function todayBatchesAddAsk(root, item){
    var wrap = document.createElement('div');
    wrap.className = 'card-v2-actions tb-ask-wrap';
    wrap.setAttribute('data-mount', 'footer');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'card-v2-action tb-ask';
    btn.textContent = '问问明天';
    btn.setAttribute('aria-label', '问问明天：关于「' + ((item && (item.title || (item.card && item.card.name))) || '这张卡片') + '」');
    btn.addEventListener('click', function(){ todayBatchesAsk(item); });
    wrap.appendChild(btn);
    var feedback = root.querySelector('.card-v2-feedback');
    if(feedback){ root.insertBefore(wrap, feedback); } else { root.appendChild(wrap); }
  }
  function todayBatchesAddMenu(slot, root, item){
    var titleSec = root.querySelector('.card-v2-title');
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tb-more';
    btn.setAttribute('aria-label', '这张卡片的更多操作');
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    btn.textContent = '⋯';
    var menu = document.createElement('div');
    menu.className = 'tb-more-menu';
    menu.hidden = true;
    menu.setAttribute('role', 'menu');
    var items = 0;
    function menuItem(label, onClick){
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'menuitem');
      b.textContent = label;
      b.addEventListener('click', function(){
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
        onClick();
      });
      menu.appendChild(b);
      items += 1;
    }
    function findAction(label){
      var acts = root.querySelectorAll('.card-v2-action');
      for(var i = 0; i < acts.length; i++){
        if((acts[i].textContent || '').indexOf(label) === 0){ return acts[i]; }
      }
      return null;
    }
    /* 【兜底·真实回退】菜单项全部落到真实动作：优先点渲染器已渲染的真实按钮（走真实事件链），没有按钮时才用本机真实数据 */
    var reply = findAction('回应这件事');
    var open = findAction('打开来源');
    if(reply){ menuItem('回应这件事', function(){ reply.click(); }); }
    if(open){
      menuItem('打开来源', function(){ open.click(); });
    }else{
      var src = item && item.brief && item.brief.source && item.brief.source.url;
      if(typeof src === 'string' && /^https?:\/\//i.test(src)){ menuItem('打开来源', function(){ window.open(src, '_blank', 'noopener,noreferrer'); }); }
    }
    ['useful','not_interested','report'].forEach(function(k){
      var fb = root.querySelector('.card-v2-feedback-btn[data-feedback="' + k + '"]');
      if(fb && !fb.disabled){
        menuItem(k === 'useful' ? '有用' : (k === 'not_interested' ? '不感兴趣' : '反馈问题'), function(){ fb.click(); });
      }
    });
    if(!items){ return; }
    if(titleSec){ titleSec.appendChild(btn); }
    else { btn.style.position = 'absolute'; btn.style.top = '10px'; btn.style.right = '10px'; root.appendChild(btn); }
    slot.appendChild(menu);
    btn.addEventListener('click', function(ev){
      ev.stopPropagation();
      var willOpen = menu.hidden;
      var host = slot.closest ? (slot.closest('#todayBatchesList') || document) : document;
      Array.prototype.forEach.call(host.querySelectorAll('.tb-more-menu:not([hidden])'), function(m){ m.hidden = true; });
      Array.prototype.forEach.call(host.querySelectorAll('.tb-more'), function(b){ b.setAttribute('aria-expanded', 'false'); });
      if(willOpen){ menu.hidden = false; btn.setAttribute('aria-expanded', 'true'); }
    });
  }
  var fcMenuOutsideBound = false;
  function bindCardMenuOutsideClose(){
    if(fcMenuOutsideBound || typeof document === 'undefined' || !document.addEventListener){ return; }
    fcMenuOutsideBound = true;
    document.addEventListener('click', function(ev){
      var t = ev.target;
      if(t && t.closest && t.closest('.fc-more-wrap, .tb-more, .tb-more-menu')){ return; }
      $$('.fc-more-menu:not([hidden]), .tb-more-menu:not([hidden])').forEach(function(m){ m.hidden = true; });
      $$('[data-fc-more], .tb-more').forEach(function(b){ b.setAttribute('aria-expanded','false'); });
    });
    document.addEventListener('keydown', function(ev){
      if(ev.key !== 'Escape'){ return; }
      $$('.fc-more-menu:not([hidden]), .tb-more-menu:not([hidden])').forEach(function(m){ m.hidden = true; });
      $$('[data-fc-more], .tb-more').forEach(function(b){ b.setAttribute('aria-expanded','false'); });
    });
  }
  function todayBatchesDecorateCard(slot, view, item){
    var root = view;
    if(!root || !root.classList || !root.classList.contains('card-v2')){ return; }
    todayBatchesCleanFakeEvidence(root);
    /* 左侧竖条：按 kind 上色；卡片自带 accent 类时尊重原样 */
    var kind = root.getAttribute('data-kind') || '';
    var hasAccent = false;
    for(var i = 0; i < root.classList.length; i++){
      if(root.classList[i].indexOf('card-v2-accent-') === 0){ hasAccent = true; break; }
    }
    if(!hasAccent){
      var accent = todayBatchesAccentForKind(kind);
      if(accent){ root.style.setProperty('--cv-accent', accent); }
    }
    /* 副标题：只有真实数据（批次日期标签 / 行为标签）才插入 */
    var sub = todayBatchesSubtitleText(item);
    if(sub){
      var sec = document.createElement('section');
      sec.className = 'card-v2-subtitle';
      sec.setAttribute('role', 'subtitle');
      var sp = document.createElement('p');
      sp.className = 'card-v2-text';
      sp.textContent = sub;
      sec.appendChild(sp);
      var titleEl = root.querySelector('.card-v2-title');
      if(titleEl && titleEl.nextSibling){ root.insertBefore(sec, titleEl.nextSibling); }
      else if(root.firstChild){ root.insertBefore(sec, root.firstChild); }
      else { root.appendChild(sec); }
    }
    bindCardMenuOutsideClose();
    todayBatchesAddMenu(slot, root, item);
    todayBatchesAddAsk(root, item);
    /* lead 真机修正（PR#35 验收）：beta05 真实 card-v2 的动作没有 is-primary 标（renderer 只在 variant=primary 时加），
       且 html.lite 规则把「非 is-primary」的动作一律变灰底 → 真机主/次按钮看起来一样（「回应这件事」与「问问明天」同灰底）。
       把主操作容器（非 tb-ask-wrap）里首个非危险动作标为 is-primary：主按钮实心 brand、问问明天保持次按钮/反馈 ghost。
       只加 class，不改任何 handler/动作/hooks。 */
    try {
      var mainActs = root.querySelector('.card-v2-actions:not(.tb-ask-wrap)');
      if (mainActs && !mainActs.querySelector('.card-v2-action.is-primary')) {
        var firstMain = mainActs.querySelector(':scope > .card-v2-action:not(.tb-ask):not(.is-red):not(.is-primary)');
        if (firstMain) firstMain.classList.add('is-primary');
      }
    } catch (e) {}
  }
  function todayBatchesCreateGroup(group){
    var section = document.createElement('section');
    section.className = 'tb-group';
    section.setAttribute('aria-label', group.label + '的卡片批次');
    var head = document.createElement('div');
    head.className = 'tb-head';
    var label = document.createElement('h2');
    label.className = 'tb-label';
    label.textContent = group.label;
    head.appendChild(label);
    var dateText = todayBatchesFmtDay(group.dayKey);
    if(dateText){
      var date = document.createElement('span');
      date.className = 'tb-date';
      date.textContent = dateText;
      head.appendChild(date);
    }
    var count = document.createElement('span');
    count.className = 'tb-count';
    count.textContent = group.items.length + ' 张';
    head.appendChild(count);
    section.appendChild(head);
    var grid = document.createElement('div');
    grid.className = 'tb-cards';
    group.items.forEach(function(item){
      if(!item || item.suppressed === true){ return; }
      var slot = document.createElement('div');
      slot.className = 'tb-slot';
      todayBatchesRenderCard(slot, item);
      grid.appendChild(slot);
    });
    section.appendChild(grid);
    if(group.hasMore){
      var actions = document.createElement('div');
      actions.className = 'tb-actions';
      var more = document.createElement('button');
      more.className = 'btn btn-ghost';
      more.type = 'button';
      more.textContent = '加载更多';
      more.setAttribute('aria-label', group.label + ' 加载更多卡片');
      more.addEventListener('click', function(){ todayBatchesLoadMore(more); });
      actions.appendChild(more);
      section.appendChild(actions);
    }
    return section;
  }
  function todayBatchesRender(){
    var host = document.getElementById('todayBatchesList');
    if(!host){ return; }
    host.innerHTML = '';
    todayBatchesGroups.forEach(function(group){
      host.appendChild(todayBatchesCreateGroup(group));
    });
    var total = 0;
    todayBatchesGroups.forEach(function(g){ total += g.items.length; });
    var meta = document.getElementById('todayBatchesMeta');
    if(meta){
      var bits = [];
      if(todayBatchesServerTime){ bits.push('更新于 ' + todayBatchesFmtTime(todayBatchesServerTime)); }
      if(todayBatchesLoaded){ bits.push('共 ' + total + ' 张卡片'); }
      meta.textContent = bits.join(' · ');
    }
    /* A-K2：AI 内容免责声明——只在确有卡片内容时显示，加载/空/失败/未启用都不显示 */
    var disc = document.getElementById('todayBatchesDisclaimer');
    if(disc){ disc.hidden = !(todayBatchesLoaded && total > 0); }
    var anyMore = todayBatchesGroups.some(function(g){ return g.hasMore; });
    var older = document.getElementById('todayBatchesOlderWrap');
    if(older){ older.hidden = !(todayBatchesLoaded && todayBatchesHasMore && !anyMore); }
    var olderBtn = document.getElementById('todayBatchesOlderBtn');
    if(olderBtn){ olderBtn.disabled = todayBatchesLoading; olderBtn.textContent = todayBatchesLoading ? '加载中…' : '加载更早批次'; }
  }
  function todayBatchesShowContent(){
    todayBatchesShow('todayBatchesSkeleton', false);
    todayBatchesShow('todayBatchesError', false);
    todayBatchesShow('todayBatchesEmpty', todayBatchesLoaded && todayBatchesGroups.length === 0);
    todayBatchesRender();
  }
  function todayBatchesMerge(batches, append){
    if(!append){ todayBatchesGroups = []; }
    (batches || []).forEach(function(batch){
      if(!batch || typeof batch.dayKey !== 'string'){ return; }
      var target = null;
      for(var i = 0; i < todayBatchesGroups.length; i++){
        if(todayBatchesGroups[i].dayKey === batch.dayKey){ target = todayBatchesGroups[i]; break; }
      }
      var items = Array.isArray(batch.items) ? batch.items : [];
      if(target){
        target.items = target.items.concat(items);
        target.hasMore = batch.hasMore === true;
        target.batchId = batch.batchId || target.batchId;
        target.count += items.length;
      }else{
        todayBatchesGroups.push({
          dayKey:batch.dayKey,
          label:(typeof batch.label === 'string' && batch.label) ? batch.label : '更早',
          batchId:batch.batchId || null,
          items:items.slice(),
          hasMore:batch.hasMore === true,
          count:items.length
        });
      }
    });
  }
  var todayBatchesDisabled = false; /* 本会话已确认未启用：不再重复请求，显式刷新（force）才重试 */
  function todayBatchesFetch(cursor){
    var q = '?limit=5' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    return TomorrowAPI.getResult('/api/tomorrow/feed/batches' + q);
  }
  function todayBatchesErrorKind(result){
    var data = (result && result.data) || {};
    var code = data.code || '';
    if(result.status === 409 || code === 'feed_batches.snapshot_changed'){ return 'conflict'; }
    if(result.status === 410 || code === 'feed_batches.cursor_expired' || code === 'feed_batches.invalid_cursor'){ return 'conflict'; }
    if(result.status === 404 && (code === 'feed_batches.disabled' || code === 'demo.feature_disabled')){ return 'disabled'; }
    return 'failure';
  }
  function todayBatchesFailText(result){
    if(!result || result.status === 0){ return '连不上服务，请检查网络后重试。'; }
    if(result.status === 401){ return '登录状态失效，请重新登录后再试。'; }
    return '服务暂时不可用（HTTP ' + result.status + '），稍后再试。';
  }
  function todayBatchesShowError(message){
    todayBatchesShow('todayBatchesSkeleton', false);
    todayBatchesShow('todayBatchesEmpty', false);
    todayBatchesShow('todayBatchesOlderWrap', false);
    var text = document.getElementById('todayBatchesErrorText');
    if(text && message){ text.textContent = message; }
    todayBatchesShow('todayBatchesError', true);
    var meta = document.getElementById('todayBatchesMeta');
    if(meta){ meta.textContent = '批次流暂时打不开'; }
  }
  function todayBatchesFallback(){
    /* 批次流未启用（demo.feature_disabled 或本地未连服务）：静默回落到旧 #todayCards。这是「未启用」态，与「失败」态分开显示。 */
    todayBatchesShow('todayBatches', false);
    var box = document.getElementById('todayCards');
    if(box){ box.hidden = false; }
  }
  function todayBatchesShowConflict(){
    todayBatchesShow('todayBatchesSkeleton', false);
    todayBatchesShow('todayBatchesError', false);
    todayBatchesShow('todayBatchesEmpty', false);
    var text = document.getElementById('todayBatchesConflictText');
    if(text){ text.textContent = '内容有更新，请刷新后查看最新批次。'; }
    todayBatchesShow('todayBatchesBanner', true);
    var meta = document.getElementById('todayBatchesMeta');
    if(meta){ meta.textContent = '内容有更新，请刷新后查看最新批次。'; }
  }
  function todayBatchesLoadFirst(force){
    if(todayBatchesDisabled && !force){ todayBatchesFallback(); return Promise.resolve(false); }
    if(force){ todayBatchesDisabled = false; }
    if(todayBatchesLoading){ return Promise.resolve(false); }
    if(todayBatchesLoaded && !force){ todayBatchesShowContent(); return Promise.resolve(true); }
    var section = document.getElementById('todayBatches');
    var box = document.getElementById('todayCards');
    if(!section || !box){ return Promise.resolve(false); }
    if(!window.CardV2Renderer || typeof window.CardV2Renderer.renderEnvelope !== 'function'){ return Promise.resolve(false); }
    if(typeof apiOn === 'function' && !apiOn()){ return Promise.resolve(false); }
    todayBatchesLoading = true;
    todayBatchesGroups = [];
    todayBatchesCursor = null;
    todayBatchesHasMore = false;
    todayBatchesLoaded = false;
    todayBatchesServerTime = null;
    todayBatchesShow('todayBatchesBanner', false);
    todayBatchesShow('todayBatchesError', false);
    todayBatchesShow('todayBatchesEmpty', false);
    todayBatchesShow('todayBatchesOlderWrap', false);
    box.hidden = true;
    section.hidden = false;
    todayBatchesShow('todayBatchesSkeleton', true);
    var meta = document.getElementById('todayBatchesMeta');
    if(meta){ meta.textContent = '正在加载批次…'; }
    var seq = ++todayBatchesLoadSeq;
    function settle(result){
      if(seq !== todayBatchesLoadSeq){ return true; } /* 已被更新的一次加载取代，旧响应不覆盖新状态 */
      todayBatchesLoading = false;
      if(result.ok && result.data && Array.isArray(result.data.batches)){
        todayBatchesMerge(result.data.batches, false);
        todayBatchesCursor = result.data.nextCursor || null;
        todayBatchesHasMore = result.data.hasMore === true;
        todayBatchesLoaded = true;
        todayBatchesServerTime = result.data.serverTime || null;
        todayBatchesShowContent();
        return true;
      }
      if(todayBatchesErrorKind(result) === 'conflict'){ todayBatchesShowConflict(); return false; }
      if(todayBatchesErrorKind(result) === 'disabled'){ todayBatchesDisabled = true; todayBatchesFallback(); return false; }
      todayBatchesShowError(todayBatchesFailText(result));
      return false;
    }
    return todayBatchesFetch(null).then(function(result){
      /* 2026-12-14：网络中断/5xx 属瞬时错误，自动重试一次再显示"连不上服务"（首屏别吓用户） */
      if(!result.ok && (result.status === 0 || result.status >= 500)){
        return new Promise(function(resolve){ setTimeout(resolve, 700); })
          .then(function(){ if(seq !== todayBatchesLoadSeq){ return true; } return todayBatchesFetch(null); })
          .then(function(retry){ return settle(retry); });
      }
      return settle(result);
    });
  }
  function todayBatchesLoadMore(trigger){
    if(todayBatchesLoading || !todayBatchesHasMore || !todayBatchesCursor){ return; }
    todayBatchesLoading = true;
    var buttons = document.querySelectorAll('.tb-actions .btn, #todayBatchesOlderBtn');
    Array.prototype.forEach.call(buttons, function(b){ b.disabled = true; b.dataset.idleText = b.textContent; b.textContent = '加载中…'; });
    todayBatchesFetch(todayBatchesCursor).then(function(result){
      todayBatchesLoading = false;
      Array.prototype.forEach.call(buttons, function(b){
        b.disabled = false;
        b.textContent = b.dataset.idleText || (b.id === 'todayBatchesOlderBtn' ? '加载更早批次' : '加载更多');
      });
      if(result.ok && result.data && Array.isArray(result.data.batches)){
        todayBatchesMerge(result.data.batches, true);
        todayBatchesCursor = result.data.nextCursor || null;
        todayBatchesHasMore = result.data.hasMore === true;
        todayBatchesShowContent();
        if(trigger && typeof trigger.scrollIntoView === 'function'){ trigger.scrollIntoView({ block:'nearest' }); }
        return;
      }
      if(todayBatchesErrorKind(result) === 'conflict'){ todayBatchesShowConflict(); return; }
      showToast('加载更多失败，请稍后重试');
    });
  }
  function renderTodayBatches(){
    /* 供 renderToday() 调用：首次拉取，之后只重渲染缓存。失败显示失败态（可重试）；未启用静默回落到旧卡片流。 */
    todayBatchesBindQuick();
    todayBatchesLoadFirst(false);
  }
  function todayBatchesBindQuick(){
    if(todayBatchesBound){ return; }
    todayBatchesBound = true;
    var quick = document.getElementById('todayQuick');
    if(quick){
      var chips = quick.querySelectorAll('[data-today-quick]');
      Array.prototype.forEach.call(chips, function(chip){
        chip.addEventListener('click', function(){
          var text = chip.getAttribute('data-today-quick') || '';
          goTab('chat');
          var inp = document.getElementById('composerInput');
          if(inp){
            inp.value = text;
            setTimeout(function(){ inp.focus(); }, 120);
          }
        });
      });
    }
    var refresh = document.getElementById('todayBatchesConflictRefresh');
    if(refresh){ refresh.addEventListener('click', function(){ todayBatchesLoadFirst(true); }); }
    var retry = document.getElementById('todayBatchesRetry');
    if(retry){ retry.addEventListener('click', function(){ todayBatchesLoadFirst(true); }); }
    var older = document.getElementById('todayBatchesOlderBtn');
    if(older){ older.addEventListener('click', function(){ todayBatchesLoadMore(older); }); }
    var emptyChat = document.getElementById('todayBatchesEmptyChat');
    if(emptyChat){ emptyChat.addEventListener('click', function(){ goTab('chat'); }); }
    /* ⋯ 菜单：点菜单外任意处收起（卡片内点击由菜单自身逻辑处理） */
    document.addEventListener('click', function(e){
      var menus = document.querySelectorAll('.tb-more-menu:not([hidden])');
      Array.prototype.forEach.call(menus, function(m){
        var host = m.parentNode;
        if(host && host.contains(e.target)){ return; }
        m.hidden = true;
        if(host){ var b = host.querySelector('.tb-more'); if(b){ b.setAttribute('aria-expanded', 'false'); } }
      });
    });
  }
  /* 五层卡片动作：chat.composer.fill 由宿主接管（填对话输入框并切到对话页）；web.open 由渲染器默认走 window.open；connector.navigate 按契约只在配置页处理，本页不接管。 */
  document.addEventListener('card-v2:composer-fill', function(e){
    var text = (e.detail && e.detail.payload && e.detail.payload.text) || '';
    if(!text){ return; }
    goTab('chat');
    var inp = document.getElementById('composerInput');
    if(inp){
      inp.value = text;
      setTimeout(function(){ inp.focus(); }, 120);
    }
  });
  /* A3 消费面：五层卡 web.open（L3）一律走服务端动作审批——拦截渲染器默认的 window.open
     （preventDefault），先 prepare；服务端回 confirmationRequired（pending_confirmation，无回执）→
     调渲染器把被点按钮原位换成「确认打开链接」+链接预览；确认点击 → stage:'confirm' consent:true
     → 拿 prepared 回执再执行 + ack。渲染器缺位/缺任务编号时 fail-closed，绝不直接开链接。 */
  document.addEventListener('card-v2:web-open', function(e){
    var detail=(e && e.detail) || {};
    var button=detail.element;
    if(!button || !button.classList || !button.classList.contains('card-v2-action')){ return; }
    e.preventDefault();
    var root=button.closest ? button.closest('.card-v2') : null;
    var item=root && root.__batchItem;
    var taskId=item && item.id;
    if(!taskId){ showToast("这张卡缺少任务编号，动作未执行"); return; }
    performCardAction({taskId:taskId,id:taskId}, "open", function(pending){
      mountCardConfirm(pending, button, (detail.payload && detail.payload.url) || "", "确认打开链接");
    }, {deferPopup:true});
  });
  window.__tmCardAction = performCardAction; window.__tmReloadHistory = function(convId){ if(!streaming && (!convId || convId === S.activeConv)){ loadConvHistory(S.activeConv); } }; /* 后台任务结果回到对话后重读历史（tomorrow-agent-tasks.js） */
  /* ---------- 任务 B 片段 ② 结束 ---------- */
  function renderSilence(){
    var counts = $("#silenceCounts"), list = $("#silenceList");
    if(!counts || !list){ return; }
    var pushed = S.cards.filter(function(c){ return c.decision === "now" || c.decision === "reform"; }).length; /* 只计数，不出百分比 */
    /* A6：压下的拆成两格，每个数字都对应下面看得见的内容——延后存着（later 卡）/ 不给只留痕（drop 卡 + 沉默项） */
    var heldLater = S.cards.filter(function(c){ return c.decision === "later"; }).length;
    var heldDrop = S.silence.length + S.cards.filter(function(c){ return c.decision === "drop"; }).length;
    counts.innerHTML = '<div class="c"><b>' + (pushed + heldLater + heldDrop) + '</b><span>看到</span></div>' +
      '<div class="c"><b>' + pushed + '</b><span>现在给你</span></div>' +
      '<div class="c"><b>' + heldLater + '</b><span>晚点再说</span></div>' +
      '<div class="c"><b>' + heldDrop + '</b><span>没打扰你</span></div>';
    list.innerHTML = "";
    renderHeldGroups(list);
    S.silence.forEach(function(it){
      var el = document.createElement("div");
      el.className = "silence-item";
      el.innerHTML = '<p class="t">' + esc(it.t) + '</p><p class="r">' + esc(it.r) + '</p>' +
        (it.wake ? '<button class="wake" type="button">这条其实该告诉我</button>' : '');
      var w = $(".wake", el);
      if(w){ w.addEventListener("click", function(){
        S.cards.unshift({ id:"card-wake" + Date.now(), title:it.t, decision:"now", timeLabel:"你刚唤醒的",
          reason:"你说这条其实该告诉你，我照办，并记下这类以后直接给。",
          inputs:(function(){ var m = brainMatch(it.t + " " + it.r); return {capacity:"够", context:m.context, relation:m.relation, timing:"合适"}; })(),
          conclusion:it.r, basis:"来自“今天压下的”留痕，你手动唤醒", uncertain:"信号仍然只有一条，结论请谨慎看。", sources:["沉默记录 · 今天"] });
        S.silence = S.silence.filter(function(x){ return x !== it; });
        save(); renderToday();
        showToast("已提前到现在，并记下这类以后直接告诉你");
      }); }
      list.appendChild(el);
    });
    if(!S.silence.length && !heldRemote().length){ list.innerHTML = '<p class="empty-note">今天没有压下的候选，都已经给你了。</p>'; }
  }
  var HELD_TITLE = { TIMING_NO:"现在不方便，晚点再说", CAP_OVER:"此刻装不下，晚点再说", CTX_MISMATCH:"换个场合再给你", USER_DEFERRED:"你说晚点再说",
    REL_TOO_FAR:"关系还远，先不打扰", USER_MARKED:"你说不感兴趣的", SUPPRESSED:"你说过别再提的", EXEC_FAILED:"这次没办成" };
  var cardReasonLabels = {};
  function withdrawFeedback(id){
    var path = "/api/tomorrow/feedback";
    // Keep generated IDs on the existing route. Send legacy or URL-sensitive IDs verbatim in JSON.
    if(typeof id === "string" && id.length <= 128 && /^[a-z0-9][a-z0-9_\/-]*$/i.test(id)){
      return apiSend("DELETE", path + "/" + encodeURIComponent(id));
    }
    return apiSend("DELETE", path, { id:id });
  }
  function appendCardReasonPicker(el){
    if(!Object.keys(cardReasonLabels).length){ return; }
    var select = document.createElement("select");
    select.dataset.cardReason = "";
    select.setAttribute("aria-label", "忽略或不感兴趣的原因（可选）");
    select.add(new Option("反馈原因（可选）", ""));
    Object.keys(cardReasonLabels).forEach(function(code){ select.add(new Option(cardReasonLabels[code], code)); });
    el.prepend(select);
  }
  function selectedReason(el){
    var select = el.querySelector("[data-card-reason]");
    return select && select.value || undefined;
  }
  function appendReasonLabels(el, items){
    items.filter(function(f){ return f.reasonLabel; }).forEach(function(f){
      var note = document.createElement("p");
      note.className = "small";
      note.textContent = (f.kind === "dismiss" ? "忽略" : "不感兴趣") + "的原因：" + f.reasonLabel;
      el.appendChild(note);
    });
  }
  function appendCardFeedbackControls(el, c){
    var items = c.feedbackItems || [];
    if(!items.length){ return; }
    appendReasonLabels(el, items);
    if(!["dismiss","not_interested"].every(function(kind){ return items.some(function(f){ return f.kind === kind; }); })){
      appendCardReasonPicker(el);
    }
    var labels = { not_interested:"不感兴趣", dismiss:"忽略", rating:"评价", reaction:"表情" };
    function button(label, run){
      var b = document.createElement("button");
      b.className = "wake"; b.type = "button"; b.textContent = label;
      b.addEventListener("click", function(){
        b.disabled = true;
        run().catch(function(){ showToast("操作失败，请重试"); }).finally(function(){ b.disabled = false; });
      });
      el.appendChild(b);
      return b;
    }
    function undo(records){
      return Promise.all(records.map(function(f){
        return withdrawFeedback(f.id);
      })).then(function(results){
        var failed = results.find(function(r){ return !r.ok; });
        showToast(failed ? "未能全部撤回：" + apiErr(failed) : "已撤回所选反馈");
        refreshMain(["page-today"]);
      });
    }
    items.forEach(function(f){
      var b = button("撤回「" + (labels[f.kind] || "反馈") + "」", function(){ return undo([f]); });
      b.setAttribute("data-withdraw-feedback", f.id);
    });
    ["not_interested", "dismiss"].forEach(function(kind){
      if(items.some(function(f){ return f.kind === kind; })){ return; }
      var b = button(labels[kind], function(){ return remoteCardFeedback(c, labels[kind], selectedReason(el)); });
      b.setAttribute("data-feed", labels[kind]);
    });
    if(items.length > 1){ button("撤回我的反馈（全部）", function(){ return undo(items); }); }
  }
  function renderHeldGroups(list){
    var held = heldRemote(); if(!held.length){ return; }
    var order = Object.keys(HELD_TITLE), groups = {};
    held.forEach(function(c){ var g = c.group || (c.decision === "later" ? "USER_DEFERRED" : "USER_MARKED"); (groups[g] = groups[g] || []).push(c); });
    order.concat(Object.keys(groups).filter(function(g){ return order.indexOf(g) < 0; })).forEach(function(g){
      if(!groups[g]){ return; }
      var sec = document.createElement("div"); sec.className = "held-group"; sec.setAttribute("data-held-group", g);
      sec.innerHTML = '<p class="layer-lab" style="margin-top:10px">' + esc(HELD_TITLE[g] || g) + ' · ' + groups[g].length + '</p>';
      groups[g].forEach(function(c){
        var el = document.createElement("div"); el.className = "silence-item"; el.setAttribute("data-held-id", c.id);
        el.innerHTML = '<p class="t">' + esc(c.title) + '</p><p class="r">' +
          (c.deliveryAction === 'wait' ? '等待 · ' : '') +
          (c.timeLabel ? esc(c.timeLabel) + ' · ' : '') + esc(c.reason) + '</p>';
        var act = null;
        if((c.feedbackItems || []).length){ appendCardFeedbackControls(el, c); }
        if(g === "SUPPRESSED"){
          if(c.suppressionId){ act = ["撤回屏蔽", function(){ return apiSend("DELETE", "/api/tomorrow/taboos?id=" + encodeURIComponent(c.suppressionId)); }, "已撤回屏蔽"]; }
        }
        else if(g === "USER_DEFERRED"){ act = ["现在就看", function(){ return remoteCardAct(c, "wake"); }, null]; }
        else if(g !== "EXEC_FAILED" && !(g === "USER_MARKED" && (c.feedbackItems || []).length)){ act = ["现在就看", function(){ return apiSend("POST", "/api/tomorrow/feed/wake", { taskId: c.taskId || c.id }); }, "今天照办，明天恢复按参数判断"]; }
        if(act){
          var b = document.createElement("button"); b.className = "wake"; b.type = "button"; b.textContent = act[0];
          b.addEventListener("click", function(){
            b.disabled = true;
            Promise.resolve(act[1]()).then(function(r){
              var rs = Array.isArray(r) ? r : [r], bad = rs.filter(function(x){ return x && x.ok === false; })[0];
              if(bad){ b.disabled = false; showToast("没成功：" + apiErr(bad)); return; }
              if(act[2]){ showToast(act[2]); }
              refreshMain(["page-today"]);
            });
          });
          el.appendChild(b);
        }
        bindCardMenuOutsideClose();
    appendBrakeControls(el, c); /* 批次3 ②：held 任务在「今天压下的」里可直接纠正/撤回纠正 */
        sec.appendChild(el);
      });
      list.appendChild(sec);
    });
  }
  function renderRef(){
    var body = $("#refBody"), count = $("#refCount");
    if(!body){ return; }
    var items = [];
    if(S.ref.schedule.length){
      items.push({ t:"参考 · 今天 " + S.ref.schedule.length + " 个日程", d:S.ref.schedule.map(function(x){ return x.t + " " + x.n; }).join("、") + "。时间以日历为准，有变化在对话里告诉我就行。" });
    }
    if(S.ref.sleep.text){ items.push({ t:"参考 · " + S.ref.sleep.text, d:S.ref.sleep.note }); }
    if(S.ref.weather.text){ items.push({ t:"参考 · 天气 " + S.ref.weather.text, d:S.ref.weather.note }); }
    if(count){ count.textContent = items.length + " 条"; }
    if(!items.length){
      body.innerHTML = '<p class="empty-note">还没有参考数据。日程、天气这类接进来后会出现在这里——只是参考，不会变成任务。</p>';
      return;
    }
    body.innerHTML = items.map(function(it){
      return '<div class="ref-item"><span class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg></span><span><b>' + esc(it.t) + '</b><span>' + esc(it.d) + '</span></span></div>';
    }).join("");
  }
  /* ================= B2 双模式 · 34 张卡 ================= */
  /* 双模式对照的消息流：纯净版不预置演示卡。条目由后端（/api/cards）或真实消息流填充，
     结构为 { id, t, imp, cap, rel, ctx[], src, body }，judge34 按同一条判断链出四态。 */
  var CARDS34 = [];
  var CAP_RANK = { low:1, mid:2, high:3 }, CAP_LEVEL = { ok:3, tight:2, full:1 };
  var REL_RANK = { core:3, mid:2, low:1 };
  function judge34(c){
    /* B2 判断链（顺序即优先级）：关系 → 时机 → 容量 → 情境 → 容量偏紧。
       参数不写死：从“认识我”的维度和此刻时间推导——精力维度说上午高傍晚低，
       15 点后容量按“紧”算；关系只推核心+经常层，陌生层不给；夜间且开了不推新卡，时机算不行。 */
    var hour = new Date().getHours();
    var capLimit = (hour >= 15 || hour < 8) ? CAP_LEVEL.tight : CAP_LEVEL.ok;
    var tight = capLimit === CAP_LEVEL.tight;
    var relLimit = REL_RANK.mid;
    var timingNo = S.prefs.quietNight && (hour >= 22 || hour < 7);
    var ctxNow = (hour >= 9 && hour < 19) ? "工作" : "居家";
    if(REL_RANK[c.rel] < relLimit){ return { v:"drop", why:"关系太远——此刻只看核心与经常层，这条属于偶尔层" }; }
    if(timingNo){ return { v:"later", why:"现在是安静时段（你开了“晚上 10 点后不推”）——延后到" + deferLabel() + "，不会丢" }; }
    if(CAP_RANK[c.cap] > capLimit){
      return c.imp === "high" ? { v:"reform", why:"超出此刻容量，但内容重要——改成一句话摘要" } : { v:"later", why:"超出此刻容量——延后到你有余力时" };
    }
    if(c.ctx.indexOf(ctxNow) < 0){
      return c.imp === "high" ? { v:"reform", why:"情境是「" + c.ctx.join("/") + "」而你在" + ctxNow + "，但内容重要——压成一句提示" } : { v:"later", why:"情境不匹配（属于" + c.ctx.join("/") + "）——换个场合再给" };
    }
    if(tight && c.imp !== "high"){ return { v:"reform", why:"容量偏紧——只留要点，细节收进入口" }; }
    return { v:"now", why:"信息、人、时刻三者都合适" };
  }
  var V34 = { now:{cls:"tag-now", label:"现在给"}, reform:{cls:"tag-reform", label:"改形态"}, later:{cls:"tag-later", label:"延后"}, drop:{cls:"tag-skip", label:"不给"} };
  var c34Expanded = false;
  function render34(){
    var box = $("#cards34"), stats = $("#modeStats");
    var bT = $("#modeToday"), bM = $("#modeTomorrow");
    if(!box){ return; }
    if(bT){ bT.classList.toggle("on", S.mode34 === "td"); }
    if(bM){ bM.classList.toggle("on", S.mode34 === "tm"); }
    if(!CARDS34.length){
      box.innerHTML = '<p class="empty-note">还没有消息流进来。有了之后，同一批卡会在这里分别按「原版」和「Tomorrow」两种方式判断一遍。</p>';
      if(stats){ stats.innerHTML = "还没有数据可比。"; }
      return;
    }
    var counts = { now:0, reform:0, later:0, drop:0 };
    var items = [];
    CARDS34.forEach(function(c){
      if(S.mode34 === "td"){
        items.push('<div class="c34"><div class="r1"><span class="tt">' + esc(c.t) + '</span><span class="tag tag-now">推送</span></div>' +
          '<p class="body">' + esc(c.body) + '</p><p class="why">原版只看信息本身：重要度 ' + c.imp + '，一律直接推。</p></div>');
        return;
      }
      var r = judge34(c);
      counts[r.v]++;
      var diff = r.v !== "now" ? '<span class="diff">与原版不同</span>' : '';
      if(r.v === "drop"){
        items.push('<div class="c34 dropped"><div class="r1"><span class="tt">' + esc(c.t) + '</span>' + diff + '<span class="tag ' + V34[r.v].cls + '">' + V34[r.v].label + '</span></div>' +
          '<p class="why">' + esc(r.why) + '。原文不展开，只留这行痕迹。</p></div>');
      } else if(r.v === "later"){
        items.push('<div class="c34"><div class="r1"><span class="tt">' + esc(c.t) + '</span>' + diff + '<span class="tag ' + V34[r.v].cls + '">' + V34[r.v].label + ' · ' + deferLabel() + '</span></div>' +
          '<p class="why">' + esc(r.why) + '。已存下，到期自动恢复。</p></div>');
      } else if(r.v === "reform"){
        items.push('<div class="c34"><div class="r1"><span class="tt">' + esc(c.t) + '</span>' + diff + '<span class="tag ' + V34[r.v].cls + '">' + V34[r.v].label + '</span></div>' +
          '<p class="body">' + esc(c.body.split("；")[0].split("。")[0]) + '。</p><p class="why">' + esc(r.why) + '，细节收进详情。</p></div>');
      } else {
        items.push('<div class="c34"><div class="r1"><span class="tt">' + esc(c.t) + '</span><span class="tag ' + V34[r.v].cls + '">' + V34[r.v].label + '</span></div>' +
          '<p class="body">' + esc(c.body) + '</p><p class="why">' + esc(r.why) + '。</p></div>');
      }
    });
    var shown = c34Expanded ? items : items.slice(0, 6);
    box.innerHTML = shown.join("") + (items.length > 6 ?
      '<button class="btn btn-ghost" type="button" id="c34More" style="width:100%;margin-top:10px">' + (c34Expanded ? "收起" : "查看全部（共 " + items.length + " 张）") + '</button>' : "");
    var moreBtn = $("#c34More", box);
    if(moreBtn){ moreBtn.addEventListener("click", function(){ c34Expanded = !c34Expanded; render34(); }); }
    if(stats){
      if(S.mode34 === "td"){
        stats.innerHTML = "原版模式：推送 <b>" + CARDS34.length + "/" + CARDS34.length + "</b>，被拦截 <b>0 张</b>——它没有“你此刻怎么样”这个变量。";
      } else {
        var pushed = counts.now + counts.reform, blocked = counts.later + counts.drop;
        stats.innerHTML = "Tomorrow 模式：推送 <b>" + pushed + "/" + CARDS34.length + "</b>（现在给 " + counts.now + " · 改形态 " + counts.reform + "），被拦截 <b>" + blocked + " 张</b>（延后 " + counts.later + " 存着不丢 · 不给 " + counts.drop + " 只留痕迹）。";
      }
    }
  }
  var mT = $("#modeToday"), mM = $("#modeTomorrow");
  if(mT){ mT.addEventListener("click", function(){ S.mode34 = "td"; save(); render34(); }); }
  if(mM){ mM.addEventListener("click", function(){ S.mode34 = "tm"; save(); render34(); }); }

  /* ================= P0 日历：日/周/月（/api/tomorrow/events） =================
     数据只读真实接口：GET /api/tomorrow/events/range（区间展开发生/冲突/提醒），
     新建 POST /api/tomorrow/events，删除 DELETE /api/tomorrow/events/{id}。
     视图区间只用「东八区日历日」字符串（from/to），服务端按整天解析（to 含当天）。
     提醒触发 = 页面轮询 + 本机去重（fired 表），后端 range 已给出每条提醒的 fireAt。 */
  var SCHED_WEEK_LABEL = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  var schedState = { view: "day", anchor: Date.now(), events: [], conflicts: [], reminders: [], error: "", busy: false };
  var schedFired = {};
  var schedInited = false;

  function schedPad(n){ return (n < 10 ? "0" : "") + n; }
  function schedDayKey(ms){
    var d = new Date(ms + 8 * 3600e3);
    return d.getUTCFullYear() + "-" + schedPad(d.getUTCMonth() + 1) + "-" + schedPad(d.getUTCDate());
  }
  function schedKeyUtc(key){
    var p = String(key || "").split("-");
    return Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  }
  function schedUtcKey(ms){
    var d = new Date(ms);
    return d.getUTCFullYear() + "-" + schedPad(d.getUTCMonth() + 1) + "-" + schedPad(d.getUTCDate());
  }
  function schedKeyLabel(key){
    var d = new Date(schedKeyUtc(key));
    return (d.getUTCMonth() + 1) + "月" + d.getUTCDate() + "日";
  }
  function schedWeekday(key){ return SCHED_WEEK_LABEL[new Date(schedKeyUtc(key)).getUTCDay()]; }
  function schedTodayKey(){ return schedDayKey(Date.now()); }

  /* 视图 → 请求区间：day=当天；week=周一..周日；month=1 号..月末（days 含前导空格子）。 */
  function schedRange(view, anchorMs){
    var key = schedDayKey(anchorMs), base = schedKeyUtc(key), days = [], i;
    if(view === "week"){
      var offset = (new Date(base).getUTCDay() + 6) % 7;
      var start = base - offset * 864e5;
      for(i = 0; i < 7; i += 1){
        var k = schedUtcKey(start + i * 864e5);
        days.push({ key: k, label: schedWeekday(k), dom: Number(k.slice(8)) });
      }
      return { from: days[0].key, to: days[6].key, days: days,
        label: schedKeyLabel(days[0].key) + " – " + schedKeyLabel(days[6].key) };
    }
    if(view === "month"){
      var d = new Date(base), y = d.getUTCFullYear(), m = d.getUTCMonth();
      var first = Date.UTC(y, m, 1), last = Date.UTC(y, m + 1, 0);
      var lead = (new Date(first).getUTCDay() + 6) % 7;
      for(i = 0; i < lead; i += 1){ days.push({ key: "", label: "", dom: 0 }); }
      for(var day = 1; day <= new Date(last).getUTCDate(); day += 1){
        var kk = schedUtcKey(Date.UTC(y, m, day));
        days.push({ key: kk, label: schedWeekday(kk), dom: day });
      }
      return { from: schedUtcKey(first), to: schedUtcKey(last), days: days, label: y + "年" + (m + 1) + "月" };
    }
    return { from: key, to: key, days: [{ key: key, label: schedWeekday(key), dom: Number(key.slice(8)) }],
      label: schedKeyLabel(key) + " " + schedWeekday(key) };
  }

  function schedShift(view, anchorMs, dir){
    if(view === "month"){
      var key = schedDayKey(anchorMs), d = new Date(schedKeyUtc(key));
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + dir, 1);
    }
    return anchorMs + dir * (view === "week" ? 7 : 1) * 864e5;
  }

  function schedGroupByDay(events){
    var map = {};
    (Array.isArray(events) ? events : []).forEach(function(ev){
      var k = ev && ev.dayKey ? ev.dayKey : "";
      if(!k){ return; }
      if(!map[k]){ map[k] = []; }
      map[k].push(ev);
    });
    return map;
  }

  function schedTimeLabel(ev){
    if(!ev || !ev.start){ return "--:--"; }
    if(ev.allDay){ return "全天"; }
    try {
      var s = new Date(ev.start), e = ev.end ? new Date(ev.end) : null;
      return schedPad(s.getHours()) + ":" + schedPad(s.getMinutes()) + (e ? "–" + schedPad(e.getHours()) + ":" + schedPad(e.getMinutes()) : "");
    } catch(err){ return "--:--"; }
  }

  function schedReminderLabel(minutes){
    var n = Number(minutes);
    if(!Number.isFinite(n) || n < 0){ return ""; }
    if(n === 0){ return "准点提醒"; }
    if(n % 60 === 0){ return "提前 " + (n / 60) + " 小时"; }
    return "提前 " + n + " 分钟";
  }

  /* 已到点提醒：fireAt <= now 且 now - fireAt < tolerance；同一条（事件+发生时刻+提前分钟）只触发一次。 */
  function schedDueReminders(reminders, nowMs, fired, toleranceMs){
    var out = [], tol = Number.isFinite(toleranceMs) ? toleranceMs : 90e3;
    (Array.isArray(reminders) ? reminders : []).forEach(function(item){
      if(!item || !item.fireAt){ return; }
      var at = Date.parse(item.fireAt);
      if(!Number.isFinite(at)){ return; }
      if(at > nowMs || at <= nowMs - tol){ return; }
      var key = String(item.eventId || "") + "|" + String(item.occurrenceStart || "") + "|" + String(item.minutesBefore);
      if(fired){ if(fired[key]){ return; } fired[key] = 1; }
      out.push({ key: key, eventId: item.eventId, title: item.title, minutesBefore: item.minutesBefore, fireAt: item.fireAt,
        label: schedReminderLabel(item.minutesBefore) });
    });
    return out;
  }

  /* Phase 1.5B：range 发生视图带所属事件 version（正整数）；旧缓存数据可能没有 —— 不猜版本，删除前先 GET 当前事件。 */
  function schedPositiveVersion(value){
    var n = typeof value === "number" ? value : (typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : NaN);
    return Number.isSafeInteger(n) && n >= 1 ? n : null;
  }

  function schedEventRow(ev){
    var schedVer = schedPositiveVersion(ev && ev.version);
    var parts = ['<div class="sched-item" data-event-id="' + esc(ev.eventId || "") + '">',
      '<span class="sched-time">' + esc(schedTimeLabel(ev)) + '</span>',
      '<span class="sched-title">' + esc(ev.title || "") + '</span>'];
    if(ev.recurring){ parts.push('<span class="tag tag-later">重复</span>'); }
    if(ev.location){ parts.push('<span class="sched-loc">' + esc(ev.location) + '</span>'); }
    (Array.isArray(ev.reminders) ? ev.reminders : []).forEach(function(n){
      parts.push('<span class="tag">' + esc(schedReminderLabel(n)) + '</span>');
    });
    parts.push('<button class="btn btn-ghost sched-del" type="button" data-sched-del="' + esc(ev.eventId || "") + '" data-sched-ver="' + esc(schedVer === null ? "" : String(schedVer)) + '">删除</button>');
    parts.push('</div>');
    return parts.join("");
  }

  function schedSort(list){
    return list.slice().sort(function(a, b){ return Date.parse(a.start) - Date.parse(b.start); });
  }

  function renderSched(){
    var body = $("#schedBody"), rangeEl = $("#schedRange"), errEl = $("#schedError");
    if(!body){ return; }
    var range = schedRange(schedState.view, schedState.anchor);
    if(rangeEl){ rangeEl.textContent = range.label; }
    if(errEl){ errEl.hidden = !schedState.error; errEl.textContent = schedState.error || ""; }
    if(schedState.error){ body.innerHTML = ""; return; }
    var group = schedGroupByDay(schedState.events);
    var today = schedTodayKey();
    if(schedState.view === "day"){
      var list = schedSort(group[range.from] || []);
      if(!list.length){ body.innerHTML = '<p class="empty-note">这一天没有日程。点「新建日程」加一条。</p>'; return; }
      body.innerHTML = list.map(schedEventRow).join("");
      return;
    }
    if(schedState.view === "week"){
      body.innerHTML = '<div class="sched-week">' + range.days.map(function(day){
        var items = schedSort(group[day.key] || []);
        return '<div class="sched-col' + (day.key === today ? " today" : "") + '" data-sched-day="' + esc(day.key) + '">' +
          '<p class="sched-col-head">' + esc(day.label) + " " + esc(String(day.dom)) + '</p>' +
          (items.length ? items.map(function(ev){
            return '<button class="sched-chip" type="button" data-sched-open="' + esc(day.key) + '">' +
              '<span class="sched-chip-time">' + esc(schedTimeLabel(ev)) + '</span>' + esc(ev.title || "") + '</button>';
          }).join("") : '<p class="sched-empty">—</p>') + '</div>';
      }).join("") + '</div>';
      return;
    }
    body.innerHTML = '<div class="sched-month">' + range.days.map(function(day){
      if(!day.key){ return '<span class="sched-cell blank" aria-hidden="true"></span>'; }
      var items = schedSort(group[day.key] || []);
      var shown = items.slice(0, 2).map(function(ev){
        return '<span class="sched-chip">' + esc(ev.title || "") + '</span>';
      }).join("");
      return '<button class="sched-cell' + (day.key === today ? " today" : "") + '" type="button" data-sched-open="' + esc(day.key) + '">' +
        '<span class="sched-dom">' + esc(String(day.dom)) + '</span>' + shown +
        (items.length > 2 ? '<span class="sched-more">+' + (items.length - 2) + '</span>' : "") + '</button>';
    }).join("") + '</div>';
  }

  function fetchSchedRange(){
    if(typeof apiOn !== "function" || !apiOn()){ return; }
    var range = schedRange(schedState.view, schedState.anchor);
    schedState.busy = true;
    TomorrowAPI.get("/api/tomorrow/events/range?from=" + encodeURIComponent(range.from) + "&to=" + encodeURIComponent(range.to))
      .then(function(d){
        schedState.busy = false;
        if(!d || d.object !== "schedule"){
          schedState.error = "日历暂时读不到，稍后再试；你记下的日程不会丢。";
          schedState.events = []; schedState.conflicts = []; schedState.reminders = [];
          renderSched();
          return;
        }
        schedState.error = "";
        schedState.events = Array.isArray(d.events) ? d.events : [];
        schedState.conflicts = Array.isArray(d.conflicts) ? d.conflicts : [];
        schedState.reminders = Array.isArray(d.reminders) ? d.reminders : [];
        renderSched();
        fireSchedReminders();
      }, function(){
        schedState.busy = false;
        schedState.error = "日历请求失败，稍后重试。";
        renderSched();
      });
  }

  function fireSchedReminders(){
    var due = schedDueReminders(schedState.reminders, Date.now(), schedFired, 90000);
    if(!due.length){ return; }
    var first = due[0];
    showToast("提醒：" + (first.title || "日程") + "（" + (first.label || "") + "）");
  }

  function setSchedView(next){
    if(["day", "week", "month"].indexOf(next) < 0 || schedState.view === next){ return; }
    schedState.view = next;
    var tabs = document.querySelectorAll("[data-sched-view]");
    for(var i = 0; i < tabs.length; i += 1){
      var on = tabs[i].getAttribute("data-sched-view") === next;
      tabs[i].className = "sched-tab" + (on ? " on" : "");
      tabs[i].setAttribute("aria-selected", on ? "true" : "false");
    }
    renderSched();
    fetchSchedRange();
  }

  function openSchedForm(){
    var form = $("#schedForm");
    if(!form){ return; }
    form.hidden = false;
    var date = $("#schedDate"), title = $("#schedTitle"), hint = $("#schedFormHint");
    if(date && !date.value){ date.value = schedDayKey(schedState.anchor); }
    if(title){ title.value = ""; }
    if(hint){ hint.textContent = ""; }
    if(title){ title.focus(); }
  }

  function closeSchedForm(){
    var form = $("#schedForm");
    if(form){ form.hidden = true; }
  }

  function saveSchedEvent(){
    var hint = $("#schedFormHint");
    var title = ($("#schedTitle") || {}).value || "";
    var date = ($("#schedDate") || {}).value || "";
    var startT = ($("#schedStart") || {}).value || "09:00";
    var endT = ($("#schedEnd") || {}).value || "";
    var repeat = ($("#schedRepeat") || {}).value || "";
    var reminder = ($("#schedReminder") || {}).value || "";
    var location = ($("#schedLocation") || {}).value || "";
    if(!String(title).trim()){ if(hint){ hint.textContent = "标题必填"; } return; }
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)){ if(hint){ hint.textContent = "日期必填"; } return; }
    var body = { title: String(title).trim(), start: date + "T" + startT, allDay: false };
    if(endT){ body.end = date + "T" + endT; }
    if(location.trim()){ body.location = location.trim(); }
    if(repeat){ body.repeat = repeat; }
    if(reminder !== ""){ body.reminders = [Number(reminder)]; }
    if(hint){ hint.textContent = "保存中…"; }
    TomorrowAPI.post("/api/tomorrow/events", body).then(function(r){
      if(!r || r.object !== "event"){
        if(hint){ hint.textContent = "保存失败：请检查时间/重复规则"; }
        return;
      }
      closeSchedForm();
      if(Array.isArray(r.conflicts) && r.conflicts.length){
        showToast("已保存，但和「" + (r.conflicts[0].titleB || r.conflicts[0].titleA || "另一条") + "」时间重叠");
      } else { showToast("已保存"); }
      var savedMs = Date.parse(String(r.event.start || ""));
      if(Number.isFinite(savedMs)){ schedState.anchor = schedKeyUtc(schedDayKey(savedMs)); }
      if(schedState.view !== "day"){ setSchedView("day"); } else { renderSched(); fetchSchedRange(); }
    }, function(){
      if(hint){ hint.textContent = "保存失败：网络或服务不可用"; }
    });
  }

  /* Phase 1.5B：删除必须带 expectedVersion（CAS）。409 → 明确提示被别处修改并刷新 range，不谎称已删除。
     旧缓存行没有 version：不猜版本、不省略参数，先 GET /api/tomorrow/events/{id} 取当前 version 再 DELETE（只写一次）。 */
  function deleteSchedEvent(id, version){
    if(!id){ return; }
    var ver = schedPositiveVersion(version);
    function schedSendDelete(v){
      return apiSend("DELETE", "/api/tomorrow/events/" + encodeURIComponent(id) + "?expectedVersion=" + encodeURIComponent(String(v))).then(function(res){
        if(res && res.ok){
          showToast("已删除");
          try { TomorrowAPI.invalidate(); } catch(_){}
          fetchSchedRange();
          return;
        }
        if(res && res.status === 409){
          showToast("日程已被别处修改，请刷新后再试");
          try { TomorrowAPI.invalidate(); } catch(_){}
          fetchSchedRange();
          return;
        }
        showToast("删除失败，稍后重试");
      });
    }
    if(ver !== null){ schedSendDelete(ver); return; }
    try { TomorrowAPI.invalidate(); } catch(_){}
    apiSend("GET", "/api/tomorrow/events/" + encodeURIComponent(id)).then(function(res){
      var ev = res && res.ok && res.data && res.data.object === "event" ? res.data.event : null;
      var cur = ev ? schedPositiveVersion(ev.version) : null;
      if(cur === null){ showToast("删除失败，稍后重试"); return; }
      return schedSendDelete(cur);
    }, function(){
      showToast("删除失败，稍后重试");
    });
  }

  function openSchedDay(key){
    if(!key){ return; }
    schedState.anchor = schedKeyUtc(key);
    if(schedState.view !== "day"){ setSchedView("day"); return; }
    renderSched();
    fetchSchedRange();
  }

  /* 批A：聊天 event/reminder.created 后刷新日程；回执卡「查看日程」定位到该日（start 为 ISO） */
  window.__tmRefreshSched = function(){ if(schedInited){ fetchSchedRange(); } };
  window.__tmOpenSchedDay = function(startIso){
    var ms = Date.parse(startIso || "");
    if(!isFinite(ms)){ if(schedInited){ fetchSchedRange(); } return; }
    openSchedDay(schedDayKey(ms));
  };
  function initSched(){
    var card = $("#schedCard");
    if(!card || schedInited){ return; }
    schedInited = true;
    var tabs = document.querySelectorAll("[data-sched-view]");
    for(var i = 0; i < tabs.length; i += 1){
      (function(tab){
        tab.addEventListener("click", function(){ setSchedView(tab.getAttribute("data-sched-view")); });
      })(tabs[i]);
    }
    var prev = $("#schedPrev"), next = $("#schedNext"), today = $("#schedToday");
    if(prev){ prev.addEventListener("click", function(){ schedState.anchor = schedShift(schedState.view, schedState.anchor, -1); renderSched(); fetchSchedRange(); }); }
    if(next){ next.addEventListener("click", function(){ schedState.anchor = schedShift(schedState.view, schedState.anchor, 1); renderSched(); fetchSchedRange(); }); }
    if(today){ today.addEventListener("click", function(){ schedState.anchor = Date.now(); renderSched(); fetchSchedRange(); }); }
    var add = $("#schedAdd"), cancel = $("#schedCancel"), save = $("#schedSave");
    if(add){ add.addEventListener("click", openSchedForm); }
    if(cancel){ cancel.addEventListener("click", closeSchedForm); }
    if(save){ save.addEventListener("click", saveSchedEvent); }
    var body = $("#schedBody");
    if(body){
      body.addEventListener("click", function(e){
        var node = e.target;
        while(node && node !== body){
          if(node.getAttribute){
            var del = node.getAttribute("data-sched-del");
            if(del){ deleteSchedEvent(del, node.getAttribute("data-sched-ver")); return; }
            var open = node.getAttribute("data-sched-open");
            if(open){ openSchedDay(open); return; }
          }
          node = node.parentNode;
        }
      });
    }
    var dateInput = $("#schedDate");
    if(dateInput && !dateInput.value){ dateInput.value = schedDayKey(Date.now()); }
    renderSched();
    fetchSchedRange();
  }
  // 2026-12-13 修：today.js 在 tomorrow-chat.js 之前加载，顶层 setTimeout(0) 会在 chat.js 执行前跑，
  // 里面 fetchSchedRange→apiOn 未定义 → 日程初始化中断。延到 DOMContentLoaded（此时所有同步脚本已执行）。
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function(){ setTimeout(initSched, 0); });
  } else {
    setTimeout(initSched, 0);
  }


  /* ================= P1 习惯 / 目标（2026-12-12，对齐 Today）=================
     今天页：hero 之下插一张「今天的习惯 + 目标进度」卡（DOM 运行时注入，tomorrow.html 不动、行数门不涨）：
       · 习惯行 = 名称 + 连续 N 天 + 打卡/已打卡（再点=撤销）+ 近 90 天热力图（7 行 × 13 列，aria-label 写日期）；
       · 目标行 = 名称 + 百分比 + 进度条 + current/target 单位 + 剩余/逾期天数；
       · 底部两个极简新增口（加习惯 / 加目标），走 POST /api/tomorrow/habits|goals。
     我的页：profile 之下插一张摘要卡（今天打卡 n/m、最长连续、目标平均进度 + 去今天页）。
     数据口径：streak / 热力图 / 进度全部由服务端算好返回（前端只画，不自算，避免两边日界不一致）。
     失败/开关关（两组端点 404 → TomorrowAPI.get 返回 null）→ 整卡隐藏，不显示假数据。 */
  function hgNum(n){
    var v = Number(n);
    if(!isFinite(v)){ return "0"; }
    return String(Math.round(v * 100) / 100);
  }
  function hgHeatmapHTML(heatmap){
    if(!Array.isArray(heatmap) || !heatmap.length){ return ""; }
    var cells = heatmap.map(function(d){
      var on = !!(d && d.checked);
      return '<span title="' + esc(d.day) + (on ? " · 已打卡" : " · 未打卡") + '" aria-label="' + esc(d.day) + (on ? " 已打卡" : " 未打卡") + '" style="width:10px;height:10px;border-radius:2px;background:' + (on ? "var(--color-brand)" : "var(--color-line-soft)") + '"></span>';
    }).join("");
    var checked = heatmap.filter(function(d){ return d && d.checked; }).length;
    return '<div role="img" aria-label="近 90 天打卡热力图，共打卡 ' + checked + ' 天" style="display:grid;grid-auto-flow:column;grid-template-rows:repeat(7,10px);gap:2px;margin-top:6px;overflow-x:auto;max-width:100%">' + cells + '</div>';
  }
  function hgEnsureCard(){
    var card = document.getElementById("habitsGoalsCard");
    if(card){ return card; }
    var hero = document.querySelector("#page-today .hero");
    if(!hero || !hero.parentNode){ return null; }
    card = document.createElement("section");
    card.className = "card rise";
    card.id = "habitsGoalsCard";
    card.hidden = true;
    card.setAttribute("aria-label", "今天的习惯与目标");
    card.innerHTML = '<div class="top"><span class="tag tag-brief">习惯 · 目标</span><span class="time" id="hgMeta"></span></div>'
      + '<div id="hgHabits"></div>'
      + '<div id="hgGoals"></div>'
      + '<p class="small" id="hgEmpty" hidden style="margin:6px 0 0">还没有习惯或目标——加一个，明天开始算连续天数。</p>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">'
      + '<input id="hgHabitName" type="text" maxlength="40" placeholder="新习惯，比如 早起" aria-label="新习惯名称" style="flex:1;min-width:120px;padding:8px 10px;border-radius:10px;border:1px solid var(--color-line);background:var(--color-surface);color:var(--color-ink-1)">'
      + '<button class="btn btn-ghost" type="button" id="hgHabitAdd">加习惯</button></div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">'
      + '<input id="hgGoalName" type="text" maxlength="40" placeholder="新目标，比如 读书" aria-label="新目标名称" style="flex:1;min-width:100px;padding:8px 10px;border-radius:10px;border:1px solid var(--color-line);background:var(--color-surface);color:var(--color-ink-1)">'
      + '<input id="hgGoalTarget" type="number" min="1" step="1" placeholder="目标数" aria-label="目标数值" style="width:96px;padding:8px 10px;border-radius:10px;border:1px solid var(--color-line);background:var(--color-surface);color:var(--color-ink-1)">'
      + '<button class="btn btn-ghost" type="button" id="hgGoalAdd">加目标</button></div>';
    hero.parentNode.insertBefore(card, hero.nextSibling);
    var habitAdd = document.getElementById("hgHabitAdd");
    if(habitAdd){ habitAdd.addEventListener("click", hgAddHabit); }
    var goalAdd = document.getElementById("hgGoalAdd");
    if(goalAdd){ goalAdd.addEventListener("click", hgAddGoal); }
    return card;
  }
  function hgPaintHabits(list){
    var host = document.getElementById("hgHabits");
    if(!host){ return; }
    host.innerHTML = "";
    list.forEach(function(h){
      var row = document.createElement("div");
      row.style.cssText = "display:flex;align-items:flex-start;gap:10px;padding:8px 0;border-top:1px solid var(--color-line-soft)";
      var sub = h.streak ? ("连续 " + h.streak + " 天") : "还没开始";
      sub += h.frequency === "weekly" ? " · 每周" : " · 每天";
      if(h.weekCount){ sub += " · 本周 " + h.weekCount + " 次"; }
      var info = document.createElement("div");
      info.style.cssText = "flex:1;min-width:0";
      info.innerHTML = '<p style="margin:0;font-size:var(--text-base)">' + esc(h.name) + '</p>'
        + '<p class="small" style="margin:2px 0 0">' + esc(sub) + '</p>'
        + hgHeatmapHTML(h.heatmap);
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = h.checkedToday ? "btn btn-ghost" : "btn btn-primary";
      btn.textContent = h.checkedToday ? "已打卡" : "打卡";
      btn.addEventListener("click", function(){ hgToggleCheckin(h, btn); });
      row.appendChild(info);
      row.appendChild(btn);
      host.appendChild(row);
    });
  }
  function hgPaintGoals(list){
    var host = document.getElementById("hgGoals");
    if(!host){ return; }
    host.innerHTML = "";
    list.forEach(function(g){
      var pct = g.progress && isFinite(Number(g.progress.pct)) ? Math.max(0, Math.min(100, Math.round(Number(g.progress.pct)))) : 0;
      var tail = "";
      if(g.daysLeft !== null && g.daysLeft !== undefined){ tail = g.daysLeft >= 0 ? (" · 还剩 " + g.daysLeft + " 天") : (" · 已过期 " + Math.abs(g.daysLeft) + " 天"); }
      var amount = hgNum(g.current) + " / " + hgNum(g.target) + (g.unit ? " " + g.unit : "");
      var over = !!(g.progress && g.progress.over);
      var row = document.createElement("div");
      row.style.cssText = "padding:8px 0;border-top:1px solid var(--color-line-soft)";
      row.innerHTML = '<div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline">'
        + '<p style="margin:0;font-size:var(--text-base)">' + esc(g.name) + '</p><span class="small">' + pct + '%</span></div>'
        + '<div style="margin-top:6px;height:6px;border-radius:999px;background:var(--color-line-soft);overflow:hidden">'
        + '<span style="display:block;height:100%;width:' + pct + '%;background:var(--color-brand)"></span></div>'
        + '<p class="small" style="margin:4px 0 0">' + esc(amount) + (over ? " · 超额完成" : "") + esc(tail) + '</p>';
      host.appendChild(row);
    });
  }
  function hgToggleCheckin(habit, btn){
    if(btn){ btn.disabled = true; }
    var path = "/api/tomorrow/habits/" + encodeURIComponent(habit.id) + "/checkin";
    var call = habit.checkedToday ? apiSend("DELETE", path) : apiSend("POST", path, {});
    call.then(function(res){
      if(btn){ btn.disabled = false; }
      if(!res || !res.ok){ showToast("没打上：" + apiErr(res)); return; }
      var next = res.data && res.data.habit;
      if(habit.checkedToday){ showToast("已撤销今天的打卡"); }
      else { showToast(next && next.streak > 1 ? ("打卡成功，连续 " + next.streak + " 天") : "打卡成功"); }
      hgRenderToday();
    });
  }
  function hgAddHabit(){
    var input = document.getElementById("hgHabitName");
    var name = input && input.value ? input.value.trim() : "";
    if(!name){ showToast("先写个习惯名"); if(input){ input.focus(); } return; }
    var btn = document.getElementById("hgHabitAdd");
    if(btn){ btn.disabled = true; }
    apiSend("POST", "/api/tomorrow/habits", { name: name }).then(function(res){
      if(btn){ btn.disabled = false; }
      if(!res || !res.ok){ showToast("没加上：" + apiErr(res)); return; }
      if(input){ input.value = ""; }
      showToast("加好了，点右边的打卡");
      hgRenderToday();
    });
  }
  function hgAddGoal(){
    var nameInput = document.getElementById("hgGoalName");
    var targetInput = document.getElementById("hgGoalTarget");
    var name = nameInput && nameInput.value ? nameInput.value.trim() : "";
    var target = targetInput && targetInput.value ? Number(targetInput.value) : NaN;
    if(!name){ showToast("先写个目标名"); if(nameInput){ nameInput.focus(); } return; }
    if(!isFinite(target) || target <= 0){ showToast("目标数要大于 0"); if(targetInput){ targetInput.focus(); } return; }
    var btn = document.getElementById("hgGoalAdd");
    if(btn){ btn.disabled = true; }
    apiSend("POST", "/api/tomorrow/goals", { name: name, target: target }).then(function(res){
      if(btn){ btn.disabled = false; }
      if(!res || !res.ok){ showToast("没加上：" + apiErr(res)); return; }
      if(nameInput){ nameInput.value = ""; }
      if(targetInput){ targetInput.value = ""; }
      showToast("加好了");
      hgRenderToday();
    });
  }
  /* 今天页：拉两组数据（任一失败/关闭 → 整卡隐藏）；空列表显示空态 + 新增口。 */
  /* B2：能力清单（ui-manifest.features.habits）未开启时，不请求 /habits|/goals、不注入空卡；
     清单尚未回来时先隐藏并等 TM.ready 后再决定（避免冷启动 404 噪音）。清单失败按未开启处理。 */
  function hgGate(then){
    if (window.TM && typeof window.TM.has === "function" && !window.TM.has("habits")) {
      if (typeof window.TM.isReady === "function" && !window.TM.isReady()
        && window.TM.ready && typeof window.TM.ready.then === "function") {
        window.TM.ready.then(function(){ if (window.TM.has("habits")) { then(); } });
      }
      return false;
    }
    return true;
  }
  function hgRenderToday(){
    if (!hgGate(hgRenderToday)) {
      var existingCard = document.getElementById("habitsGoalsCard");
      if (existingCard) { existingCard.hidden = true; }
      return;
    }
    var card = hgEnsureCard();
    if(!card){ return; }
    if(!apiOn()){ card.hidden = true; return; }
    Promise.all([TomorrowAPI.get("/api/tomorrow/habits"), TomorrowAPI.get("/api/tomorrow/goals")]).then(function(res){
      var habits = res[0], goals = res[1];
      if(!habits && !goals){ card.hidden = true; return; }
      var items = habits && Array.isArray(habits.items) ? habits.items : [];
      var goalsList = goals && Array.isArray(goals.items) ? goals.items : [];
      var today = (habits && habits.today) || (goals && goals.today) || "";
      var meta = document.getElementById("hgMeta");
      if(meta){ meta.textContent = today ? (today + " · 点一下打卡") : ""; }
      hgPaintHabits(items);
      hgPaintGoals(goalsList);
      var empty = document.getElementById("hgEmpty");
      if(empty){ empty.hidden = !!(items.length || goalsList.length); }
      card.hidden = false;
    });
  }
  /* 我的页：摘要卡（profile 之下），点按钮回今天页。 */
  function hgRenderMine(){
    if (!hgGate(hgRenderMine)) {
      var existingHost = document.getElementById("mineHabitsGoals");
      if (existingHost) { existingHost.hidden = true; }
      return;
    }
    var host = document.getElementById("mineHabitsGoals");
    if(!host){
      var profile = document.querySelector("#page-mine .profile");
      if(!profile || !profile.parentNode){ return; }
      host = document.createElement("section");
      host.className = "card";
      host.id = "mineHabitsGoals";
      host.hidden = true;
      profile.parentNode.insertBefore(host, profile.nextSibling);
      host.addEventListener("click", function(e){
        var go = e.target && e.target.closest ? e.target.closest("[data-hg-today]") : null;
        if(go){ goTab("today"); }
      });
    }
    if(!apiOn()){ host.hidden = true; return; }
    Promise.all([TomorrowAPI.get("/api/tomorrow/habits"), TomorrowAPI.get("/api/tomorrow/goals")]).then(function(res){
      var habits = res[0], goals = res[1];
      if(!habits && !goals){ host.hidden = true; return; }
      var items = habits && Array.isArray(habits.items) ? habits.items : [];
      var goalsList = goals && Array.isArray(goals.items) ? goals.items : [];
      if(!items.length && !goalsList.length){ host.hidden = true; return; }
      var done = items.filter(function(h){ return h && h.checkedToday; }).length;
      var longest = items.reduce(function(max, h){ return Math.max(max, Number(h && h.streak) || 0); }, 0);
      var pctSum = goalsList.reduce(function(sum, g){ return sum + ((g && g.progress && Number(g.progress.pct)) || 0); }, 0);
      var avg = goalsList.length ? Math.round(pctSum / goalsList.length) : 0;
      host.innerHTML = '<div class="top"><span class="tag tag-brief">习惯 · 目标</span><span class="time">我的</span></div>'
        + '<p style="margin:6px 0 0;font-size:var(--text-base)">今天已打卡 <b>' + done + '/' + items.length + '</b> 个习惯 · 最长连续 <b>' + longest + '</b> 天</p>'
        + (goalsList.length ? '<p class="small" style="margin:4px 0 0">目标平均进度 <b>' + avg + '%</b>（共 ' + goalsList.length + ' 个）</p>' : '')
        + '<div style="margin-top:10px"><button class="btn btn-ghost" type="button" data-hg-today>去今天页打卡</button></div>';
      host.hidden = false;
    });
  }
  /* core.js goTab("mine") 调用：window.__tmRenderHabitGoals("mine") */
  window.__tmRenderHabitGoals = function(where){
    if(where === "mine"){ hgRenderMine(); return; }
    hgRenderToday();
  };
