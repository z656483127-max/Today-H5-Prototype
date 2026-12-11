/* ============================================================================
   Tomorrow H5 · muse-chat —— 对话与语音链路
   主对话框与工作状态条 · 本地脑 / RealBrain / 模型适配 · 发送前确认卡 · 键盘处理
   · 实时语音会话 · 首次使用引导 · 外观设置 · 左侧抽屉 · 滑动手势
   依赖：muse-core.js（先加载）。
   ============================================================================ */
'use strict';
  /* ---------- 对话工作状态条（三层展开的第一层，跟当前执行中任务走） ---------- */
  var wbTimer = null;
  function renderWorkbar(){
    var wb = $("#workbar"); if(!wb){ return; }
    var running = null;
    S.tasks.forEach(function(t){ if(t.exec.key === "running" && !running){ running = t; } });
    if(!running){ wb.hidden = true; var wl = $("#worklayers"); if(wl){ wl.hidden = true; } return; }
    wb.hidden = false;
    if(!wbTimer){
      wbTimer = setTimeout(function(){
        wbTimer = null;
        var changed = false;
        S.tasks.forEach(function(t){
          if(t.exec.key === "running" && !t.remote){
            t.exec = {cls:"tag-ok", label:"执行 · 已完成", key:"succeeded"};
            t.steps.forEach(function(st){ if(st.s === "wait"){ st.s = "ok"; st.d = "已完成"; } });
            t.conclusion = "已处理完，结果在任务详情里。";
            changed = true;
          }
        });
        if(changed){ save(); renderTasks(); showToast("手头的事处理完了"); }
      }, 20000);
    }
    var doneSteps = running.steps.filter(function(x){ return x.s === "ok"; }).length;
    $("#wbTx").innerHTML = "<b>正在处理</b> · " + esc(running.title);
    $("#wbStep").textContent = "第 " + Math.min(doneSteps + 1, running.steps.length) + " / " + running.steps.length + " 步";
    var layers = $("#worklayers");
    if(layers){
      layers.innerHTML = running.steps.map(function(st, i){
        var cls = st.s === "ok" ? "done" : (st.s === "wait" && i === doneSteps ? "doing" : "");
        var mark = st.s === "ok" ? "✓" : String(i + 1);
        return '<button class="wtask ' + cls + '" type="button" aria-expanded="false" data-step><span class="st">' + mark + '</span><span class="wt">' + esc(st.t) + (st.s === "wait" && i === doneSteps ? " · 进行中" : "") + '</span>' +
          '<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></button>' +
          '<div class="audit" hidden>' + esc(st.d) + '</div>';
      }).join("") + '<p class="small" style="margin-top:4px">做完后，这里和任务页会一起更新。</p>';
      $$("[data-step]", layers).forEach(function(b){
        b.addEventListener("click", function(){
          var audit = b.nextElementSibling;
          var open = audit.hidden;
          audit.hidden = !open;
          b.setAttribute("aria-expanded", open ? "true" : "false");
        });
      });
    }
  }
  function renderAll(){
    renderToday(); renderTasks(); renderFacts(); renderConflicts(); renderTaboos(); renderPrefs(); renderDims();
    renderNotify(); checkPushChannel(); fetchCalendar();
    /* N3：启动即拉一次主链远程数据（有接口地址才发请求） */
    mainChainOnOpen("page-today", "page-today");
    renderInsights(); renderRelations(); renderSystem();
  }
  var factForm = $("#factForm");
  if(factForm){ factForm.addEventListener("submit", function(e){
    e.preventDefault();
    var v = $("#factInput").value.trim();
    if(!v){ return; }
    $("#factInput").value = "";
    if(apiOn()){ remoteAddFact(v, "记忆页 · 你手动记的"); return; }
    brainAddFact(v);
    showToast("已记进事实记忆，标了来源和版本");
  }); }

  /* ---------- 主对话框（打开即对话 · 流式逐字回复） ---------- */
  var chatBody = $("#chatBody");
  chatBody.scrollTop = chatBody.scrollHeight;

  function scrollDrawer(){ chatBody.scrollTop = chatBody.scrollHeight; }
  var lastUserWrap = null; /* 最近一条用户消息：Tomorrow 的表情反应就点在它上面 */
  function addUserMsg(text, quote){
    var wrap = document.createElement("div");
    wrap.className = "msg user";
    wrap.innerHTML = '<div class="bubble"></div><span class="meta">你 · 刚刚</span>';
    var bubble = $(".bubble", wrap);
    if(quote && quote.text){
      var q = document.createElement("span");
      q.className = "quote-in";
      q.textContent = (quote.who === "user" ? "你：" : "Tomorrow：") + quote.text;
      bubble.appendChild(q);
      var tx = document.createElement("span");
      tx.textContent = text;
      bubble.appendChild(tx);
    } else {
      bubble.textContent = text;
    }
    ensureMsgId(wrap);
    lastUserWrap = wrap;
    chatBody.appendChild(wrap); scrollDrawer();
  }
  /* 顶部状态即形象状态：先应答 ≠ 已完成（Muse 语法） */
  var chatStatus = $("#chatStatus");
  var STATUS_IDLE = "在场 · 你说话我都在";
  function setStatus(t){ if(chatStatus){ chatStatus.textContent = t; } }
  /* 发送键：空时弱化；流式时变停止键 */
  var sendBtn = $("#sendBtn"), composerInput = $("#composerInput");
  var ICON_SEND = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
  var ICON_STOP = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
  var streaming = false, streamTimer = null, streamWrap = null, streamDoneCb = null;
  function refreshSend(){
    if(streaming){
      sendBtn.classList.remove("idle"); sendBtn.classList.add("stop");
      sendBtn.innerHTML = ICON_STOP; sendBtn.setAttribute("aria-label","停止生成");
    } else {
      sendBtn.classList.remove("stop");
      sendBtn.classList.toggle("idle", !composerInput.value.trim());
      sendBtn.innerHTML = ICON_SEND; sendBtn.setAttribute("aria-label","发送");
    }
  }
  function finishStream(){
    streaming = false; streamTimer = null;
    if(streamWrap){
      streamWrap.classList.remove("streaming");
      if(streamWrap._fbTarget){ attachFeedback(streamWrap, streamWrap._fbTarget); }
      streamWrap = null;
    }
    setStatus(STATUS_IDLE); setAvatarState("idle"); refreshSend();
    if(streamDoneCb){ var cb = streamDoneCb; streamDoneCb = null; cb(); }
  }
  function stopStream(){
    if(serverAbort){ try { serverAbort.abort(); } catch(e){} serverAbort = null; }
    if(streamTimer){ clearInterval(streamTimer); }
    streamDoneCb = null;
    finishStream();
    showToast("已停止生成");
  }
  /* 流式：先三点思考，再逐字输出（reduced-motion 时整段出现） */
  var lastBotWrap = null;
  function streamBotMsg(text, onDone){
    var wrap = document.createElement("div");
    lastBotWrap = wrap;
    wrap.className = "msg";
    wrap.innerHTML = '<div class="who"><span class="tav" aria-hidden="true">' + tavInner() + '</span><span class="meta">Tomorrow · 刚刚</span></div>' +
      '<div class="bubble"><span class="typing" aria-hidden="true"><i></i><i></i><i></i></span><span class="txt"></span></div>';
    wrap._fbTarget = "chat_reply";
    wrap._fbDecision = pendingFbDecision; wrap._fbOutcome = pendingFbOutcome; pendingFbDecision = null; pendingFbOutcome = null;
    ensureMsgId(wrap);
    chatBody.appendChild(wrap); scrollDrawer();
    hidePlus();
    setAvatarState(avatarState);
    var txtEl = $(".txt", wrap), typing = $(".typing", wrap);
    setStatus("正在回复…");
    setAvatarState("thinking");
    if(reduced){ typing.remove(); txtEl.textContent = text; setStatus(STATUS_IDLE); setAvatarState("idle"); attachFeedback(wrap, "chat_reply"); scrollDrawer(); if(onDone){ onDone(); } return; }
    streaming = true; streamWrap = wrap; streamDoneCb = onDone || null; refreshSend();
    setTimeout(function(){
      if(!streaming){ typing.remove(); return; }
      typing.remove();
      wrap.classList.add("streaming");
      setAvatarState("speaking");
      var i = 0;
      streamTimer = setInterval(function(){
        i++;
        txtEl.textContent = text.slice(0, i);
        scrollDrawer();
        if(i >= text.length){ clearInterval(streamTimer); finishStream(); }
      }, 24);
    }, 550);
  }
  /* ================= Tomorrow 脑（适配器） =================
     对话只调 Brain.respond(userText)，拿到 plan = { text, action, data } 后由对话层执行
     （流式播报 text，再按 action 起草案卡 / 建任务 / 转禁忌 / 记事实 / 约主动发来）。
     现在的 impl 是 RealBrain：本地模拟引擎，按 brain-spec §2 判断链 + §3 JSON 合同工作，
     不是真模型（界面不出现任何相关说明文案）。
     以后接真模型：走下面的 ModelAdapter，把 TOMORROW_SYSTEM_PROMPT 作为 system prompt、
     同一份 JSON 合同发给端点，UI 与执行层不用动。 */
  var TOMORROW_SYSTEM_PROMPT = [
    "你是 Tomorrow，一个个人管家助手。核心理念：看到用户没有看到的，懂用户未言明的意图；你不是工具——用户不用你的时候，你也在工作，永远在场。",
    "判断规矩：每件事先看四个输入——容量（用户此刻忙不忙）、情境（工作还是生活）、关系（这件事/这个人有多核心）、时机（现在给对不对），再决定四种给法之一：现在给 / 精简给（一句话形态）/ 延后（存下不丢，到点主动发来）/ 不给（留痕即可）。拒绝和沉默也是信息：不给的要留痕、可唤醒，不要为了显得有用而打扰。",
    "记忆规矩：记忆永不删除；用户说「别再提」时，把它转入禁忌（负向记忆），随时可恢复。边聊边理解用户，不让用户填表；事实标来源，没核实的标「用户声明 · 未核实」。",
    "行动规矩：要动手之前先给草案 + 确认卡，用户确认才执行，绝不擅自发送；执行留痕（执行状态和处置状态分开记，失败写明原因、结果未知就说未知，不假装成功）。",
    "说话规矩：一句话触达，先给结论；迎合但不附和——该提醒的风险要提醒；拿不准就问一句，或给草案让用户确认，不要回通用客套话。",
    "主动性：你主动发出的消息标「主动发来」；延后的事到点由你主动找用户，不让用户回来找。"
  ].join("\n");

  function esc(s){ return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function genTaskId(){
    var h = "0123456789abcdef", out = "task-";
    for(var i = 0; i < 16; i++){ out += h[Math.floor(Math.random() * 16)]; }
    return out;
  }
  /* ================= 任务/记忆写入（脑的执行层，全部落 S 并重渲染） ================= */
  function brainCreateTask(title, whenLabel, mode, inputs){
    /* B9：判断输入优先用判断链算出的值；没有就按标题从真实本地状态匹配，匹配不上留「待定」 */
    var inp = inputs || null;
    if(!inp){
      var m = brainMatch(title);
      inp = { capacity:"够", context:m.context, relation:m.relation, timing: mode === "now" ? "合适" : "可延后" };
    }
    var task = {
      id: genTaskId(), title: title, time: whenLabel,
      decision: mode === "now" ? "now" : "later",
      exec: mode === "now" ? {cls:"tag-run", label:"执行 · 执行中", key:"running"} : {cls:"tag-mute", label:"执行 · 排队中", key:"queued"},
      disp: mode === "now" ? {cls:"tag-now", label:"处置 · 待处置", key:"pending"} : {cls:"tag-later", label:"处置 · 延后 · " + whenLabel, key:"deferred"},
      conclusion: mode === "now" ? "正在处理，处理完第一时间告诉你。" : "已存下，到点由我主动发来——存着，不丢。",
      basis: "来自你刚刚在对话里的话",
      uncertain: "无。",
      sources: ["对话记录 · 刚刚"],
      backend: mode === "now" ? "推送" : "延后至免打扰结束",
      why: mode === "now" ? "你明确交代了，时机就是现在。" : "时机未到，现在推只会打扰，先存下。",
      inputs: inp,
      steps: [ {t: mode === "now" ? "开始处理" : "入队等待", d: mode === "now" ? "进行中" : "到期自动开始", s:"wait"} ]
    };
    S.tasks.unshift(task);
    save(); renderTasks();
    logActivity("任务 · 新建「" + title + "」");
    return task;
  }
  function brainAddTaboo(topic){
    S.taboos.push({ id:"tb" + Date.now(), text:topic, source:"你刚刚在对话里说别再提", at:"刚刚" });
    S.cards = S.cards.filter(function(c){ return c.title.indexOf(topic.replace(/提醒$/, "")) < 0 && topic.indexOf(c.title) < 0; });
    save(); renderTaboos(); renderTodayCards();
    logActivity("记忆 · 把「" + topic + "」转入禁忌");
  }
  function brainAddFact(text){
    S.facts.push({ id:"f" + Date.now(), text:text, source:"对话 · 刚刚", version:1, declared:true, updated:"" });
    save(); renderFacts(); renderCounts();
    logActivity("记忆 · 记下一条事实");
  }
  /* 主动发来：延后/存下的事，由脑主动推回对话，meta 标「主动发来」 */
  var proactiveTimer = null;
  function addProactiveMsg(text){
    var wrap = document.createElement("div");
    wrap.className = "msg";
    wrap.innerHTML = '<div class="who"><span class="tav" aria-hidden="true">' + tavInner() + '</span><span class="meta">Tomorrow · 刚刚</span><span class="pro-tag">主动发来</span></div><div class="bubble"></div>';
    $(".bubble", wrap).textContent = text;
    wrap._fbTarget = "proactive";
    chatBody.appendChild(wrap); attachFeedback(wrap, "proactive"); setAvatarState(avatarState); scrollDrawer();
    hidePlus();
    showToast("Tomorrow 主动发来一条消息");
  }
  function scheduleProactive(text, ms){
    if(proactiveTimer){ clearTimeout(proactiveTimer); }
    proactiveTimer = setTimeout(function(){
      proactiveTimer = null;
      if(streaming){ scheduleProactive(text, 6000); return; }
      addProactiveMsg(text);
    }, ms || 15000);
  }

  /* ================= RealBrain（本地模拟引擎） =================
     不是固定剧本：对任意输入先抽槽（意图/对象/时间/税率等），再走判断链——
     输入 = 信息 × 人 × 此刻：容量（精力/专注维度 + 是否夜间）、上下文（与在册任务/日程的关系）、
     关系（关系库层级）、时机（偏好：夜间不推 / 延后到 9 点 / 先问再发）。
     输出严格按 brain-spec §3 的 JSON 合同：reply ≤3 句、judgment{decision, reason, confidence, uncertain}、
     avatar{state, reaction}、tasks、memory、cards、draft{needs_confirm 永远 true}。
     后台结果在 judgment.backend 里给 9 种之一，卡片只映射前 4 种。 */
  function brainContext(text){
    var h = new Date().getHours();
    var night = S.prefs.quietNight && (h >= 22 || h < 7);
    var energyDim = S.dims.filter(function(d){ return d.key === "energy"; })[0];
    /* B9：上下文 / 关系只从真实本地状态算（人 / 任务 / 日程），算不出显示「待定」 */
    var m = brainMatch(text || "");
    return {
      hour: h, night: night,
      capacity: night ? "低（安静时段）" : "够",
      context: m.context,
      relation: m.relation,
      timing: night ? "不合适" : "合适",
      energyNote: energyDim ? energyDim.value : ""
    };
  }
  var RealBrain = {
    plan: function(raw){
      var t = (raw || "").trim();
      var ctx = brainContext(t);
      function has(){ for(var i = 0; i < arguments.length; i++){ if(t.indexOf(arguments[i]) >= 0){ return true; } } return false; }
      function base(decision, reason, confidence, uncertain, backend, outcome){
        return { decision:decision, reason:reason, confidence:confidence, uncertain:uncertain || "",
          backend:backend, outcome:outcome || null, inputs:{ capacity:ctx.capacity, context:ctx.context, relation:ctx.relation, timing:ctx.timing } };
      }
      function out(reply, judgment, avatar, extra){
        var o = { reply:reply, judgment:judgment, avatar:avatar || { state:"idle", reaction:"none" },
          tasks:[], memory:[], cards:[], draft:null };
        if(extra){ for(var k in extra){ o[k] = extra[k]; } }
        /* 夜间规则：偏好打开时，非急事的 now 一律改 later */
        if(ctx.night && o.judgment.decision === "now" && !has("急", "马上", "立刻")){
          o.judgment.decision = "later";
          o.judgment.backend = "延后至免打扰结束";
          o.judgment.reason = "现在是安静时段（你开了“晚上 10 点后不推”），先存着，" + deferLabel() + "再给。";
        }
        /* 简报规则：brief3 打开时 reply 不超过 3 句（引擎生成的回复本身都 ≤3 句） */
        return o;
      }
      /* ① 转禁忌：记忆不删，转负向 */
      if(has("别再提", "不要再提", "别提了", "不再提醒", "不要再提醒", "以后别提", "别再提醒")){
        var topic = t.replace(/别再提醒|不要再提醒|别再提了?|不要再提了?|别提了|不再提醒|以后别提/g, "")
          .replace(/^(这条|这个|那条|这件事|以后|请|麻烦)+/, "").replace(/^[：:，、\s]+/, "").replace(/[，。！!、\s]+$/, "").trim();
        if(!topic){ topic = "这件事"; }
        return out("好，「" + topic + "」我转进禁忌区了——不删除，只是以后不再拿它打扰你；想恢复，去记忆页点「恢复提醒」就行。",
          base("drop", "你明确说别再提，这类从你的注意力里退出，转禁忌、不删除。", "high", "", "不投递"),
          { state:"idle", reaction:"none" },
          { memory:[{ fact:topic, source:"对话 · 刚刚", action:"taboo" }] });
      }
      /* ② 延后提醒：时机未到 → 建任务，到点主动发来 */
      if(has("提醒我", "提醒一下")){
        var when = has("明天") ? deferLabel() : (has("后天") ? "后天 9:00" : "晚些时候");
        var title = t.replace(/.*提醒我(一下)?/, "").replace(/^[：:，、\s]+/, "").replace(/[，。！!]+$/, "").trim();
        if(!title){ title = "你交代的事"; }
        return out("判断：延后。时机还没到，现在推只会打扰——我建了个任务存下，" + when + "我主动发来找你，任务已进任务页。",
          base("later", "时机未到，先存下，" + deferLabel() + "我主动发来。", "high", "", "延后至免打扰结束"),
          { state:"working", reaction:"help" },
          { tasks:[{ title:"提醒：" + title, when:when, mode:"later", proactive:"到点了，主动发来提醒你：" + title + "。" }] });
      }
      /* ③ 代拟消息：先草案 + 确认卡，needs_confirm 永远 true。
         收件人只认关系库里真实记下的人，库里没有就先问，不凭空编一个人出来。 */
      var draftPerson = null;
      S.people.forEach(function(p){ if(p.name && t.indexOf(p.name) >= 0){ draftPerson = p; } });
      if(!draftPerson && has("供应商")){
        draftPerson = S.people.filter(function(p){ return (p.role || "").indexOf("供应商") >= 0; })[0] || null;
      }
      var wantsDraft = has("帮我回", "替我回", "拟一版", "起草", "拟一条", "回一条", "回复", "答复") ||
        (draftPerson && has("发给", "告诉", "转告", "消息", "确认"));
      if(wantsDraft){
        if(!draftPerson){
          return out("可以，我先拟——但这条是回给谁的？你说个名字，我拟好先给你看，你点了才发。",
            base("later", "代拟消息要先知道收件人，关系库里还没记下这个人，先问一句。", "medium", "收件人还没定", "待定", "ask"),
            { state:"idle", reaction:"question" }, {});
        }
        var rate = /13\s*%/.test(t) ? "13%" : (/6\s*%/.test(t) ? "6%" : null);
        var said = t.split(/[：:]/).slice(1).join("：").trim();
        var dtext, dunc = "";
        if(said){ dtext = said; }
        else if(rate){ dtext = "您好，税率按 " + rate + " 开票即可，其余按我们说好的来。"; }
        else { dtext = "您好，您说的这件事我收到了，我确认一下，稍后给您明确答复。"; dunc = "具体口径你还没给，草案先留了个稳妥说法，改好再发。"; }
        return out("好，我先拟一版——草案在下面这张确认卡里，带版本号；你补好时间和说明、选好范围，点了发送我才发，绝不擅自发出去。",
          base("now", "代拟消息必须先经你确认（Ask-first），所以现在给确认卡。", said || rate ? "high" : "medium", dunc, "推送"),
          { state:"working", reaction:"help" },
          { draft:{ to:draftPerson.name, text:dtext, needs_confirm:true } });
      }
      /* ④ 记事：边聊边记，不填表 */
      if(has("记住", "记一下", "记一件事", "帮我记", "记录一下")){
        var fact = t.replace(/.*(记住|记一下|记一件事|帮我记|记录一下)[：:，、]?\s*/, "").trim();
        if(!fact){
          return out("记什么？你直接说一句，我边聊边记，不用填表——记完标好来源，没核实的标「未核实」。",
            base("later", "信息还不完整，先问一句，不抢着办。", "medium", "要记的内容还没说", "待定", "ask"),
            { state:"idle", reaction:"question" }, {});
        }
        return out("记下了，已经进记忆页，标了来源和「未核实」。这是事实记忆，先存为你的声明；以后你说别再提，我就把它转禁忌，不删除。",
          base("now", "明确的记事请求，现在就记，带来源和版本。", "high", "", "推送"),
          { state:"working", reaction:"help" },
          { memory:[{ fact:fact, source:"对话 · 刚刚", action:"add" }] });
      }
      /* ⑤ 天气：读参考数据里的天气，没有就如实说还没接进来 */
      if(has("天气", "下雨", "带伞", "冷不冷", "热不热", "穿什么")){
        if(!S.ref.weather.text){
          return out("天气数据还没接进来，我这边暂时读不到。接上之后，这类我只给一句结论，不甩整段预报。",
            base("later", "没有天气数据源，先如实说，不编。", "high", "暂无天气数据", "待定", "nodata"),
            { state:"idle", reaction:"question" }, {});
        }
        return out("今天" + S.ref.weather.text + "，" + S.ref.weather.note + "依据是参考数据里的天气预报。",
          base("reform", "天气只需一句结论，整段预报是噪音，所以改形态。", "high", "参考数据，可能与出门时实况有出入", "推送"),
          { state:"idle", reaction:"none" }, {});
      }
      /* ⑥ 今天安排：读在册日程，没有就如实说 */
      if(has("安排", "日程", "日历", "今天有什么事", "今天有啥事", "几点")){
        if(!S.ref.schedule.length){
          return out("今天还没有记下的日程。你把安排告诉我，或者说「记住：……」，我记下来，明天页也会有。",
            base("now", "问的是今天的安排，手头还没有日程数据，如实说。", "high", "暂无日程数据", "推送"),
            { state:"idle", reaction:"none" }, {});
        }
        var sch = S.ref.schedule.map(function(x){ return x.t + " " + x.n; }).join("、");
        return out("今天 " + S.ref.schedule.length + " 个日程：" + sch + "。",
          base("now", "问的是今天的安排，时机就是现在，结论先行。", "high", "日程来自参考数据", "推送"),
          { state:"idle", reaction:"none" }, {});
      }
      /* ⑦ 任务进度：读在册任务，不编 */
      if(has("任务", "进度", "做完了吗", "办得怎么样")){
        var running = 0, failed = 0;
        S.tasks.forEach(function(x){ if(x.exec.key === "running"){ running++; } if(x.exec.key === "failed"){ failed++; } });
        return out("现在任务页里有 " + S.tasks.length + " 个任务：" + running + " 个执行中、" + failed + " 个失败（原因都写明了，没有假装成功）。点任务页能看每个任务的进度和过程。",
          base("now", "进度直接读在册数据，不估算。", "high", "", "推送"),
          { state:"idle", reaction:"none" }, {});
      }
      /* ⑧ 忙碌语境：容量不够 → 延后，存下不丢 */
      if(has("开会", "在忙", "没空", "忙着", "等会儿", "等一下")){
        return out("判断：延后——你现在容量不够，我先不往下说了。这条我存下，不丢；等你空了，我主动发来。",
          base("later", "容量不够时不往上压事，先存着。", "high", "", "延后至免打扰结束"),
          { state:"idle", reaction:"tired" },
          { tasks:[], proactive:"你忙完了吗？刚才存下的那条，我主动发来：需要我继续的话，回我一句就行。" });
      }
      /* ⑨ 急事 / 泛化帮我：现在给，建任务 */
      if(has("急", "马上", "立刻", "现在就要", "抓紧") || has("帮我")){
        var ttl = t.replace(/[，。！!]+$/, "");
        return out("判断：现在给——时机就是现在。我已经建了任务在办，办完第一时间告诉你；要发出去的内容，还是会先给你确认卡。",
          base("now", "你明确交代且时机紧迫，现在就办。", "high", "", "推送"),
          { state:"working", reaction:"help" },
          { tasks:[{ title:ttl, when:"刚刚", mode:"now" }] });
      }
      /* ⑩ 情绪与招呼（反应标签驱动太阳球一次性动作） */
      if(has("谢谢", "感谢", "辛苦了")){
        return out("不客气，这就是我在场的意思——你忙你的，后面的我盯着。",
          base("now", "一句回应就够，不抢注意力。", "high", "", "推送"),
          { state:"idle", reaction:"thanks" }, {});
      }
      if(has("太好了", "真棒", "太棒了", "喜欢", "开心", "做得好")){
        return out("那就好。这件我记下了：这种处理方式你认可，以后同类的我照这个来，不用你再交代一遍。",
          base("now", "认可也是信息，记下来复用。", "high", "", "推送"),
          { state:"idle", reaction:"praise" }, {});
      }
      if(has("累了", "好累", "心烦", "烦死", "烦了", "困了", "没精神", "难受")){
        return out("那先歇会儿。今天剩下的事我都替你看着，没有必须现在处理的；真有急的我才来找你。你不用回我，去休息。",
          base("later", "你累了，非急事一律往后放，先降强度。", "high", "", "延后至免打扰结束"),
          { state:"idle", reaction:"tired" }, {});
      }
      if(/^(你好|您好|hi|hello|在吗|早上好|晚上好|在不在)/i.test(t)){
        return out("在的。你不用一直打开我——你不在的时候我也在替你留意着：卡片在明天页、任务在跑、没说的都留了痕。你想先办哪件，或者让我先盯着什么？",
          base("now", "打招呼只需确认在场，并交代手头状态。", "high", "", "推送"),
          { state:"idle", reaction:"greet" }, {});
      }
      /* ⑪ 拿不准：明说不确定，给可确认的事实 + 一个补问 */
      if(has("吗", "？", "?", "什么", "怎么", "为什么", "能不能", "可不可以", "是不是")){
        return out("这件我先不乱办——信息还不够。我能确认的是：今天 " + S.ref.schedule.length + " 个日程、任务页 " + S.tasks.length + " 个任务在册。你补一句背景（要记的事、要回的人，还是今天的安排），我就按规矩办。",
          base("later", "信息不足，不猜——先给能确认的，再补问一句。", "low", "缺少这件事的背景", "待定", "ask"),
          { state:"idle", reaction:"question" }, {});
      }
      /* ⑫ 兜底：三个明确选项，不说通用客套 */
      return out("收到。先确认你想让我怎么处理这句——回我序号就行：（1）记进记忆；（2）起草一条回复，先给你确认卡；（3）建成任务，到点我主动发来。你不选，我就先存下，不丢。",
        base("later", "意图不明确时不抢着办，先存下并给三个明确选项。", "low", "意图不明确", "待定", "ask"),
        { state:"idle", reaction:"question" }, {});
    }
  };
  /* ================= Model Adapter（接真模型的接口） =================
     以后接真模型：ModelAdapter.configure("https://模型端点", "Key") 后，
     把同一份 §3 JSON 合同（system 用 TOMORROW_SYSTEM_PROMPT，user 用原话）发给端点，
     返回的 JSON 直接喂给 UI——判断结构、卡片、头像驱动都不用改。
     现在没有端点和 Key，固定走本地 RealBrain，并如实标「模拟脑」。 */
  var ModelAdapter = {
    mode: "local", endpoint: null,
    configure: function(endpoint){ this.endpoint = endpoint || null; this.mode = endpoint ? "remote" : "local"; },
    plan: function(text){
      /* remote 分支需要服务端持 Key 转发（静态页不放 Key），未配置时走本地引擎 */
      return RealBrain.plan(text);
    }
  };
  var Brain = { impl: RealBrain, respond: function(text){ return ModelAdapter.plan(text); } };

  var RX_MAP = { greet:"greet", thanks:"thanks", question:"question", praise:"happy", tired:"soft", help:"do", none:null };
  function brainRespond(userText){
    if(streaming){ return; }
    var plan = Brain.respond(userText);
    /* 双向反馈的另一半：Tomorrow 给用户刚发的那条点一个表情（确认 / 鼓励 / 回应语气），
       来源是脑的 avatar.reaction，映射表在反馈模块的 AI_RX_EMOJI；和回复一起进反馈流落盘上报。 */
    var aiRx = plan.avatar ? AI_RX_EMOJI[plan.avatar.reaction] : null;
    if(aiRx && lastUserWrap){
      var rxWrap = lastUserWrap;
      setTimeout(function(){ setReaction(rxWrap, "ai", aiRx); }, reduced ? 30 : 420);
    }
    pendingFbDecision = plan.judgment ? plan.judgment.decision : null;
    pendingFbOutcome = plan.judgment ? (plan.judgment.outcome || null) : null;
    var rx = RX_MAP[plan.avatar.reaction] || null;
    if(rx && rx !== "do" && rx !== lastReactKind){ tavReact(rx); }
    setStatus("已收到 · 正在判断…");
    streamBotMsg(plan.reply, function(){
      if(lastBotWrap){ var lw = $(".who", lastBotWrap); if(lw && !lw.querySelector(".off-tag")){ lw.insertAdjacentHTML("beforeend", '<span class="pro-tag off-tag">离线 · 本地规则</span>'); } }
      /* 判断行（A2 / B3 / B4）：折叠态 = 决定标签（或中性结果签）+ 理由 +（有不确定时）「不确定：…」；
         不再显示把握等级——规格 §2「没有分数、等级」，confidence 只留在 §3 合同里给模型用。
         B3 渲染规则：判断带 outcome 时用中性结果签（ask → 先问一句 / nodata → 如实说明）代替决定标签；
         一个 decision 为 later 的判断，只要回复是澄清问题，就渲染为「先问一句」，
         绝不渲染为「延后 · 明天 9:00 再给」这类投递标签。
         点按判断行展开「判断详情」：四项输入（未算出的显示「待定」，见 B9）+ 后台结果（有值才显示，见 A1）+ 决定；默认折叠。 */
      if(lastBotWrap && plan.judgment){
        var j = plan.judgment;
        var jWrap = document.createElement("div");
        var tagHtml = j.outcome
          ? '<span class="tag tag-outcome">' + (j.outcome === "ask" ? "先问一句" : "如实说明") + '</span>'
          : '<span class="tag ' + DEC_TAG[j.decision].cls + '">' + DEC_TAG[j.decision].label + '</span>';
        var ji = j.inputs || {};
        var detailHtml = '<div class="judge" aria-label="判断输入"><span>容量 <b>' + esc(inputOr(ji.capacity)) + '</b></span><span>上下文 <b>' + esc(inputOr(ji.context)) + '</b></span><span>关系 <b>' + esc(inputOr(ji.relation)) + '</b></span><span>此刻 <b>' + esc(inputOr(ji.timing)) + '</b></span></div>' +
          (j.backend ? '<p class="jd-line">后台结果：<b>' + esc(j.backend) + '</b></p>' : '') +
          '<p class="jd-line">决定：<b>' + DEC_TAG[j.decision].label.replace("● ", "") + '</b></p>';
        jWrap.innerHTML = '<button class="judge-line" type="button" aria-expanded="false" aria-label="判断详情，点按展开或收起">' + tagHtml +
          '<span style="font-size:var(--text-xs);color:var(--color-ink-3)">' + esc(j.reason) + '</span>' +
          (j.uncertain ? '<span class="jl-unc">不确定：' + esc(j.uncertain) + '</span>' : '') +
          '<svg class="jl-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>' +
          '<div class="judge-detail" hidden>' + detailHtml + '</div>';
        var jlBtn = $(".judge-line", jWrap), jlDetail = $(".judge-detail", jWrap);
        jlBtn.addEventListener("click", function(){
          var open = jlDetail.hidden;
          jlDetail.hidden = !open;
          jlBtn.setAttribute("aria-expanded", open ? "true" : "false");
          scrollDrawer();
        });
        lastBotWrap.appendChild(jWrap);
        scrollDrawer();
      }
      /* 头像状态由 plan.avatar.state 驱动；有任务/草案时先进执行态一小段 */
      var willWork = (plan.tasks && plan.tasks.length) || plan.draft;
      if(plan.avatar.state === "working" || willWork){
        setAvatarState("working");
        setTimeout(function(){ if(!streaming){ setAvatarState("idle"); } }, reduced ? 60 : 1900);
      }
      (plan.memory || []).forEach(function(m){
        if(m.action === "taboo"){ brainAddTaboo(m.fact); showToast("已转入禁忌，不再提醒（没有删除）"); }
        if(m.action === "add"){ brainAddFact(m.fact); showToast("已记进记忆页"); }
        if(m.action === "correct"){ brainAddFact(m.fact); showToast("已记进记忆页"); }
      });
      (plan.tasks || []).forEach(function(tk){
        var created = brainCreateTask(tk.title, tk.when, tk.mode, plan.judgment ? plan.judgment.inputs : null);
        showToast("任务已建，在任务页能看到");
        if(tk.proactive){ scheduleProactive(tk.proactive, 15000); }
      });
      /* A5：§3 合同的 cards 数组有了消费者——模型返回的卡照原样进明天页卡片流
         （决定 / 理由 / 依据都用卡自带的），前端不编造任何卡片 */
      if(plan.cards && plan.cards.length){
        var newCards = [];
        plan.cards.forEach(function(c){
          if(!c || !DEC_TAG[c.decision]){ return; }
          newCards.push({
            id: c.id || ("card-" + Date.now() + "-" + Math.floor(Math.random() * 1e6)),
            title: c.title || "未命名卡片",
            decision: c.decision,
            timeLabel: c.timeLabel || "刚刚",
            reason: c.reason || "",
            inputs: c.inputs || {},
            conclusion: c.conclusion || "",
            basis: c.basis || "",
            uncertain: c.uncertain || "",
            sources: c.sources || [],
            backend: c.backend || ""
          });
        });
        if(newCards.length){ S.cards = newCards.concat(S.cards); save(); renderToday(); }
      }
      if(plan.proactive){ scheduleProactive(plan.proactive, 15000); }
      if(plan.draft){ showDraftCard(plan.draft, plan.judgment); }
    });
  }
  var lastReactKind = null;
  function botReply(userText){
    /* 实时反馈：用户一发消息，头像立刻进聆听（眼睛变大、光晕变亮），并按内容先做一次性反应；
       随后脑处理时进思考，流式回复时进回答（眼睛轻轻起伏），生成任务时进执行 */
    var text = userText || "";
    setAvatarState("listening");
    lastReactKind = detectReaction(text);
    if(lastReactKind && lastReactKind !== "do"){ tavReact(lastReactKind); }
    setTimeout(function(){
      /* 情境可视化：命中生成类说法时不走普通回复，直接按情境出可视化卡（简报 / 汇报 / 对比） */
      var isViz = /可视化/.test(text) || (/对比|汇报|报告|简报|早报/.test(text) && /生成|做|给我|来|页|看看/.test(text));
      if(isViz){ handleVizRequest(text); } else if(apiOn()){ serverRespond(text); } else { brainRespond(text); }
    }, reduced ? 40 : 650);
  }
  $$("[data-chip]").forEach(function(chip){
    chip.addEventListener("click", function(){
      if(streaming){ return; }
      addUserMsg(chip.getAttribute("data-chip"));
      botReply(chip.getAttribute("data-chip"));
    });
  });
  /* 输入条：自适应高度（上限后内部滚动）+ 回车发送 + 空态弱化 */
  function autoGrow(){
    composerInput.style.height = "auto";
    composerInput.style.height = Math.min(composerInput.scrollHeight, 96) + "px";
    refreshSend();
  }
  composerInput.addEventListener("input", autoGrow);
  composerInput.addEventListener("keydown", function(e){
    if(e.key === "Enter" && !e.shiftKey){ e.preventDefault(); $("#composer").requestSubmit(); }
  });
  $("#composer").addEventListener("submit", function(e){
    e.preventDefault();
    if(streaming){ stopStream(); return; }
    var v = composerInput.value.trim();
    if(!v){ return; }
    addUserMsg(v, pendingQuote); clearQuote(); composerInput.value = ""; autoGrow();
    hidePlus();
    /* 发送后收起键盘、Tab 栏恢复（追加需求：发送也是键盘关闭时机） */
    setKb(false);
    if(document.activeElement === composerInput){ composerInput.blur(); }
    botReply(v);
  });
  /* ---------- 键盘弹出处理（追加 bug：键盘上方不该夹着 Tab 栏和说明行） ----------
     双保险：① focusin/focusout 先行切换（避免 iOS 上 Tab 栏闪一下）；
     ② visualViewport resize 为准（iOS Safari 键盘主要靠它），算出键盘高度写 --kb；
     ③ window resize 兜底。只在 <1024 生效，桌面左栏不受影响。 */
  var kbOpen = false;
  function setKb(open){
    if(open === kbOpen){ if(open){ scrollDrawer(); } return; }
    kbOpen = open;
    document.documentElement.classList.toggle("kb-open", open);
    if(open){ setTimeout(scrollDrawer, 60); }
  }
  function isTextField(el){
    return el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && /^(text|search|url|tel|email|password|number)?$/.test(el.type || "text")));
  }
  function vvSync(){
    if(window.innerWidth >= 1024){ setKb(false); return; }
    var vv = window.visualViewport;
    if(!vv){ return; }
    var kb = Math.max(0, window.innerHeight - vv.height - (vv.offsetTop || 0));
    document.documentElement.style.setProperty("--kb", kb + "px");
    if(kb > 120){ setKb(true); }
    else if(kb < 60 && !isTextField(document.activeElement)){ setKb(false); }
    if(kbOpen){ scrollDrawer(); }
  }
  if(window.visualViewport){
    window.visualViewport.addEventListener("resize", vvSync);
    window.visualViewport.addEventListener("scroll", vvSync);
  }
  window.addEventListener("resize", vvSync);
  document.addEventListener("focusin", function(e){
    if(window.innerWidth >= 1024){ return; }
    if(isTextField(e.target)){ setKb(true); vvSync(); }
  });
  document.addEventListener("focusout", function(e){
    if(!isTextField(e.target)){ return; }
    setTimeout(function(){
      var vv = window.visualViewport;
      var kb = vv ? (window.innerHeight - vv.height) : 0;
      if(!isTextField(document.activeElement) && kb < 120){ setKb(false); }
    }, 120);
  });
  refreshSend();
  /* + 菜单：附件类入口收在一处，不另占输入条 */
  var plusBtn = $("#plusBtn"), plusMenu = $("#plusMenu");
  function hidePlus(){ plusMenu.hidden = true; plusBtn.setAttribute("aria-expanded","false"); }
  plusBtn.addEventListener("click", function(){
    var open = plusMenu.hidden;
    plusMenu.hidden = !open;
    plusBtn.setAttribute("aria-expanded", open ? "true" : "false");
  });
  document.addEventListener("click", function(e){
    if(plusMenu.hidden){ return; }
    if(e.target.closest && (e.target.closest("#plusMenu") || e.target.closest("#plusBtn"))){ return; }
    hidePlus();
  });
  var attachInput = document.createElement("input");
  attachInput.type = "file"; attachInput.hidden = true;
  document.body.appendChild(attachInput);
  attachInput.addEventListener("change", function(){
    if(attachInput.files && attachInput.files[0]){
      var nm = attachInput.files[0].name;
      composerInput.value = (composerInput.value ? composerInput.value + " " : "") + "（附件：" + nm + "）";
      autoGrow(); composerInput.focus();
      showToast("已把附件名带进输入框，内容请在发送前核对");
    }
    attachInput.value = "";
  });
  $$("[data-plus]", plusMenu).forEach(function(b){
    b.addEventListener("click", function(){
      hidePlus();
      var kind = b.getAttribute("data-plus");
      if(kind === "从任务里选"){ goTab("tasks"); return; }
      attachInput.accept = kind === "拍照" ? "image/*" : "";
      attachInput.click();
    });
  });
  /* 麦克风 = 听写（填回输入框、可改再发）；和实时语音是两件事。
     优先用浏览器自带的语音识别（webkitSpeechRecognition）；设备不支持时如实提示，不假装转写。 */
  var micBtn = $("#micBtn"), recog = null, listening = false;
  function browserDictate(){
    if(listening && recog){ recog.stop(); return; }
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if(!SR){
      showToast("这台设备的浏览器不支持语音识别，请直接打字");
      composerInput.focus();
      return;
    }
    recog = new SR();
    recog.lang = "zh-CN"; recog.interimResults = true;
    recog.onresult = function(ev){
      var txt = "";
      for(var i = 0; i < ev.results.length; i++){ txt += ev.results[i][0].transcript; }
      composerInput.value = txt; autoGrow();
    };
    recog.onend = function(){
      listening = false; micBtn.classList.remove("listening");
      composerInput.placeholder = "发消息给 Tomorrow";
      if(composerInput.value.trim()){ showToast("已转成文字，可改完再发"); }
    };
    recog.onerror = function(){ showToast("没听清，请再试一次或直接打字"); };
    listening = true; micBtn.classList.add("listening");
    composerInput.placeholder = "正在聆听…说完再点一次麦克风";
    recog.start();
  }
  /* C1：听写优先走后端 ASR（DashScope，16k PCM）；后端未开启（503）时才明示改用浏览器识别 */
  var micRec = null, micUseBrowser = false;
  micBtn.addEventListener("click", function(){
    if(!apiOn() || micUseBrowser){ browserDictate(); return; }
    if(micRec){ micStop(); return; }
    var rec = pcmRecorder({ silenceMs: 1500, onAuto: function(){ if(micRec === rec){ micStop(); } } });
    micRec = rec;
    rec.start().then(function(){
      micBtn.classList.add("listening");
      composerInput.placeholder = "正在聆听…说完停一下，或再点一次麦克风";
    }, function(err){ micRec = null; showToast("没拿到麦克风：" + ((err && err.message) || err)); });
  });
  function micStop(){
    var rec = micRec; micRec = null;
    micBtn.classList.remove("listening");
    composerInput.placeholder = "正在识别…";
    rec.stop().then(asrSend).then(function(res){
      composerInput.placeholder = "发消息给 Tomorrow";
      if(res.ok){ composerInput.value = (composerInput.value ? composerInput.value + " " : "") + res.text; autoGrow(); showToast("已转成文字，可改完再发"); return; }
      if(res.status === 503){ micUseBrowser = true; showToast("后端语音识别没开启（" + res.message + "），再点麦克风将改用浏览器自带识别"); return; }
      showToast("没听清：" + res.message);
    });
  }

  /* 三层展开：第 1 层状态条 → 第 2 层任务清单 → 第 3 层审计明细 */
  var workbar = $("#workbar"), worklayers = $("#worklayers");
  workbar.addEventListener("click", function(){
    var open = worklayers.hidden;
    worklayers.hidden = !open;
    workbar.setAttribute("aria-expanded", open ? "true" : "false");
    setAvatarState(open ? "working" : "idle");
  });
  $$("[data-step]", worklayers).forEach(function(b){
    b.addEventListener("click", function(){
      var audit = b.nextElementSibling;
      var open = audit.hidden;
      audit.hidden = !open;
      b.setAttribute("aria-expanded", open ? "true" : "false");
    });
  });

  /* ---------- 发送前确认卡（FE1：版本 + 补答 + 确认闸 + 409 过期 + 读回） ----------
     草案带版本号；新草案生成时，旧卡变“过期版本”黄条并给读回入口（409 语义）。
     发送是处理中状态：按钮禁点 + loading，防重复提交；发送结果落成任务可查。 */
  if(!S.draftState){ S.draftState = { status:"none", scope:"仅这一次" }; }
  var openDraftWrap = null;
  function markDraftStale(wrap, oldVer){
    if(!wrap || wrap.querySelector(".banner-warn")){ return; }
    var banner = document.createElement("div");
    banner.className = "banner banner-warn"; banner.setAttribute("role","status");
    banner.innerHTML = '<span class="tx">草案有新版本了：这张是旧的 v' + oldVer + '，内容可能过期，先看新版再确认。</span>';
    var readBtn = document.createElement("button");
    readBtn.className = "act"; readBtn.type = "button"; readBtn.textContent = "看新版";
    readBtn.addEventListener("click", function(){
      if(openDraftWrap){ openDraftWrap.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block:"center" }); }
    });
    banner.appendChild(readBtn);
    var card = $(".draft-card", wrap);
    if(card){ card.insertBefore(banner, card.firstChild); }
    $$("button", wrap).forEach(function(b){ if(b !== readBtn){ b.disabled = true; } });
  }
  function showDraftCard(draft, judgment){
    if(openDraftWrap){ markDraftStale(openDraftWrap, S.draftSeq); }
    S.draftSeq += 1;
    var ver = S.draftSeq;
    S.draftState = { status:"open", scope: S.draftState.scope || "仅这一次" };
    save();
    var wrap = document.createElement("div");
    wrap.className = "msg";
    wrap.style.maxWidth = "100%"; wrap.style.width = "100%";
    /* A3：确认前先把判断亮出来——决定标签 + 理由，有不确定项就用卡片折叠区同款样式列出，
       确认闸最需要看的正是「不确定：…」 */
    var judgeHtml = "";
    if(judgment){
      var jTag = DEC_TAG[judgment.decision];
      judgeHtml = '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:6px 0 2px">' +
        (jTag ? '<span class="tag ' + jTag.cls + '">' + jTag.label + '</span>' : '') +
        '<span style="font-size:var(--text-xs);color:var(--color-ink-3)">' + esc(judgment.reason || "") + '</span></div>' +
        (judgment.uncertain ? '<p class="uncertain"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16.5h.01"/></svg><span>不确定：' + esc(judgment.uncertain) + '</span></p>' : '');
    }
    wrap.innerHTML =
      '<div class="who"><span class="tav" aria-hidden="true">' + tavInner() + '</span><span class="meta">Tomorrow · 刚刚</span></div>' +
      '<div class="draft-card">' +
        '<p class="t">发送前确认 · 代拟回复 <span class="draft-ver">草案 v' + ver + '</span></p>' +
        judgeHtml +
        '<p class="small">收件人：' + esc(draft.to) + '</p>' +
        '<textarea class="mini-input draft-text" rows="3" aria-label="草案内容，可改">' + esc(draft.text) + '</textarea>' +
        '<div class="draft-supply">' +
          '<span><label for="dsTime' + ver + '">补答 · 时间</label><input class="mini-input" id="dsTime' + ver + '" type="text" placeholder="比如：今天内发出"></span>' +
          '<span><label for="dsNote' + ver + '">补答 · 说明</label><input class="mini-input" id="dsNote' + ver + '" type="text" placeholder="比如：附上文件"></span>' +
        '</div>' +
        '<p class="gate-note" style="margin-top:10px">先问再发（Ask-first）：没确认不会发送。选一个允许范围，或拒绝：</p>' +
        '<div class="scopes" role="radiogroup" aria-label="允许范围">' +
          '<button class="scope on" type="button" role="radio" aria-checked="true" data-scope="仅这一次">仅这一次</button>' +
          '<button class="scope" type="button" role="radio" aria-checked="false" data-scope="这个任务内">这个任务内</button>' +
          '<button class="scope" type="button" role="radio" aria-checked="false" data-scope="始终允许">始终允许</button>' +
        '</div>' +
        '<div class="row">' +
          '<button class="btn btn-quiet draft-deny" type="button">拒绝</button>' +
          '<button class="btn btn-ghost draft-copy" type="button">复制</button>' +
          '<button class="btn btn-primary draft-send" type="button">发送</button>' +
        '</div>' +
        '<p class="small draft-status" style="margin-top:8px">状态：待确认 · v' + ver + '</p>' +
        '<button class="detail-link draft-detail" type="button" aria-expanded="false">查看任务详情</button>' +
        '<div class="audit draft-audit" hidden style="margin-left:0">确认后会把上面这条消息发给' + esc(draft.to) + '，并在任务页留一条执行记录。<br>拒绝不会发送，草案留在对话里。</div>' +
      '</div>' +
      '<span class="meta">Tomorrow · 草案不会自动发送</span>';
    chatBody.appendChild(wrap);
    openDraftWrap = wrap;
    setAvatarState(avatarState);
    scrollDrawer();
    var scopeLabel = S.draftState.scope, done = false, sending = false;
    $$(".scope", wrap).forEach(function(sc){
      if(sc.getAttribute("data-scope") === scopeLabel){
        $$(".scope", wrap).forEach(function(x){ x.classList.remove("on"); x.setAttribute("aria-checked","false"); });
        sc.classList.add("on"); sc.setAttribute("aria-checked","true");
      }
      sc.addEventListener("click", function(){
        if(done || sending){ return; }
        $$(".scope", wrap).forEach(function(x){ x.classList.remove("on"); x.setAttribute("aria-checked","false"); });
        sc.classList.add("on"); sc.setAttribute("aria-checked","true");
        scopeLabel = sc.getAttribute("data-scope");
        S.draftState.scope = scopeLabel; save();
      });
    });
    $(".draft-copy", wrap).addEventListener("click", function(){
      copyText($(".draft-text", wrap).value, function(){ showToast("草稿已复制"); });
    });
    $(".draft-detail", wrap).addEventListener("click", function(){
      var audit = $(".draft-audit", wrap);
      var open = audit.hidden;
      audit.hidden = !open;
      this.setAttribute("aria-expanded", open ? "true" : "false");
      this.textContent = open ? "收起任务详情" : "查看任务详情";
    });
    $(".draft-deny", wrap).addEventListener("click", function(){
      if(done || sending){ return; }
      done = true;
      S.draftState.status = "denied"; save();
      $(".draft-status", wrap).textContent = "状态：已拒绝 · v" + ver + "，不会发送。草稿留在对话里，你改主意随时说。";
      $$(".draft-send, .draft-deny", wrap).forEach(function(b){ b.disabled = true; });
      showToast("已拒绝发送");
    });
    $(".draft-send", wrap).addEventListener("click", function(){
      if(done || sending){ return; }
      sending = true;
      var sendBtn = this;
      sendBtn.disabled = true;
      sendBtn.innerHTML = '<span class="spin"></span> 发送中…';
      $(".draft-deny", wrap).disabled = true;
      var text = $(".draft-text", wrap).value;
      var time = $("#dsTime" + ver, wrap).value.trim(), note = $("#dsNote" + ver, wrap).value.trim();
      setTimeout(function(){
        done = true; sending = false;
        S.draftState.status = "sent"; save();
        sendBtn.textContent = "已发送";
        $(".draft-status", wrap).textContent = "状态：已按「" + scopeLabel + "」发送 · v" + ver + (time ? " · 时间：" + time : "") + (note ? " · 说明：" + note : "") + "。执行记录在任务页可查。";
        var task = {
          id: genTaskId(), title:"发送消息给" + draft.to, time:"刚刚",
          exec:{cls:"tag-ok", label:"执行 · 已完成", key:"succeeded"},
          disp:{cls:"tag-now", label:"处置 · 待处置", key:"pending"},
          conclusion:"消息已发出：「" + text + "」",
          basis:"草案 v" + ver + "，你选的范围：" + scopeLabel + (time ? "；补答时间：" + time : "") + (note ? "；补答说明：" + note : ""),
          uncertain:"送达状态暂无回执，无法核实。",
          sources:["对话草案 v" + ver + " · 刚刚"],
          backend:"推送", why:"你确认后才发的（Ask-first），范围：" + scopeLabel + "。",
          decision:"now",
          inputs:(function(){ var m = brainMatch(draft.to + " " + text); return {capacity:"够", context:m.context, relation:m.relation, timing:"合适"}; })(),
          steps:[ {t:"拟好草案", d:"v" + ver + "，带确认闸", s:"ok"}, {t:"你确认发送", d:"范围：" + scopeLabel, s:"ok"}, {t:"发送", d:"已记录执行", s:"ok"} ]
        };
        S.tasks.unshift(task);
        save(); renderTasks();
        if(openDraftWrap === wrap){ openDraftWrap = null; }
        showToast("已发送 · 范围：" + scopeLabel);
      }, reduced ? 60 : 700);
    });
  }

  /* ---------- 虚拟形象 · 实时状态（全站同步：对话头 / 明天 / 我的 / 消息内小头像 / 引导） ---------- */
  var avatarState = "idle";
  function setAvatarState(state){
    avatarState = state;
    $$(".tav").forEach(function(el){ el.setAttribute("data-state", state); });
    var pv = $("#avPreview");
    if(pv){ pv.setAttribute("data-state", state); }
  }
  setAvatarState("idle");
  /* 我的页 · 状态预览片：只预览设置区里的大形象，不影响正在进行的对话 */
  var AV_LABELS = { idle:"在场", listening:"聆听", thinking:"思考", speaking:"说话", working:"工作" };
  $$("[data-avstate]").forEach(function(chip){
    chip.addEventListener("click", function(){
      $$("[data-avstate]").forEach(function(x){ x.classList.remove("on"); });
      chip.classList.add("on");
      var st = chip.getAttribute("data-avstate");
      var pv = $("#avPreview");
      if(pv){ pv.setAttribute("data-state", st); }
      var lab = $("#avStateLabel");
      if(lab){ lab.textContent = AV_LABELS[st] || st; }
    });
  });

  /* ---------- 实时语音会话（与听写分开：波形键 / 电话键 / 语音聊聊进入） ---------- */
  var voiceSession = $("#voiceSession"), vsAvatar = $("#vsAvatar"), vsStateEl = $("#vsState"), vsSub = $("#vsSub"),
      vsWave = $("#vsWave"), vsTimerEl = $("#vsTimer"), vsTranscript = $("#vsTranscript"),
      vsUserLine = $("#vsUserLine"), vsBotLine = $("#vsBotLine"),
      vsTalk = $("#vsTalk"), vsMute = $("#vsMute"), vsCaps = $("#vsCaps"), vsTalkLabel = $("#vsTalkLabel");
  var vsOpen = false, vsBusy = false, vsMuted = false, vsSecs = 0, vsClock = null, vsTimers = [], vsTypeTimer = null, vsTypeState = null;
  var vsRec = null, vsTurnSeq = 0;
  function vsLater(fn, ms){ vsTimers.push(setTimeout(fn, ms)); }
  function vsClearTimers(){
    vsTimers.forEach(function(t){ clearTimeout(t); }); vsTimers = [];
    if(vsTypeTimer){ clearInterval(vsTypeTimer); vsTypeTimer = null; }
    vsTypeState = null;
  }
  /* 实时声波：36 根细条随机游走再向目标平滑靠拢，幅度随状态走（聆听 .6 / 说话 1 / 思考 .26 / 静音 .05）；减动效时只画一帧静态形状 */
  var vsBars = [], vsLevels = [], vsTargets = [], vsRaf = null, vsPhase = 0, vsLvl = 0;
  (function(){
    var N = 36;
    for(var i = 0; i < N; i++){
      var b = document.createElement("i"); vsWave.appendChild(b); vsBars.push(b);
      vsLevels.push(.1); vsTargets.push(.1);
      if(reduced){ b.style.transform = "scaleY(" + (.16 + .3 * Math.sin(Math.PI * i / (N - 1))).toFixed(2) + ")"; }
    }
  })();
  function vsWaveStart(){ if(reduced || vsRaf !== null){ return; } vsRaf = requestAnimationFrame(vsWaveTick); }
  function vsWaveStop(){ if(vsRaf !== null){ cancelAnimationFrame(vsRaf); vsRaf = null; } }
  function vsWaveTick(){
    vsRaf = requestAnimationFrame(vsWaveTick);
    vsPhase += .09;
    var st = voiceSession.getAttribute("data-state");
    var amp = vsMuted ? .05 : st === "speaking" ? 1 : st === "listening" ? .6 : st === "thinking" ? .26 : .08;
    var n = vsBars.length;
    for(var i = 0; i < n; i++){
      if(Math.random() < .16){ vsTargets[i] = (.12 + Math.random() * .88) * amp; }
      var shape = .4 + .6 * Math.sin(Math.PI * i / (n - 1));
      var target = Math.max(.05, vsTargets[i] * shape + .05 * Math.sin(vsPhase + i * .6) * amp);
      vsLevels[i] += (target - vsLevels[i]) * .34;
      vsBars[i].style.transform = "scaleY(" + vsLevels[i].toFixed(3) + ")";
    }
    /* 声压反应：把整帧平均声压平滑成 --lvl，形象缩放与光晕亮度跟着声音走（GPT 式反应球） */
    var sum = 0;
    for(var j = 0; j < n; j++){ sum += vsLevels[j]; }
    vsLvl += ((sum / n) - vsLvl) * .18;
    voiceSession.style.setProperty("--lvl", vsLvl.toFixed(3));
  }
  /* 说话键两态：一轮进行中变白底「打断」，点它插话 */
  function vsTalkReset(){ vsTalk.classList.remove("interrupt"); vsTalk.setAttribute("aria-label", "说话一轮"); if(vsTalkLabel){ vsTalkLabel.textContent = "说话"; } }
  function vsTalkBusy(){ vsTalk.classList.add("interrupt"); vsTalk.setAttribute("aria-label", "打断"); if(vsTalkLabel){ vsTalkLabel.textContent = "打断"; } }
  function vsInterrupt(){
    if(vsRec){ vsFinishListen(); return; }
    var st = voiceSession.getAttribute("data-state");
    if(st === "speaking" && ttsAudio){ try { ttsAudio.pause(); } catch(e){} ttsAudio = null; }
    if(st === "speaking"){
      /* 正在说：截断在当前字，回到聆听 */
      vsClearTimers(); vsBusy = false; vsTalkReset();
      vsSetState("listening", "在听 · 你说话就行", "刚刚那句被你打断了，你继续说");
    } else if(vsTypeState){
      /* 你的话还在出字幕：一次出完，进入下一步 */
      var cur = vsTypeState; vsTypeState = null;
      if(vsTypeTimer){ clearInterval(vsTypeTimer); vsTypeTimer = null; }
      $(".tx", cur.el).textContent = cur.text;
      if(cur.done){ cur.done(); }
    } else {
      /* 思考中：真实请求在路上，不编回答；放弃这一轮，回到聆听 */
      vsTurnSeq++; vsClearTimers(); vsBusy = false; vsTalkReset();
      vsSetState("listening", "在听 · 这一轮已放弃", "点「说话」重新说");
    }
  }
  function vsSetState(state, label, sub){
    voiceSession.setAttribute("data-state", state);
    vsAvatar.setAttribute("data-state", state);
    setAvatarState(state);
    if(label){ vsStateEl.textContent = label; }
    if(sub !== undefined){ vsSub.textContent = sub; }
    vsWave.classList.toggle("active", state === "listening" || state === "speaking");
  }
  function vsType(lineEl, text, stepMs, done){
    lineEl.hidden = false;
    var tx = $(".tx", lineEl);
    if(reduced){ tx.textContent = text; if(done){ done(); } return; }
    var i = 0; tx.textContent = "";
    vsTypeState = { el: lineEl, text: text, done: done };
    vsTypeTimer = setInterval(function(){
      i++;
      tx.textContent = text.slice(0, i);
      if(i >= text.length){ clearInterval(vsTypeTimer); vsTypeTimer = null; vsTypeState = null; if(done){ done(); } }
    }, stepMs);
  }
  function openVoice(){
    if(vsOpen){ return; }
    vsOpen = true; vsBusy = false; vsMuted = false; vsSecs = 0;
    voiceSession.hidden = false;
    vsTalkReset(); vsWaveStart();
    vsUserLine.hidden = true; vsBotLine.hidden = true;
    $(".tx", vsUserLine).textContent = ""; $(".tx", vsBotLine).textContent = "";
    vsMute.classList.remove("on"); vsMute.setAttribute("aria-pressed","false");
    vsTimerEl.textContent = "00:00";
    vsSetState("listening", "在听 · 你说话就行", "");
    setStatus("语音对话中 · 在听");
    vsClock = setInterval(function(){
      vsSecs++;
      var m = String(Math.floor(vsSecs / 60)), s = String(vsSecs % 60);
      vsTimerEl.textContent = (m.length < 2 ? "0" + m : m) + ":" + (s.length < 2 ? "0" + s : s);
    }, 1000);
  }
  function closeVoice(toKeyboard){
    if(!vsOpen){ return; }
    vsOpen = false; vsBusy = false; vsTurnSeq++;
    if(vsRec){ var vr = vsRec; vsRec = null; vr.stop(); }
    if(ttsAudio){ try { ttsAudio.pause(); } catch(e){} ttsAudio = null; }
    vsClearTimers(); vsWaveStop(); vsTalkReset();
    vsLvl = 0; voiceSession.style.setProperty("--lvl", "0");
    if(vsClock){ clearInterval(vsClock); vsClock = null; }
    voiceSession.hidden = true;
    setAvatarState("idle"); setStatus(STATUS_IDLE);
    if(toKeyboard){
      composerInput.focus();
      showToast("已切回打字");
    } else {
      var mins = Math.floor(vsSecs / 60), secs = vsSecs % 60;
      var dur = mins > 0 ? mins + " 分 " + secs + " 秒" : secs + " 秒";
      var wrap = document.createElement("div");
      wrap.className = "msg";
      wrap.innerHTML = '<div class="who"><span class="tav" aria-hidden="true">' + tavInner() + '</span><span class="meta">Tomorrow · 刚刚</span><span class="pro-tag">语音记录</span></div>' +
        '<div class="bubble"></div>';
      $(".bubble", wrap).textContent = "语音对话结束 · 本次 " + dur + "。";
      wrap._fbTarget = "voice_summary";
      chatBody.appendChild(wrap); attachFeedback(wrap, "voice_summary"); setAvatarState("idle"); scrollDrawer();
      showToast("语音对话已结束，记录已放回对话");
    }
  }
  $$("[data-voice-open]").forEach(function(b){ b.addEventListener("click", openVoice); });
  /* 点太阳球本身：一轮进行中 = 打断（GPT 式点球插话），空闲时 = 开始说话一轮 */
  vsAvatar.addEventListener("click", function(){
    if(!vsOpen){ return; }
    if(vsBusy){ vsInterrupt(); }
    else if(!vsMuted){ vsTalk.click(); }
  });
  $("#vsEnd").addEventListener("click", function(){ closeVoice(false); });
  $("#vsKeys").addEventListener("click", function(){ closeVoice(true); });
  vsCaps.addEventListener("click", function(){
    var on = vsCaps.getAttribute("aria-pressed") !== "true";
    vsCaps.setAttribute("aria-pressed", on ? "true" : "false");
    vsTranscript.hidden = !on;
  });
  vsMute.addEventListener("click", function(){
    vsMuted = !vsMuted;
    vsMute.classList.toggle("on", vsMuted);
    vsMute.setAttribute("aria-pressed", vsMuted ? "true" : "false");
    if(vsMuted){
      vsClearTimers(); vsBusy = false; vsTalkReset();
      vsSetState("idle", "已静音", "我听不见你，点麦克风继续");
    } else {
      vsSetState("listening", "在听 · 你说话就行", "");
    }
  });
  /* 一轮对话：聆听（你的话逐字上字幕）→ 思考 → 说话（回答逐字上字幕，眼神同步起伏）→ 回到聆听；进行中点同一键即打断 */
  /* 一轮真实语音：录音（停顿自动提交）→ 后端 ASR → 同一条对话真链路 → 后端 TTS 朗读 → 回到聆听；进行中点同一键即打断 */
  vsTalk.addEventListener("click", function(){
    if(!vsOpen || vsMuted){ return; }
    if(vsBusy){ vsInterrupt(); return; }
    if(!apiOn()){ vsSetState("idle", "离线模式", "实时语音需要连上 Tomorrow 服务，先用打字吧"); return; }
    vsBusy = true; vsTalkBusy();
    vsUserLine.hidden = true; vsBotLine.hidden = true; $(".tx", vsUserLine).textContent = ""; $(".tx", vsBotLine).textContent = "";
    vsSetState("listening", "正在聆听…", "说完停一下，我就开始听");
    var rec = pcmRecorder({ silenceMs: 650, onAuto: function(){ if(vsRec === rec){ vsFinishListen(); } } });
    vsRec = rec;
    rec.start().catch(function(err){
      vsRec = null; vsBusy = false; vsTalkReset();
      vsSetState("idle", "没拿到麦克风", String((err && err.message) || err));
    });
  });
  function vsFinishListen(){
    var rec = vsRec; vsRec = null; if(!rec){ return; }
    var seq = ++vsTurnSeq;
    vsSetState("thinking", "正在听写…", "");
    var back = function(label, sub){ if(seq !== vsTurnSeq){ return; } vsBusy = false; vsTalkReset(); vsSetState("listening", label || "在听 · 点「说话」再来一轮", sub || ""); };
    rec.stop().then(asrSend).then(function(res){
      if(seq !== vsTurnSeq){ return; }
      if(!res.ok){ back("没听清", res.message); return; }
      vsUserLine.hidden = false; $(".tx", vsUserLine).textContent = res.text;
      vsSetState("thinking", "正在思考…", "");
      addUserMsg(res.text);
      return serverRespond(res.text).then(function(reply){
        if(seq !== vsTurnSeq){ return; }
        vsSetState("speaking", "正在说话…", "回答也会同步出字幕");
        vsBotLine.hidden = false; $(".tx", vsBotLine).textContent = reply || "";
        return (S.prefs.voiceRead === false ? Promise.resolve(false) : speakText(reply)).then(function(){ back(); });
      });
    }).catch(function(e){ back("出错了", String((e && e.message) || e)); });
  }

  /* ---------- 首次使用引导 · 三步版（动画先行：第一屏看它现场分流，按钮即时出现、点演示可跳过动画 → 第二屏认识一下（称呼一个输入 + 身份四个点选，点选当场反馈会怎么分轻重）→ 第三屏点泡泡选先盯什么，收尾给「已按所选调整」回执 → 庆祝进入；每步可跳过，跳过不追问、全跳过不假装记下） ---------- */
  var onboarding = $("#onboarding"), obBody = $("#obBody"), obControls = $("#obControls"), obStepLabel = $("#obStepLabel");
  var obDots = $("#obDots"), obRing = $("#obBurstRing");
  var obDone = false, obFocus = "", obName = "", obIdentity = "", obTimers = [], obStepNow = 0;
  var obTryText = "", obTryPile = "", obFocusSet = [];
  function obLater(fn, ms){ obTimers.push(setTimeout(fn, ms)); }
  function obClearTimers(){ obTimers.forEach(function(t){ clearTimeout(t); }); obTimers = []; }
  function obEsc(s){ return String(s).replace(/[&<>"']/g, function(c){ return { "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]; }); }
  function obSetStep(n, label){
    obStepNow = n;
    obStepLabel.textContent = label;
    if(onboarding){ onboarding.classList.toggle("compact", n === 3); }
    if(obDots){ Array.prototype.forEach.call(obDots.children, function(d, i){ d.className = i < n - 1 ? "done" : (i === n - 1 ? "on" : ""); }); }
  }
  function obSun(){ return $(".ob-tav", onboarding); }
  function obBoing(){
    var s = obSun(); if(!s){ return; }
    s.classList.remove("boing"); void s.offsetWidth; s.classList.add("boing");
    setTimeout(function(){ s.classList.remove("boing"); }, reduced ? 40 : 600);
  }
  function obRingGo(){ if(!obRing || reduced){ return; } obRing.classList.remove("go"); void obRing.offsetWidth; obRing.classList.add("go"); }
  /* 粒子爆开：从 (x, y) 向四周散 10 颗小点，飞完自删（点泡泡 / 完成时用） */
  function obBurstAt(x, y){
    if(reduced){ return; }
    var colors = ["#FF9A3D", "#FFC46B", "#008AFF", "#FF7BAC"];
    for(var i = 0; i < 10; i++){
      var p = document.createElement("span"); p.className = "ob-particle";
      var ang = (Math.PI * 2 * i) / 10 + Math.random() * .5, dist = 44 + Math.random() * 44;
      p.style.left = x + "px"; p.style.top = y + "px"; p.style.background = colors[i % colors.length];
      document.body.appendChild(p);
      var dx = Math.cos(ang) * dist, dy = Math.sin(ang) * dist - 12;
      var anim = null;
      if(p.animate){
        anim = p.animate([
          { transform:"translate(-50%,-50%) scale(1)", opacity:1 },
          { transform:"translate(calc(-50% + " + dx + "px), calc(-50% + " + dy + "px)) scale(.3)", opacity:0 }
        ], { duration: 620 + Math.random() * 260, easing:"cubic-bezier(.32,.72,.35,1)" });
        anim.onfinish = (function(el){ return function(){ el.remove(); }; })(p);
      }
      setTimeout((function(el){ return function(){ el.remove(); }; })(p), 1100);
    }
  }
  function obBurstOnSun(delay){
    obLater(function(){
      var s = obSun(); if(!s){ return; }
      var r = s.getBoundingClientRect();
      obBurstAt(r.left + r.width / 2, r.top + r.height / 2);
    }, delay);
  }
  function obSay(html){ return '<div class="ob-say pop">' + html + '</div>'; }
  function obScene(html){ obBody.innerHTML = '<div class="ob-scene">' + html + '</div>'; obBody.scrollTop = 0; }

  /* 第 1 幕：先给价值——四条消息自己飞进来，Tomorrow 当场分好：现在给 / 改形态 / 延后 / 不给（与四决定标签同名）。用户只看，不用判断。 */
  var OB_DEMO = [
    { text:"供应商报价到了", color:"#15803d", pile:"now" },
    { text:"明早 9 点的会", color:"#008aff", pile:"later" },
    { text:"订阅到期提醒", color:"#98989f", pile:"drop" },
    { text:"供应商发来三页纸的报价说明", color:"#b45309", pile:"reform" }
  ];
  function obPileHit(key){
    var pile = $('.ob-pile[data-pile="' + key + '"]', obBody);
    if(!pile){ return; }
    pile.classList.remove("hit-now", "hit-later", "hit-drop", "hit-reform"); void pile.offsetWidth;
    pile.classList.add("hit-" + key);
    if(!pile.querySelector(".cnt")){
      var cnt = document.createElement("b"); cnt.className = "cnt"; cnt.textContent = "✓ 1";
      pile.insertBefore(cnt, pile.firstChild);
    }
    obMaybeShowTry();
  }
  /* 演示四堆都分到了才算演示结束：露出试说输入框——用户的话记下来，进主对话时原样带入并接上分流结果 */
  function obMaybeShowTry(){
    if(obStepNow !== 1){ return; }
    var piles = $$(".ob-pile", obBody);
    if(!piles.length){ return; }
    var all = piles.every(function(p){ return !!p.querySelector(".cnt"); });
    if(!all){ return; }
    var t = $("#obTry");
    if(t && t.hidden){ t.hidden = false; }
  }
  function obClassifyTry(text){
    /* 顺序与判断链一致：先看要不要改形态（太长先压成一句话），再看不给、延后，最后默认现在给 */
    if(/总结|概括|一句话|重点|简短|太长/.test(text)){ return "改形态"; }
    if(/订阅|广告|推送|促销|优惠券|营销|到期提醒/.test(text)){ return "不给"; }
    if(/明天|下周|下个月|提醒|日程|会议|开会|截止|预约|行程|交方案|交作业/.test(text)){ return "延后"; }
    return "现在给";
  }
  function obSendTry(){
    var inp = $("#obTryInput"); if(!inp){ return; }
    var text = inp.value.trim(); if(!text){ inp.focus(); return; }
    obTryText = text;
    obTryPile = obClassifyTry(text);
    obBoing();
    var res = $("#obTryResult");
    if(res){
      res.textContent = "✓ 分好了：这句先放「" + obTryPile + "」。开始用之后，它就在对话里，接着聊就行。";
      res.classList.remove("show"); void res.offsetWidth; res.classList.add("show");
    }
  }
  function obFlyCard(d){
    if(obDone || obStepNow !== 1){ return; }
    var demo = $("#obDemo"); if(!demo){ return; }
    var card = document.createElement("div");
    card.className = "ob-fly";
    card.innerHTML = '<span class="dot" style="background:' + d.color + '"></span>' + d.text;
    demo.appendChild(card);
    setAvatarState("thinking");
    var pile = $('.ob-pile[data-pile="' + d.pile + '"]', demo);
    if(!pile || !card.animate){ card.remove(); obPileHit(d.pile); setAvatarState("idle"); return; }
    var pr = pile.getBoundingClientRect(), cr = card.getBoundingClientRect();
    var dx = (pr.left + pr.width / 2) - (cr.left + cr.width / 2);
    var dy = (pr.top - 4) - cr.top;
    var anim = card.animate([
      { opacity:0, transform:"translateX(-50%) translateY(-12px) scale(.9)" },
      { opacity:1, transform:"translateX(-50%) translateY(0) scale(1)", offset:.22 },
      { opacity:1, transform:"translateX(-50%) translateY(0) scale(1)", offset:.52 },
      { opacity:.85, transform:"translateX(calc(-50% + " + dx + "px)) translateY(" + dy + "px) scale(.5)" }
    ], { duration:1180, easing:"cubic-bezier(.32,.72,.35,1)", fill:"forwards" });
    anim.onfinish = function(){ card.remove(); obPileHit(d.pile); obBoing(); setAvatarState("idle"); };
    obLater(function(){ if(card.parentNode){ card.remove(); obPileHit(d.pile); setAvatarState("idle"); } }, 1500);
  }
  function obShowStartCta(){
    if(obDone || obStepNow !== 1 || $("#obGo")){ return; }
    obControls.innerHTML = '<button class="btn btn-primary ob-wide ob-cta" type="button" id="obGo">好，就这么办 →</button>';
    $("#obGo").addEventListener("click", function(){ obClearTimers(); obBoing(); obAskIdentity(); });
  }
  /* 点演示区 = 立刻分完：演示是给人看的，不是让人等的；等不及的人点一下就跳过剩余动画 */
  function obFinishDemoNow(){
    if(obDone || obStepNow !== 1){ return; }
    obClearTimers();
    OB_DEMO.forEach(function(d){ obPileHit(d.pile); });
    setAvatarState("idle");
    obShowStartCta();
  }
  function obStart(){
    obSetStep(1, "先看我干活");
    setAvatarState("idle");
    obScene(
      obSay("嗨，我是 <b>Tomorrow</b>。<span class=\"sub\">你不用守着手机——消息来了，我先替你分好。</span>") +
      '<div class="ob-demo" id="obDemo">' +
        '<div class="ob-piles">' +
          '<div class="ob-pile" data-pile="now">现在给<small>重要、时机对就递给你</small></div>' +
          '<div class="ob-pile" data-pile="reform">改形态<small>太长了，压成一句话</small></div>' +
          '<div class="ob-pile" data-pile="later">延后<small>重要但此刻不合适，攒着' + deferLabel() + '再给</small></div>' +
          '<div class="ob-pile" data-pile="drop">不给<small>此刻不需要的悄悄收好</small></div>' +
        '</div>' +
      '</div>' +
      '<p class="ob-demo-hint">点一下演示，可以直接分完</p>' +
      '<div class="ob-try" id="obTry" hidden>' +
        '<p class="ob-try-lab">刚才那种，你也可以直接说一句试试</p>' +
        '<div class="ob-inputrow"><input id="obTryInput" type="text" autocomplete="off" maxlength="60" placeholder="比如：明天下午提醒我交方案" aria-label="试着说一句"><button class="ob-try-send" type="button" id="obTrySend">试试</button></div>' +
        '<p class="ob-try-result" id="obTryResult" role="status"></p>' +
      '</div>'
    );
    /* 按钮从一开始就在：想走的人不用等演示放完（演示约 5 秒，想看的人自然会看完） */
    obShowStartCta();
    var demoEl = $("#obDemo");
    if(demoEl){ demoEl.addEventListener("click", obFinishDemoNow); }
    var trySend = $("#obTrySend"), tryInput = $("#obTryInput");
    if(trySend){ trySend.addEventListener("click", obSendTry); }
    if(tryInput){ tryInput.addEventListener("keydown", function(e){ if(e.key === "Enter"){ e.preventDefault(); obSendTry(); } }); }
    if(reduced){
      OB_DEMO.forEach(function(d){ obPileHit(d.pile); });
      return;
    }
    OB_DEMO.forEach(function(d, i){ obLater(function(){ obFlyCard(d); }, 550 + i * 1300); });
    obLater(obShowStartCta, 550 + OB_DEMO.length * 1300 + 250);
  }
  /* 第 2 幕（共三步）：认识一下——只收两样：怎么称呼（一个输入，可不填）+ 基础身份（四个点选，点一下即选）。
     不做表单：不选、不填都能直接往下走，太阳球点选时弹一下确认收到；称呼边打边记，右上角「先逛逛」退出也不丢已填的。 */
  var OB_IDENTITIES = [
    { v:"上班族", small:"日程和协作多", fb:"记下了——日程、会议和待回复我先看，急的先递给你。" },
    { v:"创业 / 带团队", small:"事多，消息也杂", fb:"记下了——团队和客户的消息我先盯，杂事攒着一起说。" },
    { v:"自由职业", small:"按项目忙，时间自己定", fb:"记下了——按项目和截止时间分轻重，没事不打扰你。" },
    { v:"学生", small:"课和截止日期多", fb:"记下了——课表和截止日期我先记着，快到了才提醒你。" }
  ];
  function obAskIdentity(){
    obSetStep(2, "认识一下");
    setAvatarState("listening");
    var chips = OB_IDENTITIES.map(function(o){
      return '<button class="ob-idchip' + (obIdentity === o.v ? " on" : "") + '" type="button" data-obid="' + o.v + '" aria-pressed="' + (obIdentity === o.v ? "true" : "false") + '"><b>' + o.v + '</b><small>' + o.small + '</small></button>';
    }).join("");
    obScene(
      obSay("认识一下，<b>我该怎么叫你？</b><span class=\"sub\">再点一下你平时的样子，我分轻重时心里有数。两样都可不填，后来随时能改。</span>") +
      '<div class="ob-who">' +
        '<div class="ob-inputrow"><input id="obNameInput" type="text" autocomplete="off" maxlength="12" placeholder="你的称呼，比如：小赵" aria-label="你的称呼" value="' + obEsc(obName) + '"></div>' +
        '<span class="lab">平时更像哪种？点一下就行</span>' +
        '<div class="ob-idgrid">' + chips + '</div>' +
        '<p class="ob-feedback" id="obIdFeedback" role="status"></p>' +
      '</div>'
    );
    obControls.innerHTML =
      '<button class="btn btn-primary ob-wide ob-cta" type="button" id="obWhoNext">就这样 →</button>' +
      '<button class="ob-textlink" type="button" id="obSkipWho">这步先跳过</button>';
    var nameInput = $("#obNameInput");
    if(nameInput){
      nameInput.addEventListener("input", function(){ obName = nameInput.value.trim(); });
      nameInput.addEventListener("keydown", function(e){ if(e.key === "Enter"){ e.preventDefault(); obBoing(); obAskFocus(); } });
    }
    $$("[data-obid]", obBody).forEach(function(b){
      b.addEventListener("click", function(){
        obIdentity = b.getAttribute("data-obid");
        $$("[data-obid]", obBody).forEach(function(x){
          var on = x === b;
          x.classList.toggle("on", on);
          x.setAttribute("aria-pressed", on ? "true" : "false");
        });
        obBoing();
        /* 选完当场生效感：立刻说清这个身份会怎么改变分轻重，而不是只亮个边框 */
        var fb = $("#obIdFeedback");
        if(fb){
          var picked = null;
          OB_IDENTITIES.forEach(function(o){ if(o.v === obIdentity){ picked = o; } });
          fb.textContent = picked ? picked.fb : "";
          fb.classList.remove("show"); void fb.offsetWidth; fb.classList.add("show");
        }
        if(!reduced){
          var r = b.getBoundingClientRect();
          obBurstAt(r.left + r.width / 2, r.top + 10);
        }
      });
    });
    $("#obWhoNext").addEventListener("click", function(){ obBoing(); obAskFocus(); });
    $("#obSkipWho").addEventListener("click", function(){ obAskFocus(); });
  }
  /* 第 3 幕（共三步）：先盯什么做成漂浮泡泡——八颗一屏放下，可多选，点中发亮带勾，选完当场回执；
     跳过不进空白：给默认组合（工作 + 安排 + 重要的人），之后随时能改。 */
  var OB_ORBS = [
    { v:"工作上的事", cls:"c1", label:"工作上的事", small:"项目 · 截止",
      icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="7.5" width="18" height="12" rx="2.5"/><path d="M9 7.5V6a3 3 0 0 1 6 0v1.5"/><path d="M3 12.5h18"/></svg>' },
    { v:"每天的安排", cls:"c2", label:"每天的安排", small:"别迟到",
      icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="16" rx="2.5"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/></svg>' },
    { v:"重要的人", cls:"c3", label:"重要的人", small:"别漏回",
      icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.6"/><path d="M5 20c1.2-3.4 3.8-5 7-5s5.8 1.6 7 5"/></svg>' },
    { v:"钱和账单", cls:"c4", label:"钱和账单", small:"别逾期",
      icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10.5h18"/><path d="M7 15h4"/></svg>' },
    { v:"健康和作息", cls:"c5", label:"健康和作息", small:"睡眠 · 运动",
      icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20.5S4 15.5 4 9.8A4.6 4.6 0 0 1 12 7a4.6 4.6 0 0 1 8 2.8c0 5.7-8 10.7-8 10.7Z"/></svg>' },
    { v:"学习和成长", cls:"c6", label:"学习和成长", small:"课程 · 截止",
      icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5Z"/><path d="M4 20.5V5.5"/><path d="M20 18H6.5"/></svg>' },
    { v:"家人和生活", cls:"c7", label:"家人和生活", small:"家里消息",
      icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11 12 4l8 7"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/></svg>' },
    { v:"出行和交通", cls:"c8", label:"出行和交通", small:"路况 · 车票",
      icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2 5-5 2 2-5Z"/></svg>' }
  ];
  var OB_DEFAULT_SET = ["工作上的事", "每天的安排", "重要的人"];
  var OB_DEFAULT_FOCUS = OB_DEFAULT_SET.join("、");
  function obUpdateFocusUI(){
    $$("[data-obfocus]", obBody).forEach(function(b){
      var on = obFocusSet.indexOf(b.getAttribute("data-obfocus")) >= 0;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    var fb = $("#obFocusFeedback");
    if(fb){
      if(obFocusSet.length){
        fb.textContent = "已为你调整为「" + obFocusSet.join("、") + "」方向，急的先递给你。";
        fb.classList.add("show");
      } else {
        fb.textContent = "";
        fb.classList.remove("show");
      }
    }
    var next = $("#obFocusNext");
    if(next){ next.textContent = obFocusSet.length ? "就盯这些（" + obFocusSet.length + "）→" : "就盯这些 →"; }
  }
  function obAskFocus(){
    obSetStep(3, "先盯什么");
    setAvatarState("listening");
    var orbs = OB_ORBS.map(function(o){
      return '<button class="ob-orb ' + o.cls + '" type="button" data-obfocus="' + o.v + '" aria-pressed="false"><span class="ck" aria-hidden="true">✓</span>' + o.icon + '<span>' + o.label + '</span><small>' + o.small + '</small></button>';
    }).join("");
    obScene(
      obSay("最后一件——<b>先替你盯哪几头？</b><span class=\"sub\">点几颗泡泡都行，剩下的我慢慢学。不想选就跳过，我先按默认的盯。</span>") +
      '<div class="ob-play">' + orbs + '</div>' +
      '<p class="ob-feedback ob-focus-feedback" id="obFocusFeedback" role="status"></p>'
    );
    obControls.innerHTML =
      '<button class="btn btn-primary ob-wide ob-cta" type="button" id="obFocusNext">就盯这些 →</button>' +
      '<button class="btn btn-ghost ob-wide" type="button" id="obAllFocus">都帮我盯着</button>' +
      '<button class="ob-textlink" type="button" id="obSkipFocus">先跳过，用默认的就行</button>';
    $$("[data-obfocus]", obBody).forEach(function(b){
      b.addEventListener("click", function(){
        var v = b.getAttribute("data-obfocus");
        var i = obFocusSet.indexOf(v);
        if(i >= 0){ obFocusSet.splice(i, 1); } else { obFocusSet.push(v); }
        obBoing();
        if(i < 0 && !reduced){
          var r = b.getBoundingClientRect();
          obBurstAt(r.left + r.width / 2, r.top + 10);
        }
        obUpdateFocusUI();
      });
    });
    obUpdateFocusUI();
    $("#obFocusNext").addEventListener("click", function(){
      if(!obFocusSet.length){
        var fb = $("#obFocusFeedback");
        if(fb){ fb.textContent = "先点一颗泡泡；不想选就点下面跳过，我给你默认的。"; fb.classList.add("show"); }
        return;
      }
      obFocus = obFocusSet.join("、");
      setAvatarState("working");
      obBoing(); obRingGo();
      obFinishStep();
    });
    $("#obAllFocus").addEventListener("click", function(){
      obFocusSet = OB_ORBS.map(function(o){ return o.v; });
      obFocus = "都帮我盯着";
      obUpdateFocusUI();
      setAvatarState("working");
      obBoing(); obRingGo();
      obFinishStep();
    });
    /* 跳过给默认组合：不是空白，明天页照样先按工作 + 安排 + 重要的人排，之后随时能改 */
    $("#obSkipFocus").addEventListener("click", function(){
      obFocusSet = OB_DEFAULT_SET.slice();
      obFocus = OB_DEFAULT_FOCUS;
      obBoing();
      obFinishStep();
    });
  }
  /* 收尾：太阳球庆祝一下，一句话交代结果（带上称呼 / 身份 / 先盯什么里已给的），点「开始使用」进主对话 */
  function obFinishStep(){
    obSetStep(3, "都记下了");
    if(obDots){ Array.prototype.forEach.call(obDots.children, function(d){ d.className = "done"; }); }
    setAvatarState("speaking");
    var line, bits = [];
    if(obName){ line = "<b>" + obEsc(obName) + "</b>，认识你了。"; }
    else if(obFocus){ line = "好，「<b>" + obEsc(obFocus) + "</b>」交给我先盯着。"; }
    else { line = "先陪你逛逛，想到了随时告诉我。"; }
    /* 选完立刻给回执：明确说清刚才的选择改变了什么（明天页的排法），不做装饰性提问 */
    if(obFocus){ bits.push("明天页先按「" + obEsc(obFocus) + "」给你排"); }
    if(obIdentity){ bits.push("按你" + obEsc(obIdentity) + "的日子分轻重"); }
    if(obTryText){ bits.push("刚才试说的那句已分到「" + obEsc(obTryPile) + "」，会带进对话接着聊"); }
    bits.push("急的才找你，不急的攒到早上一起说");
    /* 什么都没给时不假装记下：不显示「都记下了」，就陪着逛逛 */
    var kept = (obName || obIdentity || obFocus) ? '<span class="ob-kept">✦ 都记下了</span>' : "";
    obScene(
      obSay(line + '<span class="sub">' + bits.join("；") + "。</span>") +
      kept
    );
    obControls.innerHTML = '<button class="btn btn-primary ob-wide ob-cta" type="button" id="obEnter">开始使用 →</button>';
    $("#obEnter").addEventListener("click", obComplete);
    obBoing(); obRingGo(); obBurstOnSun(160);
    obLater(function(){ setAvatarState("idle"); }, reduced ? 30 : 750);
  }
  function obComplete(){
    if(obDone){ return; }
    obDone = true;
    obClearTimers();
    /* 三步版收尾：演示场景不搬进对话，只留干净的开场消息作为对话开头；称呼 / 身份已给的直接用，没给的在开场里自然问一句称呼，不追问身份 */
    var chips = $(".chips", chatBody);
    function botMsg(text){
      var wrap = document.createElement("div");
      wrap.className = "msg";
      wrap.innerHTML = '<div class="who"><span class="tav" aria-hidden="true">' + tavInner() + '</span><span class="meta">Tomorrow · 刚刚</span></div><div class="bubble"></div>';
      $(".bubble", wrap).textContent = text;
      wrap._fbTarget = "onboarding";
      chatBody.insertBefore(wrap, chips);
      attachFeedback(wrap, "onboarding");
    }
    function userMsg(text){
      var wrap = document.createElement("div");
      wrap.className = "msg user";
      wrap.innerHTML = '<div class="bubble"></div><span class="meta">你 · 刚刚</span>';
      $(".bubble", wrap).textContent = text;
      chatBody.insertBefore(wrap, chips);
    }
    botMsg("你好" + (obName ? "，" + obName : "") + "，我是 Tomorrow。你不用一直打开我——你不在的时候，我也在替你留意，急的才来找你。");
    if(obTryText){
      /* 第 1 步试说的话原样带进主对话，下一条就接上它的分流结果，不让用户重说一遍 */
      userMsg(obTryText);
      botMsg("接上了——刚才这句我先分到「" + obTryPile + "」，就按这个先办，你接着在下面说就行。" +
        (obFocus ? "先盯的也记下了：「" + obFocus + "」" + (obIdentity ? "，按你" + obIdentity + "的日子分轻重" : "") + "，有动静先放明天页。" : "") +
        (obName ? "" : "对了，我该怎么称呼你？在这儿随口告诉我就行，不说也不耽误用。"));
    } else if(obFocus){
      userMsg("先帮我盯：" + obFocus);
      botMsg("好，先帮你盯「" + obFocus + "」" + (obIdentity ? "，按你" + obIdentity + "的日子分轻重" : "") + "。有动静我先放到明天页，没说的也会留痕，你随时能翻。想试试的话，就在下面直接跟我说一句，或点一个快捷提问。" + (obName ? "" : "对了，我该怎么称呼你？在这儿随口告诉我就行，不说也不耽误用。"));
    } else if(obName || obIdentity){
      botMsg("你的" + (obName && obIdentity ? "称呼和样子" : (obName ? "称呼" : "样子")) + "我都记下了。想让我先盯什么，或者想试试我干活，就在下面直接跟我说一句。");
    } else {
      botMsg("对了，我该怎么称呼你？在这儿随口告诉我就行，不说也没关系，咱们先聊别的也行。");
    }
    onboarding.hidden = true;
    setAvatarState("idle"); setStatus(STATUS_IDLE);
    /* 引导答案落盘：称呼 / 身份 / 先盯什么，给了才写进 S（没给的不覆盖已有资料）；跳过也算完成，不追问 */
    S.onboarded = true;
    if(obName){ S.name = obName; }
    if(obIdentity){ S.identity = obIdentity; }
    if(obFocus){ S.focus = obFocus; }
    save(); renderToday(); renderDims();
    goTab("chat");
    scrollDrawer();
    showToast(obName ? "记下了，" + obName + "——有事直接跟我说" : "都记下了，有事直接跟我说");
  }
  $("#obSkipAll").addEventListener("click", function(){
    /* 在第 3 步整段退出也算跳过这一步：同样给默认组合，不进空白 */
    if(obStepNow === 3 && !obFocus){ obFocusSet = OB_DEFAULT_SET.slice(); obFocus = OB_DEFAULT_FOCUS; }
    obComplete();
  });
  var replayBtn = $("#replayOnboarding");
  if(replayBtn){
    replayBtn.addEventListener("click", function(){
      obDone = false; obFocus = ""; obName = ""; obIdentity = ""; obTryText = ""; obTryPile = ""; obFocusSet = [];
      obClearTimers();
      obBody.innerHTML = ""; obControls.innerHTML = "";
      onboarding.hidden = false;
      setAvatarState("idle");
      obStart();
    });
  }

  /* ---------- 外观设置（聊天主题 / 形象大小 / 模式：点选立即生效，主题色变量全站同步；模式三档——
     跟随系统（默认）/ 浅色 / 深色：跟随系统时实际深浅由设备 prefers-color-scheme 决定、设备一变立刻跟着变；
     选浅色 / 深色即手动锁定、不再跟设备。选择落盘 S.appearanceMode，刷新与重开都记得；首屏由 <head> 的小脚本先定一次防闪） ---------- */
  var rootEl = document.documentElement;
  var THEME_HEX = "#008aff";
  var AP_MODE = (S.appearanceMode === "light" || S.appearanceMode === "dark" || S.appearanceMode === "system") ? S.appearanceMode : "system";
  function persistMode(){ S.appearanceMode = AP_MODE; save(); }
  rootEl.setAttribute("data-avsize", "medium");
  var mqDark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function hxRgb(h){ h = h.replace("#", ""); return [parseInt(h.slice(0,2),16), parseInt(h.slice(2,4),16), parseInt(h.slice(4,6),16)]; }
  function mixHex(a, b, t){
    var A = hxRgb(a), B = hxRgb(b), out = "#";
    for(var i = 0; i < 3; i++){ var v = Math.round(A[i] + (B[i] - A[i]) * t); out += ("0" + v.toString(16)).slice(-2); }
    return out;
  }
  function applyTheme(hex){
    THEME_HEX = hex;
    var dark = rootEl.getAttribute("data-effective") === "dark";
    var weak = dark ? mixHex(hex, "#1C1C1E", .7) : mixHex(hex, "#FFFFFF", .88);
    var ink = dark ? mixHex(hex, "#FFFFFF", .38) : mixHex(hex, "#000000", .3);
    var st = rootEl.style;
    st.setProperty("--color-brand", hex);
    st.setProperty("--color-brand-hover", mixHex(hex, "#000000", .1));
    st.setProperty("--color-brand-active", mixHex(hex, "#000000", .2));
    st.setProperty("--color-brand-ink", ink);
    st.setProperty("--color-brand-weak", weak);
    st.setProperty("--color-give-brief", hex);
    st.setProperty("--color-give-brief-weak", weak);
  }
  function applyMode(){
    var eff = AP_MODE === "system" ? ((mqDark && mqDark.matches) ? "dark" : "light") : AP_MODE;
    rootEl.setAttribute("data-effective", eff);
    var meta = document.querySelector("meta[name='color-scheme']");
    if(meta){ meta.setAttribute("content", eff); }
    var tmeta = document.querySelector("meta[name='theme-color']");
    if(tmeta){ tmeta.setAttribute("content", eff === "dark" ? "#000000" : "#f5f5f7"); }
    $$(".mode-row").forEach(function(r){ r.classList.toggle("on", r.getAttribute("data-mode") === AP_MODE); });
    var tt = $("#themeToggle");
    if(tt){ tt.setAttribute("aria-label", AP_MODE === "system"
      ? ("正在跟随系统 · 当前" + (eff === "dark" ? "深色" : "浅色") + "，点一下手动切到" + (eff === "dark" ? "浅色" : "深色"))
      : (eff === "dark" ? "切换到浅色模式" : "切换到深色模式")); }
    /* 语音三档高亮的是「所选模式」而不是实际深浅：跟随系统时高亮系统档，场景本身的深浅另由 data-effective 呈现 */
    var vml = $("#vsModeLight"), vms = $("#vsModeSystem"), vmd = $("#vsModeDark");
    if(vml){ var lon = AP_MODE === "light"; vml.classList.toggle("on", lon); vml.setAttribute("aria-pressed", lon ? "true" : "false"); }
    if(vms){ var son = AP_MODE === "system"; vms.classList.toggle("on", son); vms.setAttribute("aria-pressed", son ? "true" : "false"); }
    if(vmd){ var don = AP_MODE === "dark"; vmd.classList.toggle("on", don); vmd.setAttribute("aria-pressed", don ? "true" : "false"); }
    var ms = $("#modeStatus");
    if(ms){
      ms.textContent = AP_MODE === "system"
        ? ("正在跟随系统：设备现在是" + (eff === "dark" ? "深色" : "浅色") + "，这里显示" + (eff === "dark" ? "月亮" : "太阳") + "；设备一切换，这里立刻跟着变，不用你管。")
        : ("现在是手动" + (eff === "dark" ? "深色（月亮）" : "浅色（太阳）") + "，不会跟设备变；想自动跟随，选上面的「跟随系统」。");
    }
    applyTheme(THEME_HEX);
  }
  if(mqDark){
    if(mqDark.addEventListener){ mqDark.addEventListener("change", function(){ if(AP_MODE === "system"){ applyMode(); } }); }
    else if(mqDark.addListener){ mqDark.addListener(function(){ if(AP_MODE === "system"){ applyMode(); } }); }
  }
  $$(".swatch").forEach(function(sw){
    sw.addEventListener("click", function(){
      $$(".swatch").forEach(function(x){ x.classList.remove("on"); x.setAttribute("aria-checked", "false"); });
      sw.classList.add("on"); sw.setAttribute("aria-checked", "true");
      applyTheme(sw.getAttribute("data-theme"));
      showToast("聊天主题已换成「" + sw.getAttribute("data-name") + "」，全站一起变");
    });
  });
  $$(".av-chip[data-avsize]").forEach(function(chip){
    chip.addEventListener("click", function(){
      $$(".av-chip[data-avsize]").forEach(function(x){ x.classList.remove("on"); });
      chip.classList.add("on");
      rootEl.setAttribute("data-avsize", chip.getAttribute("data-avsize"));
      rootEl.style.removeProperty("--hero-av");
      var pxMap = { small:60, medium:80, large:100 };
      var px = pxMap[chip.getAttribute("data-avsize")] || 80;
      var rg0 = $("#avSizeRange"); if(rg0){ rg0.value = px; }
      var vl0 = $("#avSizeVal"); if(vl0){ vl0.textContent = px; }
      showToast("虚拟形象大小已设为「" + chip.textContent.trim() + "」");
    });
  });
  /* 形象大小滑杆：拖动连续调节居中形象（--hero-av），三档片跟着就近归档，其他形象按档一起变 */
  var avRange = $("#avSizeRange"), avVal = $("#avSizeVal");
  if(avRange){
    avRange.addEventListener("input", function(){
      var px = parseInt(avRange.value, 10);
      rootEl.style.setProperty("--hero-av", px + "px");
      if(avVal){ avVal.textContent = px; }
      var mode = px < 70 ? "small" : (px > 92 ? "large" : "medium");
      rootEl.setAttribute("data-avsize", mode);
      $$(".av-chip[data-avsize]").forEach(function(x){ x.classList.toggle("on", x.getAttribute("data-avsize") === mode); });
    });
  }
  $$(".mode-row").forEach(function(row){
    row.addEventListener("click", function(){
      AP_MODE = row.getAttribute("data-mode");
      persistMode();
      applyMode();
      if(AP_MODE === "system"){
        var effNow = rootEl.getAttribute("data-effective");
        showToast("已设为跟随系统 · 现在跟设备显示" + (effNow === "dark" ? "深色（月亮）" : "浅色（太阳）"));
      } else {
        showToast("模式已设为「" + row.getAttribute("data-modelabel") + "」");
      }
    });
  });
  var themeToggle = $("#themeToggle");
  if(themeToggle){
    themeToggle.addEventListener("click", function(){
      var isDark = rootEl.getAttribute("data-effective") === "dark";
      var wasSystem = AP_MODE === "system";
      AP_MODE = isDark ? "light" : "dark";
      persistMode();
      rootEl.classList.add("theming");
      applyMode();
      setTimeout(function(){ rootEl.classList.remove("theming"); }, 480);
      showToast((isDark ? "已切到浅色模式" : "已切到深色模式") + (wasSystem ? " · 手动，不再跟随系统" : ""));
    });
  }
  /* 语音内深浅切换：三档——太阳 = 浅色 / 系统 = 跟随系统 / 月亮 = 深色，与我的页开关、外观页模式行共用 AP_MODE + applyMode + persistMode，点一下语音场景与全站一起变、选择落盘 */
  function vsSetMode(mode){
    if(AP_MODE === mode){ return; }
    AP_MODE = mode;
    persistMode();
    rootEl.classList.add("theming");
    applyMode();
    setTimeout(function(){ rootEl.classList.remove("theming"); }, 480);
    if(mode === "system"){
      var effVs = rootEl.getAttribute("data-effective");
      showToast("已设为跟随系统 · 现在显示" + (effVs === "dark" ? "深色 · 月亮" : "浅色 · 太阳"));
    } else {
      showToast(mode === "light" ? "已切到浅色模式 · 太阳" : "已切到深色模式 · 月亮");
    }
  }
  var vsModeLight = $("#vsModeLight"), vsModeSystem = $("#vsModeSystem"), vsModeDark = $("#vsModeDark");
  if(vsModeLight){ vsModeLight.addEventListener("click", function(){ vsSetMode("light"); }); }
  if(vsModeSystem){ vsModeSystem.addEventListener("click", function(){ vsSetMode("system"); }); }
  if(vsModeDark){ vsModeDark.addEventListener("click", function(){ vsSetMode("dark"); }); }
  var apPage = $("#appearancePage");
  function openAppearance(){ apPage.hidden = false; window.scrollTo(0,0); }
  $("#appearanceOpen").addEventListener("click", openAppearance);
  /* 点居中形象进形象页：对话顶栏 / 明天页问候 / 我的资料头 / 桌面边栏四处一致（照 Jenna 式：头像即入口） */
  $$(".tav-open-ap").forEach(function(el){ el.addEventListener("click", openAppearance); });

  /* ---------- 左侧抽屉（对话页左上角菜单键打开，照 Muse 抽屉：搜索 / 对话组 / 发现 / 事务 / 我的 / 最近消息 / 底部齿轮+搜索+新旁聊；分组与桌面边栏一致） ---------- */
  var drawerWrap = $("#drawerWrap"), drawerEl = $("#drawer"), drawerOpen = false;
  function syncDrawerActive(){
    if(!drawerEl){ return; }
    var cur = document.documentElement.getAttribute("data-tab") || "chat";
    $$("[data-dnav]", drawerEl).forEach(function(b){ b.classList.toggle("on", b.getAttribute("data-dnav") === cur); });
  }
  function renderDrawerRecent(){
    var box = $("#drawerRecent"), wrap = $("#drawerRecentWrap");
    if(!box || !wrap){ return; }
    box.innerHTML = "";
    var seen = {}, items = [];
    if(chatBody){
      $$(".msg.user .bubble", chatBody).forEach(function(b){
        var t = (b.textContent || "").trim();
        if(t && !seen[t]){ seen[t] = 1; items.push(t); }
      });
    }
    items = items.slice(-3).reverse();
    if(!items.length){ wrap.hidden = true; return; }
    wrap.hidden = false;
    items.forEach(function(t){
      var btn = document.createElement("button");
      btn.type = "button"; btn.className = "drawer-recent";
      var sp = document.createElement("span"); sp.textContent = t; btn.appendChild(sp);
      btn.addEventListener("click", function(){
        closeDrawer(); goTab("chat");
        if(!chatBody){ return; }
        var target = null;
        $$(".msg.user", chatBody).forEach(function(m){ var bb = $(".bubble", m); if(bb && bb.textContent.trim() === t){ target = m; } });
        if(target){ setTimeout(function(){ target.scrollIntoView({ block:"center", behavior: reduced ? "auto" : "smooth" }); }, 80); }
      });
      box.appendChild(btn);
    });
  }
  function filterDrawer(q){
    if(!drawerEl){ return; }
    q = (q || "").trim().toLowerCase();
    $$(".drawer-item,.drawer-recent,.conv-item", drawerEl).forEach(function(it){
      it.style.display = (!q || it.textContent.toLowerCase().indexOf(q) >= 0) ? "" : "none";
    });
    $$(".drawer-group", drawerEl).forEach(function(g){
      if(g.id === "drawerRecentWrap" && g.hidden){ return; }
      var any = $$(".drawer-item,.drawer-recent,.conv-item", g).some(function(it){ return it.style.display !== "none"; });
      g.style.display = any ? "" : "none";
    });
  }
  function openDrawer(){
    if(!drawerWrap){ return; }
    renderDrawerRecent(); syncDrawerActive(); renderConvLists();
    var si = $("#drawerSearch"); if(si){ si.value = ""; }
    filterDrawer("");
    drawerWrap.hidden = false; drawerOpen = true;
    document.documentElement.classList.add("drawer-open");
    requestAnimationFrame(function(){ requestAnimationFrame(function(){ drawerWrap.classList.add("open"); }); });
    $$(".chat-menu-btn,.page-menu-btn").forEach(function(b){ b.setAttribute("aria-expanded", "true"); });
  }
  function closeDrawer(){
    if(!drawerWrap || !drawerOpen){ return; }
    drawerOpen = false;
    drawerWrap.classList.remove("open");
    document.documentElement.classList.remove("drawer-open");
    $$(".chat-menu-btn,.page-menu-btn").forEach(function(b){ b.setAttribute("aria-expanded", "false"); });
    setTimeout(function(){ if(!drawerOpen){ drawerWrap.hidden = true; } }, reduced ? 10 : 340);
  }
  /* 菜单键五处共用一个抽屉：对话页 .chat-menu-btn + 明天 / 任务 / 记忆 / 我的四页 .page-menu-btn */
  $$(".chat-menu-btn,.page-menu-btn").forEach(function(b){ b.addEventListener("click", openDrawer); });
  var drawerScrim = $("#drawerScrim");
  if(drawerScrim){ drawerScrim.addEventListener("click", closeDrawer); }
  var drawerCloseBtn = $("#drawerClose");
  if(drawerCloseBtn){ drawerCloseBtn.addEventListener("click", closeDrawer); }
  document.addEventListener("keydown", function(e){ if(e.key === "Escape" && drawerOpen){ closeDrawer(); } });
  $$("[data-dnav]").forEach(function(b){ b.addEventListener("click", function(){ closeDrawer(); goTab(b.getAttribute("data-dnav")); }); });
  $$("[data-dsub]").forEach(function(b){ b.addEventListener("click", function(){ closeDrawer(); openSub(b.getAttribute("data-dsub")); }); });
  function drawerToAppearance(){ closeDrawer(); var b = $("#appearanceOpen"); if(b){ b.click(); } }
  var dAp = $("#drawerAppearance"); if(dAp){ dAp.addEventListener("click", drawerToAppearance); }
  var dSet = $("#drawerSettings"); if(dSet){ dSet.addEventListener("click", drawerToAppearance); }
  var dNew = $("#drawerNew");
  if(dNew){ dNew.addEventListener("click", function(){ newSideConv(); }); }
  var dSearch = $("#drawerSearch");
  if(dSearch){ dSearch.addEventListener("input", function(){ filterDrawer(dSearch.value); }); }
  /* 形象页里的「判断的条件」入口：一个去改称呼/身份/先盯什么，一个去记忆页定打断条件 */
  var apProfileBtn = $("#apProfileBtn");
  if(apProfileBtn){
    apProfileBtn.addEventListener("click", function(){
      apPage.hidden = true; goTab("mine");
      var pp = $("#profilePanel");
      if(pp && pp.hidden){ var po = $("#profileOpen"); if(po){ po.click(); } }
    });
  }
  var apMemoryBtn = $("#apMemoryBtn");
  if(apMemoryBtn){
    apMemoryBtn.addEventListener("click", function(){ apPage.hidden = true; goTab("memory"); });
  }
  $("#apBack").addEventListener("click", function(){ apPage.hidden = true; });
  applyMode();

  /* ---------- M5 对话细节：回到底部浮钮（滚离底部 >140px 才出现） ---------- */
  var scrollBottomBtn = $("#scrollBottomBtn");
  function syncScrollBottom(){
    if(!scrollBottomBtn || !chatBody){ return; }
    var dist = chatBody.scrollHeight - chatBody.scrollTop - chatBody.clientHeight;
    scrollBottomBtn.hidden = dist <= 140;
  }
  if(chatBody){
    chatBody.addEventListener("scroll", syncScrollBottom, { passive:true });
    new MutationObserver(function(){ syncScrollBottom(); }).observe(chatBody, { childList:true });
  }
  if(scrollBottomBtn){
    scrollBottomBtn.addEventListener("click", function(){
      chatBody.scrollTo({ top: chatBody.scrollHeight, behavior: reduced ? "auto" : "smooth" });
      scrollBottomBtn.hidden = true;
    });
  }

  /* ---------- M7 滑动手势（左右滑切页 / 右滑返回 / 语音层下滑关闭） ----------
     只认快而平的横滑：|dx|≥72、|dy|≤44、时长≤600ms；输入框、开关、菜单、语音按钮上不触发，
     纵向滚动完全不受影响。桌面（≥1024 有边栏）不启用切页手势，只保留浮层返回。 */
  var TAB_ORDER = ["chat","today","tasks","memory","mine"];
  var gStart = null;
  function gestureBlocked(t){
    if(!t || !t.closest){ return true; }
    if(t.closest("input,textarea,select,.switch,.composer-pill,.plus-menu,.wave,.vs-dock,.av-chips,.mode-seg,.scopes,.drawer-wrap")){ return true; }
    return false;
  }
  document.addEventListener("touchstart", function(e){
    if(e.touches.length !== 1){ gStart = null; return; }
    var t = e.touches[0];
    gStart = { x:t.clientX, y:t.clientY, at:Date.now(), blocked:gestureBlocked(e.target) };
  }, { passive:true });
  document.addEventListener("touchend", function(e){
    if(!gStart || gStart.blocked){ gStart = null; return; }
    var t = e.changedTouches && e.changedTouches[0];
    if(!t){ gStart = null; return; }
    var dx = t.clientX - gStart.x, dy = t.clientY - gStart.y, dt = Date.now() - gStart.at;
    gStart = null;
    if(dt > 600){ return; }
    /* 语音层：下滑关闭（回到对话） */
    if(vsOpen && dy > 84 && Math.abs(dx) < 48){ closeVoice(false); return; }
    if(Math.abs(dx) < 72 || Math.abs(dy) > 44){ return; }
    /* 右滑返回：优先关浮层，其次关任务详情 */
    if(dx > 0){
      var anySub = ["page-insight","page-relations","page-system","page-rel-detail","page-search","page-activity","page-ideas","page-library","page-viz","page-guardian"].some(function(id){ var el = document.getElementById(id); return el && !el.hidden; });
      if(anySub){ closeSubs(); return; }
      if(apPage && !apPage.hidden){ apPage.hidden = true; return; }
      var dv = $("#taskDetailView");
      if(dv && !dv.hidden){ closeDetail(); return; }
    }
    if(window.innerWidth >= 1024){ return; }
    if(vsOpen){ return; }
    if(onboarding && !onboarding.hidden && !obDone){ return; }
    if(apPage && !apPage.hidden){ return; }
    /* 左右滑切页：按 Tab 顺序前后走，到头停住不绕圈 */
    var cur = TAB_ORDER.filter(function(k){ return pages[k] && pages[k].classList.contains("active"); })[0];
    if(!cur){ return; }
    var idx = TAB_ORDER.indexOf(cur);
    var next = dx < 0 ? TAB_ORDER[idx + 1] : TAB_ORDER[idx - 1];
    if(next){ goTab(next); }
  }, { passive:true });

