/* ============================================================================
   Tomorrow H5 · tomorrow-chat —— 对话主链：能力入口、对话框与流式、结构化渲染、Tomorrow 脑、RealBrain、Model Adapter、键盘、形象实时态、语音、引导、外观、抽屉、手势、多对话、搜索/动态/点子/资源库、情境可视化、C1 接线、计划 SSE、写路径、ASR/TTS、页面启动序列，末尾附 N6 画像页 IIFE
   由 public/tomorrow.html 的原内联主脚本按顶层语句边界切出（源行 5486-10681，行序与词法保持原样）。
   最后加载；含页面启动序列，必须等前面全部定义就绪。
   ============================================================================ */
"use strict";
  /* ---------- 能力入口（原版 O1 Capabilities 语义：能力清单 + 点击直达；未接的如实标注）---------- */
  var CAPABILITIES = [
    { icon:"💬", name:"对话", desc:"问题和想法从这里进", act:function(){ closeSubs(); goTab("chat"); } },
    { icon:"📋", name:"今日", desc:"今天的安排、日历和复盘", act:function(){ closeSubs(); goTab("today"); } },
    { icon:"✅", name:"任务", desc:"建成的任务与执行痕迹", act:function(){ closeSubs(); goTab("tasks"); } },
    { icon:"🧠", name:"记忆", desc:"事实、禁忌、画像", act:function(){ closeSubs(); goTab("memory"); } },
    { icon:"👁", name:"日常发现", desc:"从日常里看见的发现", act:function(){ closeSubs(); openSub("insight"); } },
    { icon:"👥", name:"关系", desc:"人分了远近三层", act:function(){ closeSubs(); openSub("relations"); } },
    { icon:"📰", name:"动态", desc:"AI 资讯 · 可在版块说明里改主题", act:function(){ closeSubs(); openSub("activity"); } },
    { icon:"💡", name:"点子库", desc:"我能为你做的事", act:function(){ closeSubs(); openSub("ideas"); } },
    { icon:"📚", name:"资源库", desc:"收藏下来的东西", act:function(){ closeSubs(); openSub("library"); } },
    { icon:"🔍", name:"全局搜索", desc:"查找对话、任务和记忆", act:function(){ closeSubs(); openSub("search"); } },
    { icon:"⚙️", name:"我的", desc:"称呼、偏好、语音开关", act:function(){ closeSubs(); goTab("mine"); } },
    { icon:"☁️", name:"云端电脑", desc:"云端替你盯着，还在路上", note:"在路上", act:function(){ closeSubs(); openSub("guardian"); } }
  ];
  function renderCapabilities(){
    var box = $("#capabilityList"); if(!box){ return; }
    box.innerHTML = "";
    CAPABILITIES.forEach(function(c){
      var row = document.createElement("button");
      row.type = "button";
      row.style.cssText = "display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:10px 4px;background:none;border:none;border-bottom:1px solid var(--color-line,#eee);cursor:pointer";
      var ic = document.createElement("span");
      ic.textContent = c.icon; ic.style.cssText = "font-size:20px;width:28px;text-align:center";
      var mid = document.createElement("span");
      mid.style.cssText = "flex:1;min-width:0";
      var nm = document.createElement("span");
      nm.textContent = c.name; nm.style.cssText = "display:block;font-size:14px;font-weight:600";
      var ds = document.createElement("span");
      ds.textContent = c.desc; ds.style.cssText = "display:block;font-size:12px;color:var(--color-ink-3);margin-top:1px";
      mid.appendChild(nm); mid.appendChild(ds);
      var right = document.createElement("span");
      right.textContent = c.note || "›"; right.style.cssText = "font-size:12px;color:" + (c.note ? "#b07b00" : "var(--color-ink-3)");
      row.appendChild(ic); row.appendChild(mid); row.appendChild(right);
      row.addEventListener("click", c.act);
      box.appendChild(row);
    });
  }
  var abf = $("#apiBaseForm");
  if(abf){
    abf.addEventListener("submit", function(e){
      e.preventDefault();
      S.apiBase = $("#apiBaseInput").value.trim();
      SYS_REMOTE = {};
      SYS_FALLBACK = false; if(typeof renderFallbackPills === "function"){ renderFallbackPills(); } /* 地址刚变：旧回落状态作废，等这一轮读取结果再定 */
      save(); if(typeof renderSystem === "function"){ renderSystem(); }
      flushFeedback(); /* 地址刚保存：把队列里积压的反馈补发一次 */
      fetchCalendar(); checkPushChannel(); /* N5：地址变了，日历与推送通道状态跟着重查 */
      showToast(S.apiBase ? "接口地址已保存" : "已清空接口地址，用本地数据");
    });
  }
  var sgm = $("#sysGotoMemory");
  if(sgm){ sgm.addEventListener("click", function(){ closeSubs(); goTab("memory"); }); }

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
            /* 本机任务没有完成回执：超时只能标待核对，不能假装处理完。 */
            t.exec = {cls:"tag-fail", label:"结果待核对", key:"failed"};
            t.steps.forEach(function(st){ if(st.s === "wait"){ st.s = "fail"; st.d = "还没拿到完成确认"; } });
            t.conclusion = "还没拿到完成确认，结果待你核对。";
            t.uncertain = "没有收到完成回执，不能确认已经处理完。";
            changed = true;
          }
        });
        if(changed){ save(); renderTasks(); showToast("手头的事还没拿到完成确认，已标成待核对"); }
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
      }).join("") + '<p class="small" style="margin-top:4px">拿到完成确认后，这里和任务页会一起更新；没确认不会报完成。</p>';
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
    renderSuppression();
    renderNotify(); checkPushChannel(); fetchCalendar();
    /* N3：启动即拉一次主链远程数据（有接口地址才发请求） */
    if(typeof mainChainOnOpen === "function"){ mainChainOnOpen("page-today", "page-today"); }
    if(typeof renderInsights === "function"){ renderInsights(); }
    if(typeof renderRelations === "function"){ renderRelations(); }
    if(typeof renderSystem === "function"){ renderSystem(); }
    fetchPersona();
  }
  /* misc 是 lazy 的：首屏 renderAll 时函数还不存在，深链 / 初始 tab（openReturnTab）会漏掉
     主链拉取与隐藏页渲染。lazy 到位后按当前页面补一次；普通 chat 首屏只补原本 boot 就有的
     page-today 预取。不要在这里调用 today-schedule 的 refresh：它有自己的挂载时机。 */
  document.addEventListener("tm:lazy-loaded", function(e){
    if(!e || !e.detail || e.detail.id !== "defer-lazy"){ return; }
    if(typeof mainChainOnOpen === "function"){
      var tab = document.documentElement.getAttribute("data-tab") || "chat";
      if(tab === "today"){ mainChainOnOpen("page-today", "page-today"); }
      else if(tab === "tasks"){ mainChainOnOpen("page-tasks", "page-tasks"); }
      else if(tab === "memory"){ mainChainOnOpen("page-memory", "page-memory"); }
      ["insight", "relations", "system"].forEach(function(name){
        var el = document.getElementById("page-" + name);
        if(el && !el.hidden){ mainChainOnOpen("page-" + name, "page-" + name); }
      });
    }
    if(typeof renderFallbackPills === "function"){ renderFallbackPills(); }
    if(typeof renderInsights === "function"){ renderInsights(); }
    if(typeof renderRelations === "function"){ renderRelations(); }
    if(typeof renderSystem === "function"){ renderSystem(); }
  });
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
  function addUserMsg(text, quote, messageId){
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
    if(messageId){ wrap.setAttribute("data-mid", messageId); } else { ensureMsgId(wrap); }
    lastUserWrap = wrap;
    chatBody.appendChild(wrap); scrollDrawer();
    return wrap;
  }
  /* 顶部状态即形象状态：先应答 ≠ 已完成（对话语法） */
  var chatStatus = $("#chatStatus");
  var STATUS_IDLE = "在场 · 你说话我都在";
  function setStatus(t){ if(chatStatus){ chatStatus.textContent = t; if(chatStatus.parentNode && chatStatus.parentNode.classList){ chatStatus.parentNode.classList.toggle("is-idle", t === STATUS_IDLE); } } } /* 傻瓜版：闲着时不显示「在场 · …」，在想/在说时才出现 */
  /* 发送键：空时弱化；流式时变停止键 */
  var sendBtn = $("#sendBtn"), composerInput = $("#composerInput");
  sendBtn.addEventListener("click", ensureAudioUnlocked); /* iOS：点发送的手势栈内解锁音频（"打字也朗读"用） */
  var ICON_SEND = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
  var ICON_STOP = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
  var streaming = false, streamTimer = null, streamWrap = null, streamDoneCb = null;
  function refreshSend(){
    if(streaming){
      sendBtn.classList.remove("idle"); sendBtn.classList.add("stop");
      sendBtn.innerHTML = ICON_STOP; sendBtn.setAttribute("aria-label","停止生成");
    } else {
      sendBtn.classList.remove("stop");
      sendBtn.classList.toggle("idle", !composerInput.value.trim() && !(window.__v4AttachReady && window.__v4AttachReady())); /* 只带附件不打字也能发 */
      sendBtn.innerHTML = ICON_SEND; sendBtn.setAttribute("aria-label","发送");
    }
  }
  /* ===== 结构化呈现（2026-12-03 内测）：流式结束后把纯文本里的结构识别出来渲染成组件
     ——数字成 KPI 卡、列表成清单、| 表格 | 成表、小节成标题。
     流式过程中仍用纯文本（性能），完成时一次结构化；失败/极短文本不处理。 */
  function escHtml(s){ return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
  function renderStructured(el, text){
    if(!el || !text || text.length < 24){ return false; }
    var lines = String(text).replace(/\r/g, "").split("\n");
    // 识别结构：KPI 行 / 列表行 / 表格行 / 小节标题
    var kpis = [], blocks = [], buf = [], table = null;
    var flushBuf = function(){
      var t = buf.join("\n").trim(); buf = [];
      if(t){ blocks.push({type:"p", text:t}); }
    };
    var flushTable = function(){
      if(table && table.rows.length){ blocks.push(table); }
      table = null;
    };
    for(var i = 0; i < lines.length; i++){
      var raw = lines[i], s = raw.trim();
      if(/^\|.*\|$/.test(s)){                     // 表格行
        flushBuf();
        if(!table){ table = {type:"table", rows:[]}; }
        if(!/^\|[\s:|-]+\|$/.test(s)){ table.rows.push(s.slice(1,-1).split("|").map(function(c){ return c.trim(); })); }
        continue;
      }
      flushTable();
      var k = s.match(/^(?:[-*]\s*)?([\d.,]+\s*[%％]?|[\d.,]+\s*[^\s\d|]{1,3})\s*[|｜:：]\s*(.{2,40})$/);
      if(k && /^\d/.test(k[1])){ kpis.push({n:k[1].trim(), l:k[2].trim()}); continue; }   // KPI 行
      var m = s.match(/^(?:#{1,4})\s+(.{2,60})$/);   // 小节标题
      if(m){ flushBuf(); blocks.push({type:"h", text:m[1]}); continue; }
      /* 中文枚举：一是…/二是…/①②③/（1）——模型常用这种（实测它爱写"一是…二是…"） */
      var cn = s.match(/^(?:[-*+]\s*)?(?:([一二三四五六七八九十])是|([①②③④⑤⑥⑦⑧]))[\s、:：]*(.{2,80})$/);
      if(cn){
        flushBuf();
        var lastCn = blocks[blocks.length-1];
        var label = cn[1] ? (cn[1] + '是') : cn[2];
        var body = cn[3].trim();
        if(lastCn && lastCn.type === "ul"){ lastCn.items.push((cn[1] ? label + ' ' : '') + body); }
        else { blocks.push({type:"ul", items:[(cn[1] ? label + ' ' : '') + body]}); }
        continue;
      }
      if(/^(?:[-*+]|\d+[.)])\s+/.test(s)){          // 列表项
        flushBuf();
        var last = blocks[blocks.length-1];
        if(last && last.type === "ul"){ last.items.push(s.replace(/^(?:[-*+]|\d+[.)])\s+/,"")); }
        else { blocks.push({type:"ul", items:[s.replace(/^(?:[-*+]|\d+[.)])\s+/,"")]}); }
        continue;
      }
      if(!s){ flushBuf(); continue; }
      buf.push(raw);
    }
    flushBuf(); flushTable();
    // 结构太少就不动（避免破坏正常短回复）
    var structCount = kpis.length + blocks.filter(function(b){ return b.type !== "p"; }).length;
    /* 门槛：有 2 个 KPI，或至少 1 个结构化块且正文不太短（否则不动，避免破坏普通回复） */
    if(!(kpis.length >= 2 || (structCount >= 1 && text.length >= 60))){ return false; }
    var html = "";
    if(kpis.length){
      html += '<div class="msg-kpis">' + kpis.slice(0, 6).map(function(k){
        return '<div class="msg-kpi"><b>' + escHtml(k.n) + '</b><span>' + escHtml(k.l) + '</span></div>';
      }).join("") + '</div>';
    }
    blocks.forEach(function(b){
      if(b.type === "h"){ html += '<div class="msg-sec">' + escHtml(b.text) + '</div>'; }
      else if(b.type === "ul"){ html += '<ul class="msg-list">' + b.items.map(function(it){ return '<li>' + escHtml(it) + '</li>'; }).join("") + '</ul>'; }
      else if(b.type === "table"){
        var rows = b.rows;
        html += '<div class="msg-tblwrap"><table class="msg-tbl"><thead><tr>' + rows[0].map(function(c){ return '<th>' + escHtml(c) + '</th>'; }).join("") + '</tr></thead><tbody>' +
          rows.slice(1).map(function(r){ return '<tr>' + r.map(function(c){ return '<td>' + escHtml(c) + '</td>'; }).join("") + '</tr>'; }).join("") + '</tbody></table></div>';
      }
      else { html += '<p class="msg-p">' + escHtml(b.text).replace(/\n/g, "<br>") + '</p>'; }
    });
    el.innerHTML = html;
    return true;
  }
  /* 代码块处理（观感修复 2026-12-03）：回复里出现 ```html/```js 等大段源码——
     不能把源码直接糊在气泡里（实测用户截图：整个 HTML 文档贴脸）。
     渲染成默认收起的「代码」卡：显示语言+行数，点开看全文，再点收起。 */
  /* 简版正文（GPT 任务A 收口：recipeForm='one' 只显示一句概述，展开看全文） */
  function firstSentence(s){
    var t = String(s || "");
    var m = t.match(/^[^。.!?\n]{4,60}[。.!?]?/);
    if(!m){ return t.slice(0, 60); }
    return m[0].length >= t.length ? t : m[0] + (t.length > m[0].length ? "" : "");
  }
  /* 内部 debug 开关：?debug=1 显示判断依据（对外默认黑盒，同 today） */
  /* 展开全文（简版卡片正文） */
  document.addEventListener('click', function(ev){
    var btn = ev.target.closest && ev.target.closest('.txt-more[data-more]');
    if(!btn){ return; }
    var p = btn.closest('.conclusion');
    if(!p){ return; }
    p.classList.remove('brief');
    /* 全文只按纯文本展开：属性解码后的原文绝不能再进 innerHTML。 */
    p.textContent = p.getAttribute('data-full') || '';
    p.removeAttribute('data-full');
    ev.preventDefault();
  });
  if(/[?&]debug=1/.test(location.search)){ document.body.classList.add('debug'); }
  function renderCodeBlocks(el, text){
    var src = String(text || '');
    var re = /```(\w*)\n?([\s\S]*?)```/g;
    var m, out = '', last = 0, count = 0;
    while((m = re.exec(src))){
      out += escHtml(src.slice(last, m.index));
      var lang = (m[1] || '代码').slice(0, 12);
      var code = m[2] || '';
      var lines = code.split('\n').length;
      count++;
      out += '<details class="code-fold"><summary><span class="code-lang">' + escHtml(lang) +
        '</span><span class="code-meta">' + lines + ' 行 · 点开看</span>' +
        '<svg class="code-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg></summary>' +
        '<pre class="code-pre"><code>' + escHtml(code) + '</code></pre></details>';
      last = m.index + m[0].length;
    }
    if(!count){ return false; }
    out += escHtml(src.slice(last));
    el.innerHTML = out;
    return true;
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
    /* E1：断线不再等于停止——服务端开了续传时显式取消这一轮 */
    var live = window.__runLive; if(live && live.resume && !live.terminal){ live.stopped = true; apiStream("POST", live.resume + "/cancel").catch(function(){}); }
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
      exec: mode === "now" ? {cls:"tag-run", label:"执行中", key:"running"} : {cls:"tag-mute", label:"排队中", key:"queued"},
      disp: mode === "now" ? {cls:"tag-now", label:"待处置", key:"pending"} : {cls:"tag-later", label:"晚点再说 · " + whenLabel, key:"deferred"},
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
        else { dtext = "您好，您说的这件事我收到了，我确认一下，稍后给您明确答复。"; dunc = "具体要求你还没给，草案先留了个稳妥说法，改好再发。"; }
        return out("好，我先拟一版——草案在下面这张确认卡里，带版本号；你补好时间和说明、选好范围，点了发送我才发，绝不擅自发出去。",
          base("now", "代拟消息必须先经你确认，所以现在给确认卡。", said || rate ? "high" : "medium", dunc, "推送"),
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
          return out("今天还没有记下的日程。你把安排告诉我，或者说「记住：……」，我记下来，今日页也会有。",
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
        return out("在的。你不用一直打开我——你不在的时候我也在替你留意着：卡片在今日页、任务在跑、没说的都留了痕。你想先办哪件，或者让我先盯着什么？",
          base("now", "打招呼只需确认在场，并交代手头状态。", "high", "", "推送"),
          { state:"idle", reaction:"greet" }, {});
      }
      /* ⑪ 拿不准：明说不确定，给可确认的事实 + 一个补问 */
      if(has("吗", "？", "?", "什么", "怎么", "为什么", "能不能", "可不可以", "是不是")){
        return out("这件我先不乱办——信息还不够。我能确认的是：今天 " + S.ref.schedule.length + " 个日程、任务页 " + S.tasks.length + " 个任务在册。你补一句背景（要记的事、要回的人，还是今天的安排），我就按规矩办。",
          base("later", "信息不足，不猜——先给能确认的，再补问一句。", "low", "缺少这件事的背景", "待定", "ask"),
          { state:"idle", reaction:"question" }, {});
      }
      /* ⑫ 【兜底·真实回退】意图不确定 → 三个明确选项，不说通用客套 */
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
        var detailHtml = '<div class="judge" aria-label="我心里的四个条件"><span>精力 <b>' + esc(inputOr(ji.capacity)) + '</b></span><span>场合 <b>' + esc(inputOr(ji.context)) + '</b></span><span>关系 <b>' + esc(inputOr(ji.relation)) + '</b></span><span>时机 <b>' + esc(inputOr(ji.timing)) + '</b></span></div>' +
          (j.backend ? '<p class="jd-line">这件事后来：<b>' + esc(j.backend) + '</b></p>' : '') +
          '<p class="jd-line">我选了：<b>' + DEC_TAG[j.decision].label.replace("● ", "") + '</b></p>';
        jWrap.innerHTML = '<button class="judge-line" type="button" aria-expanded="false" aria-label="我为什么这样，点开看看">' + tagHtml +
          '<span style="font-size:var(--text-xs);color:var(--color-ink-3)">' + esc(j.reason) + '</span>' +
          (j.uncertain ? '<span class="jl-unc">还没把握的：' + esc(j.uncertain) + '</span>' : '') +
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
      /* A5：§3 合同的 cards 数组有了消费者——模型返回的卡照原样进今日页卡片流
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
  /* ---------- O17 起名（消费 /api/tomorrow/persona：把界面里的 Tomorrow 称呼换成用户起的名字） ---------- */
  var personaFetched = false;
  function applyPersonaName(name){
    var nm = String(name || "").trim();
    if(!nm){ return; }
    $$(".drawer-name, .hero-name-pill, .who-name, .vs-line.bot .who").forEach(function(el){ el.textContent = nm; });
    var ph = $("#composerInput");
    if(ph){ ph.placeholder = "发消息给 " + nm; }
    var t = document.querySelector("title");
    if(t && t.textContent.indexOf("Tomorrow") === 0){ t.textContent = nm + t.textContent.slice(8); }
  }
  function fetchPersona(force){
    if(!apiOn()){ return; }
    if(!force && personaFetched){ return; }
    personaFetched = true;
    TomorrowAPI.get("/api/tomorrow/persona").then(function(d){
      if(d && d.persona && d.persona.name){ applyPersonaName(d.persona.name); }
    });
  }
  /* 「给你起名叫 X」：confirm 简单实现——确认后 POST，成功换称呼并重新拉 persona */
  function handlePersonaRename(text){
    var m = /给你起(?:个)?名(?:字)?(?:叫|：|:)\s*([^\s，。]{1,8})/.exec(text);
    if(!m){ return false; }
    var name = (m[1] || "").trim();
    if(!name){ return false; }
    if(!window.confirm("把名字改成「" + name + "」？确认后我就叫这个名字。")){ return true; }
    apiSend("POST", "/api/tomorrow/persona", { name: name }).then(function(r){
      if(r && r.ok){ showToast("好的，以后叫我 " + name); }
      else { showToast("没改成：" + apiErr(r) + "，稍后再试"); }
      fetchPersona(true);
    });
    return true;
  }
  var lastReactKind = null;
  function botReply(userText){
    /* 先看是不是「给你起名叫 X」：是就走改名流程，不再走普通回复 */
    if(handlePersonaRename(userText || "")){ return; }
    /* 实时反馈：用户一发消息，头像立刻进聆听（眼睛变大、光晕变亮），并按内容先做一次性反应；
       随后脑处理时进思考，流式回复时进回答（眼睛轻轻起伏），生成任务时进执行 */
    var text = userText || "";
    var userWrap = lastUserWrap, originConv = S.activeConv;
    setAvatarState("listening");
    lastReactKind = detectReaction(text);
    if(lastReactKind && lastReactKind !== "do"){ tavReact(lastReactKind); }
    setTimeout(function(){
      /* 情境可视化：仅「可视化 / 对比」两个专属词本地出卡；报告/汇报/简报族（⑩ isViz 同词三路统一 2026-12-06）不再本地拦截、交服务端文档链路 */
      var isViz = /可视化/.test(text) || (/对比/.test(text) && /生成|做|给我|来|页|看看/.test(text));
      if(S.activeConv !== originConv){ return; }
      if(isViz && !apiOn()){ handleVizRequest(text); } /* 12-10 对照 Today：有服务端时可视化页按他说的事真生成（generate_visual_page），本地样板只在离线演示用 */ else if(apiOn()){ serverRespond(text, null, userWrap); } else { brainRespond(text); }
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
  /* 中文输入法选词回车不能误发：兼容 isComposing、keyCode 229，以及 Safari 在 compositionend 后立刻派发 Enter 的时序。 */
  var imeEndedAt = 0;
  document.addEventListener("compositionend", function(){ imeEndedAt = Date.now(); }, true);
  function isImeEnter(e){
    return e.key === "Enter" && (e.isComposing || e.keyCode === 229 || e.which === 229 || Date.now() - imeEndedAt < 80);
  }
  document.addEventListener("keydown", function(e){
    if(isImeEnter(e)){ e.preventDefault(); e.stopPropagation(); }
  }, true);
  composerInput.addEventListener("keydown", function(e){
    if(e.key === "Enter" && !e.shiftKey && !isImeEnter(e)){ e.preventDefault(); $("#composer").requestSubmit(); }
  });
  $("#composer").addEventListener("submit", function(e){
    e.preventDefault();
    if(streaming){ stopStream(); return; }
    var v = window.__v4ComposerText ? window.__v4ComposerText(composerInput.value.trim()) : composerInput.value.trim(); /* 对话附件：在读的先等、只带文件按「帮我看看这份文件」 */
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
      if(window.__v4Attach && window.__v4Attach(attachInput.files[0])){ attachInput.value = ""; return; } /* 12-10 盘点 P0-1：文本文件可读进记忆 / 发给它看；其它类型如实说明 */ var nm = attachInput.files[0].name;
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
      /* 2026-12-15 材料分析：从任务里选 = 真的选材（本人任务 → 任务详情/材料摘要作为来源附进本轮），不再只是跳到任务页；没有选材面板时退回旧行为 */
      if(kind === "从任务里选"){ if(typeof window.__v4PickTask === "function"){ window.__v4PickTask(); return; } goTab("tasks"); return; }
      attachInput.accept = kind === "拍照" ? "image/*" : "";
      attachInput.capture = kind === "拍照" ? "environment" : "";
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
      composerInput.placeholder = (typeof window.__tmnComposerPlaceholder === "function") ? window.__tmnComposerPlaceholder() : "";
      if(composerInput.value.trim()){ showToast("已转成文字，可改完再发"); }
    };
    recog.onerror = function(){ showToast("没听清，请再试一次或直接打字"); };
    listening = true; micBtn.classList.add("listening");
    composerInput.placeholder = "正在聆听…说完再点一次麦克风";
    recog.start();
  }
  /* C1：听写优先走后端 ASR（DashScope，16k PCM）；后端未开启（503）时才明示改用浏览器识别 */
  var micRec = null, micPending = false, micUseBrowser = false;
  micBtn.addEventListener("click", function(){
    ensureAudioUnlocked(); /* iOS：手势栈内解锁音频，TTS 才能出声 */
    if(!apiOn() || micUseBrowser){ browserDictate(); return; }
    if(micRec){
      if(micPending){ var pendingRec = micRec; micRec = null; micPending = false; pendingRec.stop(); composerInput.placeholder = (typeof window.__tmnComposerPlaceholder === "function") ? window.__tmnComposerPlaceholder() : ""; return; }
      micStop(); return;
    }
    var rec = pcmRecorder({ silenceMs: 1500, onAuto: function(){ if(micRec === rec){ micStop(); } } });
    micRec = rec; micPending = true;
    rec.start().then(function(){
      if(micRec !== rec){ return; } /* 授权期间已取消：迟到结果不改界面、不上传 */
      micPending = false;
      micBtn.classList.add("listening");
      composerInput.placeholder = "正在聆听…说完停一下，或再点一次麦克风";
    }, function(err){ if(micRec !== rec){ return; } micRec = null; micPending = false; showToast("没拿到麦克风：" + ((err && err.message) || err)); });
  });
  function micStop(){
    var rec = micRec; micRec = null; micPending = false;
    micBtn.classList.remove("listening");
    composerInput.placeholder = "正在识别…";
    rec.stop().then(asrSend).then(function(res){
      composerInput.placeholder = (typeof window.__tmnComposerPlaceholder === "function") ? window.__tmnComposerPlaceholder() : "";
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

  /* ---------- 草稿确认卡（FE1：版本 + 补答 + 确认闸 + 409 过期 + 读回） ----------
     草案带版本号；新草案生成时，旧卡变“过期版本”黄条并给读回入口（409 语义）。
     当前没有接通对外发送通道：你确认后也只把草稿留在这台设备，并如实标未发送。 */
  if(!S.draftState){ S.draftState = { status:"none", scope:"仅这一次" }; }
  var openDraftWrap = null;
  function markDraftStale(wrap, oldVer){
    if(!wrap || wrap.querySelector(".banner-warn")){ return; }
    var banner = document.createElement("div");
    banner.className = "banner banner-warn"; banner.setAttribute("role","status");
    banner.innerHTML = '<span class="tx">这张草稿出新版了：先看新版再确认。</span>';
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
        (judgment.uncertain ? '<p class="uncertain"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16.5h.01"/></svg><span>还没把握的：' + esc(judgment.uncertain) + '</span></p>' : '');
    }
    wrap.innerHTML =
      '<div class="who"><span class="tav" aria-hidden="true">' + tavInner() + '</span><span class="meta">Tomorrow · 刚刚</span></div>' +
      '<div class="draft-card">' +
        '<p class="t">草稿确认 · 代拟回复 <span class="draft-ver">草稿</span></p>' +
        judgeHtml +
        '<p class="small">收件人：' + esc(draft.to) + '</p>' +
        '<textarea class="mini-input draft-text" rows="3" aria-label="草稿内容，可改">' + esc(draft.text) + '</textarea>' +
        '<div class="draft-supply">' +
          '<span><label for="dsTime' + ver + '">补答 · 时间</label><input class="mini-input" id="dsTime' + ver + '" type="text" placeholder="比如：今天内发出"></span>' +
          '<span><label for="dsNote' + ver + '">补答 · 说明</label><input class="mini-input" id="dsNote' + ver + '" type="text" placeholder="比如：附上文件"></span>' +
        '</div>' +
        '<p class="gate-note" style="margin-top:10px">先问再发：发送通道还没接通，你确认后也只会把草稿留在这台设备，不会真的发出去。选一个允许范围，或拒绝：</p>' +
        '<div class="scopes" role="radiogroup" aria-label="允许范围">' +
          '<button class="scope on" type="button" role="radio" aria-checked="true" data-scope="仅这一次">仅这一次</button>' +
          '<button class="scope" type="button" role="radio" aria-checked="false" data-scope="这个任务内">这个任务内</button>' +
          '<button class="scope" type="button" role="radio" aria-checked="false" data-scope="始终允许">始终允许</button>' +
        '</div>' +
        '<div class="row">' +
          '<button class="btn btn-quiet draft-deny" type="button">拒绝</button>' +
          '<button class="btn btn-ghost draft-copy" type="button">复制</button>' +
          '<button class="btn btn-primary draft-send" type="button">确认保存</button>' +
        '</div>' +
        '<p class="small draft-status" style="margin-top:8px">还没发，等你确认</p>' +
        '<button class="detail-link draft-detail" type="button" aria-expanded="false">查看任务详情</button>' +
        '<div class="audit draft-audit" hidden style="margin-left:0">你确认后，草稿只留在这台设备，并在任务页留一条未发送记录；发送通道还没接通，不会发给' + esc(draft.to) + '。<br>拒绝也不会发送，草稿留在对话里。</div>' +
      '</div>' +
      '<span class="meta">Tomorrow · 草稿不会自动发送</span>';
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
      $(".draft-status", wrap).textContent = "已拒绝，不会发送。草稿留在对话里，你改主意随时说。";
      $$(".draft-send, .draft-deny", wrap).forEach(function(b){ b.disabled = true; });
      showToast("已拒绝发送");
    });
    $(".draft-send", wrap).addEventListener("click", function(){
      if(done || sending){ return; }
      done = true; sending = false;
      var sendBtn = this;
      sendBtn.disabled = true;
      $(".draft-deny", wrap).disabled = true;
      var text = $(".draft-text", wrap).value;
      var time = $("#dsTime" + ver, wrap).value.trim(), note = $("#dsNote" + ver, wrap).value.trim();
      /* 没有对外发送通道：确认只保存草稿，状态与任务都必须明说未发送。 */
      S.draftState.status = "confirmed_unsent"; save();
      sendBtn.textContent = "未发送";
      $(".draft-status", wrap).textContent = "你已确认，但还没发出去：发送通道还没接通，草稿只留在这台设备" + (time ? " · 时间：" + time : "") + (note ? " · 说明：" + note : "") + "。你可以复制后自己发。";
      var task = {
        id: genTaskId(), title:"给" + draft.to + "的草稿（未发送）", time:"刚刚",
        exec:{cls:"tag-fail", label:"结果待核对", key:"failed"},
        disp:{cls:"tag-now", label:"待处置", key:"pending"},
        conclusion:"还没发出去：发送通道还没接通，草稿只留在这台设备。草稿是：「" + text + "」",
        basis:"对话里的草稿，你选的范围：" + scopeLabel + (time ? "；补答时间：" + time : "") + (note ? "；补答说明：" + note : ""),
        uncertain:"没有发送通道，不能确认对方收到；实际上还没有发送。",
        sources:["对话里的草稿 · 刚刚"],
        backend:"未接通", why:"你确认保存草稿，范围：" + scopeLabel + "；没有真的发送。",
        decision:"now",
        inputs:(function(){ var m = brainMatch(draft.to + " " + text); return {capacity:"够", context:m.context, relation:m.relation, timing:"合适"}; })(),
        steps:[ {t:"拟好草稿", d:"带确认闸", s:"ok"}, {t:"你确认保存", d:"范围：" + scopeLabel, s:"ok"}, {t:"发送", d:"发送通道还没接通，未发送", s:"fail"} ]
      };
      S.tasks.unshift(task);
      save(); renderTasks();
      if(openDraftWrap === wrap){ openDraftWrap = null; }
      showToast("还没发出去，草稿已留在这台设备");
    });
  }

  /* ---------- 虚拟形象 · 实时状态（全站同步：对话头 / 明天 / 我的 / 消息内小头像 / 引导） ---------- */
  var avatarState = "idle";
  function showEmotionCue(emotion){
    var hues = {"好奇":205,"开心":40,"期待":45,"平静":175,"满足":35,"感激":25,"喜爱":330,"焦虑":245,"难过":215,"生气":5,"疲惫":230,"压力":260,"困惑":200,"犹豫":210,"警惕":25,"无聊":210,"失望":220,"自豪":45};
    if(!emotion || !Object.prototype.hasOwnProperty.call(hues, emotion.primary) || typeof emotion.intensity !== "number" || !isFinite(emotion.intensity)){ return; }
    var strength = Math.max(0, Math.min(1, emotion.intensity));
    var cue = $("#emotionCue");
    if(!cue){
      var avatar = $("#chatAvatarBtn"); if(!avatar){ return; }
      cue = document.createElement("span"); cue.id = "emotionCue"; cue.setAttribute("role", "status"); cue.setAttribute("aria-live", "polite");
      cue.style.cssText = "font-size:12px;padding:3px 8px;border-radius:12px;white-space:nowrap";
      avatar.after(cue);
    }
    cue.hidden = false; cue.textContent = emotion.primary + " · " + Math.round(strength * 100) + "%";
    cue.style.backgroundColor = "hsl(" + hues[emotion.primary] + " 60% 92%)"; cue.style.color = "#24313d";
    $$(".tav").forEach(function(avatar){ avatar.setAttribute("data-emotion", emotion.primary); avatar.style.boxShadow = "0 0 " + (8 + strength * 12) + "px hsl(" + hues[emotion.primary] + " 65% 70% / .55)"; });
  }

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
  /* 连续对话（2026-12-03）：点一次「说话」进入连续模式，多轮自动继续（桥 server_vad 自动分段，ASR 会话保持）；
     再点按钮 / 静音 / 说停止词 / 45 秒无语音活动 → 暂停（麦克风关，桥会话保持，可再点继续） */
  var vsContinuous = false, vsIdleTimer = null, VS_IDLE_MS = 45000;
  function vsLater(fn, ms){ vsTimers.push(setTimeout(fn, ms)); }
  function vsClearTimers(){
    vsTimers.forEach(function(t){ clearTimeout(t); }); vsTimers = [];
    if(vsTypeTimer){ clearInterval(vsTypeTimer); vsTypeTimer = null; }
    vsTypeState = null;
    if(vsIdleTimer){ clearTimeout(vsIdleTimer); vsIdleTimer = null; }
  }
  function vsStopWords(text){
    var t = String(text || "").replace(/[\s，。！？!?.,、~～…·\-—]/g, "");
    return t === "停" || t === "停止" || t === "停下" || t === "别说了" || t === "挂断" || t === "结束" || t === "退出";
  }
  /* 无语音活动计时：只在连续模式 + 麦克风开着时武装；到点若空闲则暂停，若正忙（思考/说话）则跳过（忙期结束会重新武装） */
  function vsBumpIdle(){
    if(vsIdleTimer){ clearTimeout(vsIdleTimer); vsIdleTimer = null; }
    if(!vsContinuous || !vsWsReady || !vsWsStream){ return; }
    vsIdleTimer = setTimeout(function(){
      vsIdleTimer = null;
      if(!vsContinuous || vsBusy || !vsWsStream){ return; }
      vsContinuous = false;
      voiceWsStopMic();
      vsTalkReset();
      vsSetState("idle", "已暂停 · 好一会儿没说话", "点「说话」继续，或点挂断结束");
      showToast("45 秒没说话，先暂停连续对话");
    }, VS_IDLE_MS);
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
  /* 说话键两态：一轮进行中变白底「打断」，点它插话；连续模式空闲时显示「暂停」，点它退出连续 */
  function vsTalkReset(){ vsTalk.classList.remove("interrupt"); vsTalk.setAttribute("aria-label", vsContinuous ? "暂停连续对话" : "说话一轮"); if(vsTalkLabel){ vsTalkLabel.textContent = vsContinuous ? "暂停" : "说话"; } }
  function vsTalkBusy(){ vsTalk.classList.add("interrupt"); vsTalk.setAttribute("aria-label", "打断"); if(vsTalkLabel){ vsTalkLabel.textContent = "打断"; } }
  function vsInterrupt(){
    /* 全双工：打断 = 停流式播放 + 通知桥取消 TTS（你说话时 asr.speech_started 也会自动打断） */
    if(voiceTurn){ cancelVoiceTurn(); }
    if(vsWsReady && vsWs){ voiceWsStopPlayback(); try { vsWs.send(JSON.stringify({ type:"tts.cancel" })); } catch(e){} }
    /* G7 打扰感写入口：打断 AI 说话 = 被打扰（计数 → 守护今天不再打扰你） */
    if(voiceSession.getAttribute("data-state") === "speaking"){
      try { apiSend("POST", "/api/tomorrow/push/interrupted", {}).catch(function(){}); } catch(e){}
    }
    if(vsRec){ vsFinishListen(); return; }
    var st = voiceSession.getAttribute("data-state");
    if(st === "speaking" && ttsAudio){ try { ttsAudio.pause(); } catch(e){} ttsAudio = null; }
    if(st === "speaking"){
      /* 正在说：截断在当前字，回到聆听（连续模式保持麦克风，等你说下一句） */
      vsClearTimers(); vsBusy = false; vsTalkReset();
      vsSetState("listening", vsContinuous ? "在听 · 继续说就行" : "在听 · 你说话就行", "刚刚那句被你打断了，你继续说");
      if(vsContinuous){ vsBumpIdle(); }
    } else if(vsTypeState){
      /* 你的话还在出字幕：一次出完，进入下一步 */
      var cur = vsTypeState; vsTypeState = null;
      if(vsTypeTimer){ clearInterval(vsTypeTimer); vsTypeTimer = null; }
      $(".tx", cur.el).textContent = cur.text;
      if(cur.done){ cur.done(); }
    } else {
      /* 思考中：真实请求在路上，不编回答；放弃这一轮，回到聆听（连续模式保持麦克风） */
      vsTurnSeq++; vsClearTimers(); vsBusy = false; vsTalkReset();
      vsSetState("listening", "在听 · 这一轮已放弃", vsContinuous ? "继续说就行" : "点「说话」重新说");
      if(vsContinuous){ vsBumpIdle(); }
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
  /* ============ 全双工实时语音（WS 桥 · 2026-11-30 接线）============
     上行：int16/16k PCM 二进制流 → 桥 → Qwen ASR（服务端静音检测自动分段）
     下行 JSON：session.ready / asr.partial / asr.final / asr.speech_started / tts.start / tts.completed / error
     下行二进制：8 字节大端头（generation+sequence）+ int16/24k PCM → AudioContext 流式播放
     打断：你说话（asr.speech_started）或按 vsTalk → tts.cancel + 停播放
     回落：WS 连不上 → 保持原 HTTP 一轮模式（asrSend/speakText），不报错 */
  var vsWs = null, vsWsReady = false, vsWsStream = null, vsWsMicCtx = null, vsWsMicSrc = null, vsWsMicProc = null;
  var vsMicGen = 0, vsMicPending = null; /* 麦克风授权代次：暂停/静音/关闭后，迟到的授权一律作废 */
  var vsPlay = null; /* { gen, nextTime, srcs[] } */
  var voiceConversation = null, voiceTurn = null;
  function routeVoiceFinal(ws, msg){
    var id = msg.utterance_id, text = (msg.text || "").trim();
    if(!vsWsReady || ws !== vsWs || !text || !/^[A-Za-z0-9._-]{1,64}$/.test(id || "") ||
       msg.conversation_id !== voiceConversation || S.activeConv !== voiceConversation || ws.voiceIds.has(id)){ return; }
    ws.voiceIds.add(id);
    if(!vsWsStream){ return; } /* 已暂停：麦克风关了，残留的识别结果不再进对话 */
    if(vsContinuous && vsStopWords(text)){
      /* 说「停」等停止词 → 退出连续模式（麦克风关，桥会话保持可再开） */
      vsContinuous = false;
      voiceWsStopMic();
      if(voiceTurn){ cancelVoiceTurn(); }
      try { ws.send(JSON.stringify({ type:"tts.cancel", utterance_id:id })); } catch(e){} /* 消费这个候选轮，桥不播报 */
      vsClearTimers(); vsBusy = false; vsTalkReset();
      vsSetState("idle", "已暂停 · 收到「" + text.slice(0, 12) + "」", "点「说话」继续，或点挂断结束");
      showToast("已暂停连续对话");
      return;
    }
    var turn = { id:id, conversationId:voiceConversation, cancelled:false };
    if(voiceTurn){ cancelVoiceTurn(); }
    voiceTurn = turn;
    vsUserLine.hidden = false; $(".tx", vsUserLine).textContent = text;
    vsBotLine.hidden = true;
    var user = addUserMsg(text, null, "user-" + id);
    // A previous aborted request must settle before chatTurn acquires the active stream.
    ws.voiceQueue = ws.voiceQueue.then(async function(){
      if(ws !== vsWs || !vsOpen || S.activeConv !== turn.conversationId){ return; }
      if(turn.cancelled){ return; }
      if(streaming){ throw new Error("上一条回复还在进行，请稍后再说"); }
      vsSetState("thinking", "正在处理这句话…", "");
      var reply = await serverRespond(text, id, user, turn);
      if(turn.cancelled || ws !== vsWs || !vsOpen || S.activeConv !== turn.conversationId){ return; }
      vsBotLine.hidden = false; $(".tx", vsBotLine).textContent = reply;
      persistConv(convById(turn.conversationId)); save();
      if(reply && S.prefs.voiceRead !== false){
        ws.send(JSON.stringify({type:"tts.speak",utterance_id:id,text:reply}));
      } else if(vsContinuous){
        vsSetState("listening", "在听 · 继续说就行", ""); vsBumpIdle();
      } else {
        voiceWsStopMic();
        vsSetState("idle", "这轮说完了", "点「说话」再说一轮");
      }
    }).catch(function(e){
      if(!turn.cancelled && ws === vsWs && vsOpen){ vsSetState("listening", "语音未完成", String(e.message || e)); }
      if(vsContinuous && ws === vsWs && vsOpen){ vsBumpIdle(); }
    });
  }
  function cancelVoiceTurn(){
    if(!voiceTurn || voiceTurn.cancelled){ return; }
    voiceTurn.cancelled = true;
    if(voiceTurn.controller){ voiceTurn.controller.abort(); }
    if(vsWs && vsWsReady){ try { vsWs.send(JSON.stringify({type:"tts.cancel",utterance_id:voiceTurn.id})); } catch(e){} }
  }
  function voiceWsUrl(){
    return (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/voice/ws";
  }
  function voiceWsEnsure(){
    if(vsWs || !vsOpen){ return; }
    try {
      var ws = new WebSocket(voiceWsUrl());
      ws.binaryType = "arraybuffer";
      ws.voiceIds = new Set(); ws.voiceQueue = Promise.resolve();
      ws.readyTimer = setTimeout(function(){ if(vsWs === ws && !vsWsReady){ ws.close(); } }, 10000);
      ws.onopen = function(){
        apiSessionToken().then(function(tk){
          try { ws.send(JSON.stringify({ type:"session.start", session_token: tk || "", mode:"realtime", turn_routing:"client", conversation_id:voiceConversation })); } catch(e){}
        }).catch(function(){
          try { ws.send(JSON.stringify({ type:"session.start", session_token:"", mode:"realtime", turn_routing:"client", conversation_id:voiceConversation })); } catch(e){}
        });
      };
      ws.onmessage = function(ev){ voiceWsOnMessage(ws, ev); };
      ws.onclose = function(){
        clearTimeout(ws.readyTimer);
        if(vsWs !== ws){ return; }
        vsWsReady = false; cancelVoiceTurn(); voiceWsStopMic(); voiceWsStopPlayback(); vsWs = null;
        vsBusy = false; vsContinuous = false; vsTalkReset();
        if(vsOpen){ vsSetState("idle", "已切到单轮语音", "点中间按钮继续"); }
      };
      ws.onerror = function(){};
      vsWs = ws;
    } catch(e){ vsWs = null; }
  }
  function voiceWsOnMessage(ws, ev){
    if(ws !== vsWs || !vsOpen){ return; }
    if(typeof ev.data === "string"){
      var msg; try { msg = JSON.parse(ev.data); } catch(_) { return; }
      if(!msg || !msg.type){ return; }
      if(msg.type === "session.ready"){
        clearTimeout(ws.readyTimer);
        if(msg.turn_routing !== "client" || msg.conversation_id !== voiceConversation){ ws.close(); return; }
        vsWsReady = true;
        if(!vsWsStream && !vsBusy && vsOpen){
          if(vsContinuous){ voiceWsStartListening(); } /* 点击时补建的桥：连上自动开麦进入连续模式 */
          else { vsSetState("listening", "点「说话」开始连续对话", ""); }
        }
        return;
      }
      if(msg.type === "asr.partial"){
        if(voiceTurn && msg.utterance_id && voiceTurn.id !== msg.utterance_id && (msg.text || "").trim()){ cancelVoiceTurn(); }
        if(vsBusy && vsPlay && (msg.text || "").trim()){
          var interruptedGen = vsPlay.gen;
          voiceWsStopPlayback();
          try { ws.send(JSON.stringify({ type:"tts.cancel", generation:interruptedGen })); } catch(e){}
        }
        vsUserLine.hidden = false; $(".tx", vsUserLine).textContent = msg.text || "";
        vsSetState("listening", "正在聆听…", "");
        vsBumpIdle();
        return;
      }
      if(msg.type === "asr.final"){
        routeVoiceFinal(ws, msg);
        return;
      }
      if(msg.type === "asr.speech_started"){
        /* 连续对话核心：你一开口，AI 立即闭嘴（停播放 + 取消 TTS），你的字幕随后逐字上来 */
        if(vsPlay){
          var sg = vsPlay.gen;
          voiceWsStopPlayback();
          try { ws.send(JSON.stringify({ type:"tts.cancel", generation:sg })); } catch(e){}
        }
        vsSetState("listening", "正在聆听…", "");
        vsBumpIdle();
        return;
      }
      if(msg.type === "tts.start"){
        if(msg.utterance_id && (!voiceTurn || voiceTurn.cancelled || voiceTurn.id !== msg.utterance_id)){ return; }
        voiceWsStopPlayback();
        vsPlay = { gen:msg.generation, id:msg.playback_id, nextTime:0, srcs:new Set(), complete:false };
        vsBusy = true; vsTalkBusy();
        vsBotLine.hidden = false;
        vsSetState("speaking", "正在说话…", "");
        return;
      }
      if(msg.type === "tts.completed"){
        if(vsPlay && vsPlay.id === msg.playback_id){
          vsPlay.complete = true;
          voiceWsDrained(vsPlay);
        }
        return;
      }
      if(msg.type === "tts.cancelled"){
        if(vsPlay && msg.generation != null && vsPlay.gen !== msg.generation){ return; }
        voiceWsStopPlayback();
        vsBusy = false; vsTalkReset();
        vsSetState("listening", "在听 · 你说话就行", "");
        if(vsContinuous){ vsBumpIdle(); }
        return;
      }
      if(msg.type === "tts.ignored"){
        /* 桥判定该轮已消费（例如被打断后补发的播报）→ 不播报，按说完处理回聆听 */
        if(voiceTurn && msg.utterance_id && voiceTurn.id === msg.utterance_id){
          voiceWsStopPlayback();
          vsBusy = false; vsTalkReset();
          if(vsContinuous){ vsSetState("listening", "在听 · 继续说就行", ""); vsBumpIdle(); }
          else { voiceWsStopMic(); vsSetState("idle", "这轮说完了", "点「说话」再说一轮"); }
        }
        return;
      }
      if(msg.type === "error"){
        voiceWsStopPlayback(); vsBusy = false; vsTalkReset();
        vsSetState("listening", "语音未完成", (msg.message || "出错了") + " · 可以重新说一句");
        if(vsContinuous){ vsBumpIdle(); }
        showToast("语音：" + (msg.message || "出错了"));
        return;
      }
      return;
    }
    /* 二进制：8 字节头 generation+sequence + int16 24k PCM */
    var buf = ev.data;
    if(buf.byteLength < 10){ return; }
    var dv = new DataView(buf);
    var gen = dv.getUint32(0), seq = dv.getUint32(4);
    voiceWsPlayPcm(gen, seq, new Int16Array(buf, 8));
  }
  function voiceWsPlayPcm(gen, seq, pcm){
    var play = vsPlay;
    if(!sharedAC || !play || play.gen !== gen || play.complete){ return; }
    var rate = 24000, frames = pcm.length;
    if(!frames){ return; }
    var ab = sharedAC.createBuffer(1, frames, rate);
    var ch = ab.getChannelData(0);
    for(var i = 0; i < frames; i++){ ch[i] = pcm[i] / 32768; }
    var src = sharedAC.createBufferSource();
    src.buffer = ab; src.connect(sharedAC.destination);
    // Buffer the first packet and rebuffer after an underrun. Contiguous packets share one audio clock.
    var now = sharedAC.currentTime;
    var t0 = play.nextTime > now ? play.nextTime : now + 0.18;
    play.srcs.add(src);
    src.onended = function(){ play.srcs.delete(src); src.disconnect(); voiceWsDrained(play); };
    src.start(t0);
    play.nextTime = t0 + frames / rate;
  }
  function voiceWsDrained(play){
    if(vsPlay !== play || !play.complete || play.srcs.size){ return; }
    vsPlay = null;
    vsBusy = false; vsTalkReset();
    if(vsContinuous){
      /* 连续模式：播完自动回聆听，麦克风保持开启，下一句继续说 */
      vsSetState("listening", "在听 · 继续说就行", "");
      vsBumpIdle();
    } else {
      voiceWsStopMic();
      vsSetState("idle", "这轮说完了", "点「说话」再说一轮");
    }
  }
  function voiceWsStopPlayback(){
    var play = vsPlay;
    vsPlay = null;
    if(play){ play.srcs.forEach(function(s){ try { s.stop(); } catch(e){} }); }
  }
  function voiceWsStartListening(){
    if(vsWsStream){ vsSetState("listening", "麦克风已开启", "直接说话，停顿约一秒后回答"); return; }
    if(vsMicPending){ return vsMicPending; }
    if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){ vsSetState("idle", "麦克风不可用", ""); return; }
    var gen = ++vsMicGen, ws = vsWs;
    var pending = navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }).then(function(stream){
      if(vsMicPending === pending){ vsMicPending = null; }
      /* 授权回来时必须仍是同一代、同一连接，且你没有暂停/静音/退出；否则立刻关轨，绝不上传。 */
      if(gen !== vsMicGen || !vsOpen || !vsContinuous || vsMuted || vsWs !== ws || !ws || ws.readyState !== 1 || vsWsStream){
        stream.getTracks().forEach(function(t){ t.stop(); });
        return;
      }
      vsWsStream = stream;
      var AC = window.AudioContext || window.webkitAudioContext;
      try {
        vsWsMicCtx = new AC();
      } catch(e) {
        stream.getTracks().forEach(function(t){ t.stop(); });
        if(vsWsStream === stream){ vsWsStream = null; }
        throw e;
      }
      var srcNode = vsWsMicCtx.createMediaStreamSource(stream);
      var proc = vsWsMicCtx.createScriptProcessor(4096, 1, 1);
      vsWsMicSrc = srcNode; vsWsMicProc = proc;
      proc.onaudioprocess = function(e){
        if(gen !== vsMicGen || vsWsStream !== stream || vsWsMicProc !== proc || !vsOpen || !vsContinuous || vsMuted || vsWs !== ws || !ws || ws.readyState !== 1){ return; }
        var inData = e.inputBuffer.getChannelData(0);
        var sr = e.inputBuffer.sampleRate;
        var ratio = sr / 16000;
        var n = Math.floor(inData.length / ratio);
        var pcm16 = new Int16Array(n);
        for(var i = 0; i < n; i++){
          var s0 = Math.floor(i * ratio), e0 = Math.min(inData.length, Math.floor((i + 1) * ratio)), acc2 = 0, k = 0;
          for(var j = s0; j < e0; j++){ acc2 += inData[j]; k++; }
          var v = Math.max(-1, Math.min(1, k ? acc2 / k : 0));
          pcm16[i] = v < 0 ? v * 0x8000 : v * 0x7FFF;
        }
        try { ws.send(pcm16.buffer); } catch(e2){}
      };
      srcNode.connect(proc); proc.connect(vsWsMicCtx.destination);
      vsSetState("listening", "在听 · 你说话就行", "连续模式：说完它回你，继续说话就行");
      vsBumpIdle();
    }).catch(function(err){
      if(vsMicPending === pending){ vsMicPending = null; }
      if(gen !== vsMicGen){ return; } /* 已暂停/关闭后的迟到失败不改当前状态 */
      vsContinuous = false; vsTalkReset();
      vsSetState("idle", "没拿到麦克风", String((err && err.message) || err));
    });
    vsMicPending = pending;
    return pending;
  }
  function voiceWsStopMic(){
    vsMicGen++; /* 先作废尚未返回的授权，再停已开的流 */
    vsMicPending = null;
    if(vsWsMicProc){ vsWsMicProc.onaudioprocess = null; try { vsWsMicProc.disconnect(); } catch(e){} vsWsMicProc = null; }
    if(vsWsMicSrc){ try { vsWsMicSrc.disconnect(); } catch(e){} vsWsMicSrc = null; }
    if(vsWsStream){ vsWsStream.getTracks().forEach(function(t){ t.stop(); }); vsWsStream = null; }
    if(vsWsMicCtx){ try { vsWsMicCtx.close(); } catch(e){} vsWsMicCtx = null; }
  }
  function voiceWsClose(){
    voiceWsStopMic(); voiceWsStopPlayback();
    if(vsWs){ try { vsWs.send(JSON.stringify({ type:"session.close" })); } catch(e){} try { vsWs.close(); } catch(e){} }
    vsWs = null; vsWsReady = false;
  }
  function openVoice(){
    if(vsOpen){ return; }
    ensureAudioUnlocked(); /* iOS：手势栈内解锁音频，实时语音的 TTS 回话才能出声 */
    vsOpen = true; vsBusy = false; vsMuted = false; vsContinuous = false; vsSecs = 0;
    voiceSession.hidden = false;
    vsTalkReset(); vsWaveStart();
    vsUserLine.hidden = true; vsBotLine.hidden = true;
    $(".tx", vsUserLine).textContent = ""; $(".tx", vsBotLine).textContent = "";
    vsMute.classList.remove("on"); vsMute.setAttribute("aria-pressed","false");
    vsTimerEl.textContent = "00:00";
    vsSetState("listening", "点「说话」开始连续对话", "");
    setStatus("语音对话中");
    vsClock = setInterval(function(){
      vsSecs++;
      var m = String(Math.floor(vsSecs / 60)), s = String(vsSecs % 60);
      vsTimerEl.textContent = (m.length < 2 ? "0" + m : m) + ":" + (s.length < 2 ? "0" + s : s);
    }, 1000);
    voiceConversation = S.activeConv || "main";
    voiceWsEnsure(); /* 全双工桥：连上走 WS 实时，连不上回落 HTTP 一轮（无感） */
  }
  function closeVoice(toKeyboard){
    if(!vsOpen){ return; }
    cancelVoiceTurn(); voiceTurn = null; voiceConversation = null;
    voiceWsClose(); /* 关桥会话 + 停流式播放/麦克风 */
    vsOpen = false; vsBusy = false; vsContinuous = false; vsTurnSeq++;
    if(vsRec){ var vr = vsRec; vsRec = null; vr.stop(); }
    if(ttsAudio){ try { ttsAudio.pause(); } catch(e){} ttsAudio = null; }
    vsClearTimers(); vsWaveStop(); vsTalkReset();
    vsLvl = 0; voiceSession.style.setProperty("--lvl", "0");
    if(vsClock){ clearInterval(vsClock); vsClock = null; }
    voiceSession.hidden = true;
    setAvatarState("idle"); setStatus(STATUS_IDLE);
    if(toKeyboard){
      goTab("chat"); composerInput.focus();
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
      vsContinuous = false; voiceWsStopMic(); /* 静音 = 退出连续模式，并作废待授权麦克风 */
      if(vsRec){ var mutedRec = vsRec; vsRec = null; vsTurnSeq++; mutedRec.stop(); }
      vsSetState("idle", "已静音", "我听不见你，点麦克风继续");
    } else {
      vsSetState("listening", "在听 · 点「说话」继续", "");
    }
  });
  /* 一轮对话：聆听（你的话逐字上字幕）→ 思考 → 说话（回答逐字上字幕，眼神同步起伏）→ 回到聆听；进行中点同一键即打断 */
  /* 连续对话（2026-12-03）：桥就绪后点一次「说话」即进入连续模式——多轮自动继续；再点按钮 / 静音 / 说「停」/ 45 秒无语音活动退出；HTTP 回落保持一轮 */
  vsTalk.addEventListener("click", function(){
    if(!vsOpen || vsMuted){ return; }
    if(vsBusy){ vsInterrupt(); return; }
    if(!apiOn()){ vsSetState("idle", "离线模式", "实时语音需要连上 Tomorrow 服务，先用打字吧"); return; }
    /* 账号版页面（/authenticated-muse 注入）会把 openVoice 里的建连调用替换成注释；
       这里兜底：桥没建就在点按钮时补建（同源 cookie 认证，桥已支持），连上自动进入连续模式 */
    if(!vsWs && vsOpen){
      voiceWsEnsure();
      vsContinuous = true;
      vsSetState("listening", "正在连接语音…", "连上后自动开始连续对话");
      return;
    }
    /* 全双工分流：桥已就绪 → 连续对话；否则走原 HTTP 一轮 */
    if(vsWsReady){
      if(vsContinuous){
        vsContinuous = false;
        voiceWsStopMic();
        vsClearTimers(); vsTalkReset();
        vsSetState("idle", "已暂停连续对话", "点「说话」继续，或点挂断结束");
        showToast("已暂停连续对话");
      } else {
        vsContinuous = true;
        vsBusy = false; vsTalkReset();
        voiceWsStartListening();
      }
      return;
    }
    /* HTTP 回落路径也做连续模式（2026-12-03）：点一次 = 一直聊；空闲时再点 = 暂停连续。
       桥不可用时（WS 没就绪）用户体验同样"点一次连续对话"。 */
    if(vsContinuous){
      vsContinuous = false; vsTalkReset();
      if(vsRec){ var pausedRec = vsRec; vsRec = null; vsTurnSeq++; pausedRec.stop(); }
      vsSetState("idle", "已暂停连续对话", "点「说话」继续，或点挂断结束");
      showToast("已暂停连续对话");
      return;
    }
    vsContinuous = true;
    vsBusy = true; vsTalkBusy();
    vsUserLine.hidden = true; vsBotLine.hidden = true; $(".tx", vsUserLine).textContent = ""; $(".tx", vsBotLine).textContent = "";
    vsSetState("listening", "正在聆听…", "说完停一下，我就开始听");
    var rec = pcmRecorder({ silenceMs: 1100, onAuto: function(){ if(vsRec === rec){ vsFinishListen(); } } });
    vsRec = rec;
    rec.start().catch(function(err){
      if(vsRec !== rec){ return; } /* 暂停/静音/关闭后的迟到失败不改当前状态 */
      vsRec = null; vsBusy = false; vsTalkReset();
      vsSetState("idle", "没拿到麦克风", String((err && err.message) || err));
    });
  });
  function vsFinishListen(){
    var rec = vsRec; vsRec = null; if(!rec){ return; }
    var seq = ++vsTurnSeq;
    vsSetState("thinking", "正在听写…", "");
    var back = function(label, sub){
      if(seq !== vsTurnSeq){ return; }
      vsBusy = false; vsTalkReset();
      /* 连续模式：一轮结束自动开始下一轮（不用再点），直到用户点按钮/静音/说停止词 */
      if(vsContinuous && vsOpen && !vsMuted){
        vsSetState("listening", "在听 · 继续说就行", "");
        setTimeout(function(){
          if(vsContinuous && vsOpen && !vsMuted && !vsBusy && !vsRec){ vsTalk.click(); }
        }, 260);
        return;
      }
      vsSetState("listening", label || "在听 · 点「说话」再来一轮", sub || "");
    };
    rec.stop().then(asrSend).then(function(res){
      if(seq !== vsTurnSeq){ return; }
      if(!res.ok){ back("没听清", res.message); return; }
      vsUserLine.hidden = false; $(".tx", vsUserLine).textContent = res.text;
      /* 说「停 / 停止 / 别说了 / 挂断」等 → 退出连续模式（不再自动续轮） */
      if(vsContinuous && vsStopWords && vsStopWords(res.text)){
        vsContinuous = false; vsTalkReset();
        vsSetState("idle", "已结束连续对话", "点「说话」再开始，或点挂断");
        showToast("已结束连续对话");
        return;
      }
      vsSetState("thinking", "正在思考…", "");
      var turn = {id:"v-"+uuid(),conversationId:voiceConversation,cancelled:false};
      voiceTurn = turn;
      var user = addUserMsg(res.text,null,"user-"+turn.id);
      var respondWithRetry = function(){
        return serverRespond(res.text,turn.id,user,turn).catch(function(err1){
          var m1 = String((err1 && err1.message) || err1);
          /* 计费对账抖动（模型流回执不完整/预占保留）→ 静默重试一次，同 turnId 后端不重复落盘 */
          if(/回执|reconciliation|预占/.test(m1)){
            return serverRespond(res.text,turn.id,user,turn);
          }
          throw err1;
        });
      };
      return respondWithRetry().then(function(reply){
        if(seq !== vsTurnSeq){ return; }
        vsSetState("speaking", "正在说话…", "回答也会同步出字幕");
        vsBotLine.hidden = false; $(".tx", vsBotLine).textContent = reply || "";
        return (S.prefs.voiceRead === false ? Promise.resolve(false) : speakText(reply)).then(function(){ back(); });
      });
    }).catch(function(e){ back("出错了", String((e && e.message) || e)); });
  }

  /* ---------- 首次使用引导 · 三步版（动画先行：第一屏看它现场分流，按钮即时出现、点演示可跳过动画 → 第二屏认识一下（称呼一个输入 + 身份四个点选，点选当场反馈会怎么分轻重）→ 第三屏点泡泡选先盯什么，收尾给「已按所选调整」回执 → 庆祝进入；每步可跳过，跳过不追问、全跳过不假装记下） ---------- */
  var onboarding = $("#onboarding"), obBody = $("#obBody"), obControls = $("#obControls"), obStepLabel = $("#obStepLabel");
  /* 引导打开时把右上角通知铃铛藏起来（z-index:900 会盖住「先逛逛」）；关闭即恢复。 */
  try {
    var obActiveSync = function(){ document.documentElement.classList.toggle("ob-active", !!(onboarding && !onboarding.hidden)); };
    new MutationObserver(obActiveSync).observe(onboarding, { attributes:true, attributeFilter:["hidden"] });
    obActiveSync();
  } catch(e){}
  var obDots = $("#obDots"), obRing = $("#obBurstRing");
  var obDone = false, obFocus = "", obName = "", obIdentity = "", obTimers = [], obStepNow = 0;
  var obPermOnly = false, obForcePerm = false; /* 首屏授权：老用户补看一次（permOnly）/ 主动重看（forcePerm） */
  var obTryText = "", obTryPile = "", obFocusSet = [];
  function obLater(fn, ms){ obTimers.push(setTimeout(fn, ms)); }
  function obClearTimers(){ obTimers.forEach(function(t){ clearTimeout(t); }); obTimers = []; }
  function obEsc(s){ return String(s).replace(/[&<>"']/g, function(c){ return { "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]; }); }
  function obSetStep(n, label){
    obStepNow = n;
    obStepLabel.textContent = label;
    if(onboarding){ onboarding.classList.toggle("compact", n === 3); }
    if(onboarding){ onboarding.classList.toggle("ob-perm", n === 1); }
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
  function obStart(force){
    if(force){ obForcePerm = true; }
    /* 首屏授权每个账号/设备只出现一次：已看过（tm-perm-seen / permissionsSeenAt）就直接进「认识一下」，不重复弹。
       只有首次新用户（完整三步）或老用户首次补看（permOnly）或主动「重看引导」(force) 才会进首屏授权。 */
    if(!obForcePerm && obPermSeen()){ obAskIdentity(); return; }
    obAskPermissions(); return;
    /* 旧的现场分流演示保留为死代码，不再参与首次流程（lite 原本就跳过它） */
    if(document.documentElement.classList.contains("lite")){ obAskIdentity(); return; } /* v4 P0-4：演示步跳过，引导 2 步 */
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
    if(tryInput){ tryInput.addEventListener("keydown", function(e){ if(e.key === "Enter" && !isImeEnter(e)){ e.preventDefault(); obSendTry(); } }); }
    if(reduced){
      OB_DEMO.forEach(function(d){ obPileHit(d.pile); });
      return;
    }
    OB_DEMO.forEach(function(d, i){ obLater(function(){ obFlyCard(d); }, 550 + i * 1300); });
    obLater(obShowStartCta, 550 + OB_DEMO.length * 1300 + 250);
  }

  /* ============ 第 1 幕（共三步 · 首屏新增）· 先借我三样 ============
     只在首次引导出现一次：完成或点「先逛逛」都会写 tm-onboarded.<owner>，以后不再自动出现；
     重看仅由用户在「我的 → 重看引导」主动点。
     三个权限各自独立，只有用户点对应按钮才触发系统授权；不点/拒绝/不支持都直接能继续。
     不需要授权的设备当下信息只读一次、只存本机 S.context，不上传；位置只取整到 2 位小数（约 1km）。 */
  var OB_TZ_LABEL = { "Asia/Shanghai":"上海时间", "Asia/Chongqing":"重庆时间", "Asia/Hong_Kong":"香港时间", "Asia/Taipei":"台北时间", "Asia/Tokyo":"日本时间", "Asia/Singapore":"新加坡时间", "Europe/London":"伦敦时间", "America/Los_Angeles":"洛杉矶时间", "America/New_York":"纽约时间" };
  var OB_PERM_ICONS = {
    geo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-6.1 7-11.5A7 7 0 0 0 5 9.5C5 14.9 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.4"/></svg>',
    notify: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9.5a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6Z"/><path d="M10 19.5a2.2 2.2 0 0 0 4 0"/></svg>',
    mic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/><path d="M12 18v3"/></svg>'
  };
  function obPermCtx(){
    if(!S.context || typeof S.context !== "object"){ S.context = {}; }
    if(!S.context.permissions || typeof S.context.permissions !== "object"){ S.context.permissions = {}; }
    return S.context;
  }
  function obPermSeen(){
    try { if(localStorage.getItem("tm-perm-seen." + (TM_OWNER || "_")) === "1"){ return true; } } catch(e){}
    return !!(S.context && S.context.permissionsSeenAt);
  }
  function obMarkPermSeen(){
    var c = obPermCtx();
    if(!c.permissionsSeenAt){ c.permissionsSeenAt = new Date().toISOString(); }
    save();
    try { localStorage.setItem("tm-perm-seen." + (TM_OWNER || "_"), "1"); } catch(e){}
  }
  /* task-130：引导完成状态账号级同步（复用 /api/tomorrow/settings 的 onboardingDone）。
     本机标记已先写；同步失败静默，不阻塞/不影响本次完成，在线时同账号跨 origin 也不重弹。 */
  function obSyncOnboardingDone(){
    try {
      if(typeof TomorrowAPI !== "undefined" && TomorrowAPI && typeof TomorrowAPI.syncSettings === "function"){
        var sync = TomorrowAPI.syncSettings({ onboardingDone: true });
        if(sync && typeof sync.catch === "function"){ sync.catch(function(){}); }
      }
    } catch(e){}
  }
  /* task-130：账号级 onboardingDone=true → 补写本机 tm-onboarded/tm-perm-seen 与 S.onboarded，跳过引导/权限补看。 */
  function obApplyServerDone(){
    S.onboarded = true;
    var c = obPermCtx();
    if(!c.permissionsSeenAt){ c.permissionsSeenAt = new Date().toISOString(); }
    try { localStorage.setItem("tm-perm-seen." + (TM_OWNER || "_"), "1"); } catch(e){}
    try { localStorage.setItem("tm-onboarded." + (TM_OWNER || "_"), "1"); } catch(e){}
    save();
  }
  function obPermOnlyFinish(){
    if(obDone){ return; }
    obDone = true; obClearTimers();
    S.onboarded = true; /* 老用户补看首屏授权：原引导已完成，记回同一口径；不追加引导开场白 */
    obMarkPermSeen();
    obSyncOnboardingDone(); /* task-130：旧用户补看授权完成也写账号级 onboardingDone */
    onboarding.hidden = true;
    setAvatarState("idle"); setStatus(STATUS_IDLE);
    try { openReturnTab(); } catch(e){}
    var gb = obGrantedBits();
    showToast(gb.length ? "记下了；之后在浏览器设置里随时改" : "好，先这样；之后想开随时在浏览器设置里改");
  }
  function obCollectBasics(){
    var now = new Date();
    var tz = ""; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch(e){}
    var ua = navigator.userAgent || "";
    var touch = navigator.maxTouchPoints > 1;
    var sw = (window.screen && screen.width) || 0, sh = (window.screen && screen.height) || 0;
    var device = (/iPad|Tablet/i.test(ua) || (touch && Math.min(sw || 999, sh || 999) > 700 && !/iPhone|Android.*Mobile/i.test(ua))) ? "平板"
      : (/Mobi|Android|iPhone|iPod/i.test(ua) ? "手机" : "电脑");
    var effective = document.documentElement.getAttribute("data-effective");
    var dark = effective ? effective === "dark" : (window.matchMedia ? matchMedia("(prefers-color-scheme: dark)").matches : false);
    return { tz:tz, lang:(navigator.language || ""), device:device, dark:dark, online:navigator.onLine !== false, screenW:sw, seenAt:now.toISOString() };
  }
  function obBasicsText(b){
    var now = new Date(), h = now.getHours(), mm = now.getMinutes();
    var period = h < 6 ? "凌晨" : h < 9 ? "早上" : h < 12 ? "上午" : h < 14 ? "中午" : h < 18 ? "下午" : h < 23 ? "晚上" : "深夜";
    return period + " " + h + ":" + (mm < 10 ? "0" : "") + mm + " · " + (b.device || "设备") + " · " + (b.dark ? "深色" : "浅色") + " · " + (b.online ? "在线" : "离线") + " · " + (OB_TZ_LABEL[b.tz] || "本地时间");
  }
  function obPermFeedback(msg){
    var el = $("#obPermFeedback"); if(!el){ return; }
    if(msg){ el.textContent = msg; el.classList.add("show"); } else { el.textContent = ""; el.classList.remove("show"); }
  }
  function obPermSetRow(btnId, hintId, text, hint, opt){
    var b = $(btnId), h = $(hintId); if(!b){ return; }
    b.textContent = text;
    b.classList.toggle("ok", !!(opt && opt.ok));
    b.disabled = !!(opt && opt.disabled);
    if(h && hint != null){ h.textContent = hint; }
  }
  function obRenderPermRow(kind){
    var ctx = obPermCtx(), p = ctx.permissions;
    if(kind === "geo"){
      if(p.geo === "granted" && ctx.location){
        var w = ctx.weather, fw = obFreshWeather(w);
        if(fw){
          obPermSetRow("#obPermGeo", "#obPermGeoHint", "已定位", (fw.city ? fw.city + " " : "") + fw.temp + "°C" + (fw.text ? " " + fw.text : "") + " · 只用于天气/出行", { ok:true });
        } else if(w && w.disabled){
          obPermSetRow("#obPermGeo", "#obPermGeoHint", "已定位", "位置记住了 · 本地天气暂未开放", { ok:true });
        } else if(w && w.ok === true){
          obPermSetRow("#obPermGeo", "#obPermGeoHint", "已定位", "位置记住了 · 天气是早先的，点一下重取", { ok:true });
        } else {
          obPermSetRow("#obPermGeo", "#obPermGeoHint", "已定位", "位置记住了 · 只用于天气/出行", { ok:true });
        }
      } else if(p.geo === "denied"){
        obPermSetRow("#obPermGeo", "#obPermGeoHint", "再试一次", "知道你在哪片：天气、出行、附近", {});
      } else if(p.geo === "unsupported"){
        obPermSetRow("#obPermGeo", "#obPermGeoHint", "不支持", "这个浏览器没有定位；不耽误用", { disabled:true });
      } else {
        obPermSetRow("#obPermGeo", "#obPermGeoHint", "允许定位", "知道你在哪片：天气、出行、附近", {});
      }
      return;
    }
    if(kind === "notify"){
      /* 只有本机这次引导里真的确认成功、且浏览器权限仍是 granted，才显示「已开启」；
         不拿服务端旧 consent 单独当成本机已开（换浏览器/被拒时不能假绿）。
         引导只开启用户本次允许的「判断结果」(pushNow)；到期提醒(pushRemind)按「我的→通知与提醒」偏好生效，不擅自改写；早报推送未接入，文案只承诺「有新结果时推」。 */
      var on = !!(p.notify === "granted" && S.notify && S.notify.enabled && S.notify.pushNow
        && ("Notification" in window) && Notification.permission === "granted");
      if(on){ obPermSetRow("#obPermNotify", "#obPermNotifyHint", "已开启", "有新结果时会推到你手机", { ok:true }); }
      else if(p.notify === "unsupported"){ obPermSetRow("#obPermNotify", "#obPermNotifyHint", "不支持", "这个浏览器收不到推送；不耽误用", { disabled:true }); }
      else if(p.notify === "denied" || p.notify === "failed"){ obPermSetRow("#obPermNotify", "#obPermNotifyHint", "再试一次", "有新的判断结果时，推到你手机", {}); }
      else { obPermSetRow("#obPermNotify", "#obPermNotifyHint", "开启通知", "有新的判断结果时，推到你手机", {}); }
      return;
    }
    if(kind === "mic"){
      if(p.mic === "granted"){ obPermSetRow("#obPermMic", "#obPermMicHint", "已备好", "用语音输入时不用再问", { ok:true }); }
      else if(p.mic === "unsupported"){ obPermSetRow("#obPermMic", "#obPermMicHint", "不支持", "这个浏览器没有麦克风；打字一样用", { disabled:true }); }
      else if(p.mic === "denied" || p.mic === "failed"){ obPermSetRow("#obPermMic", "#obPermMicHint", "再试一次", "懒得打字时，点一下说一句", {}); }
      else { obPermSetRow("#obPermMic", "#obPermMicHint", "试试麦克风", "懒得打字时，点一下说一句", {}); }
    }
  }
  /* 本地天气新鲜度与开局钩子同口径（≤12h）：过期的不再当作「此刻」展示；模块缺席时按无天气回退。 */
  function obFreshWeather(w){
    if(!w){ return null; }
    try { return window.TomorrowOpeningHook.freshLocalWeather(w, Date.now()); } catch(e){ return null; }
  }
  function obGrantedBits(){
    var out = [], ctx = obPermCtx(), p = ctx.permissions;
    if(p.geo === "granted" && ctx.location){
      var w = ctx.weather, fw = obFreshWeather(w);
      if(fw){ out.push("位置已备好（" + (fw.city ? fw.city + " " : "") + fw.temp + "°C" + (fw.text ? " " + fw.text : "") + "）"); }
      else if(w && w.disabled){ out.push("位置已记下（本地天气暂未开放）"); }
      else if(w && w.ok === true){ out.push("位置已记下（天气是早先的，这次不报）"); }
      else { out.push("位置已记下（只用于本地天气）"); }
    }
    if(p.notify === "granted" && S.notify && S.notify.enabled && S.notify.pushNow && ("Notification" in window) && Notification.permission === "granted"){ out.push("通知已开（有新结果会推到你手机）"); }
    if(p.mic === "granted"){ out.push("麦克风已备好（用语音输入时不用再问）"); }
    return out;
  }
  function obAskGeo(){
    var btn = $("#obPermGeo"); if(!btn || btn.disabled){ return; }
    obPermFeedback("");
    if(!navigator.geolocation){
      var c0 = obPermCtx(); c0.permissions.geo = "unsupported"; save();
      obRenderPermRow("geo"); obPermFeedback("这个浏览器没有定位；不耽误用。"); return;
    }
    btn.disabled = true; btn.textContent = "定位中…";
    navigator.geolocation.getCurrentPosition(function(pos){
      var lat = Math.round(pos.coords.latitude * 100) / 100, lon = Math.round(pos.coords.longitude * 100) / 100;
      var c = obPermCtx(); c.permissions.geo = "granted"; c.location = { lat:lat, lon:lon, at:new Date().toISOString() }; save();
      btn.textContent = "看天气…";
      TomorrowAPI.get("/api/tomorrow/weather?lat=" + encodeURIComponent(lat) + "&lon=" + encodeURIComponent(lon)).then(function(w){
        if(w && w.ok === true && typeof w.temp === "number"){
          c.weather = { ok:true, temp:w.temp, text:w.text || "", city: typeof w.city === "string" ? w.city : "", at:new Date().toISOString() }; save();
          obRenderPermRow("geo"); obBoing();
        } else if(w && w.code === "weather.capability_disabled"){
          c.weather = { ok:false, disabled:true, at:new Date().toISOString() }; save();
          obRenderPermRow("geo"); obPermFeedback("位置记住了；本地天气暂未开放，不耽误用。");
        } else {
          c.weather = { ok:false, at:new Date().toISOString() }; save();
          obRenderPermRow("geo"); obPermFeedback("位置记住了，但天气暂时没取到；稍后再点一次「已定位」重试。");
        }
      }, function(){
        c.weather = { ok:false, at:new Date().toISOString() }; save();
        obRenderPermRow("geo"); obPermFeedback("位置记住了，但天气暂时没取到；稍后再点一次重试。");
      });
    }, function(err){
      var denied = !!(err && (err.code === 1 || err.name === "NotAllowedError" || err.name === "PermissionDeniedError"));
      var c = obPermCtx(); c.permissions.geo = denied ? "denied" : "failed"; save();
      obRenderPermRow("geo");
      obPermFeedback(denied ? "没开位置也没关系，之后可在浏览器设置里允许；不耽误用。" : "定位没成功，稍后再试；不耽误用。");
    }, { enableHighAccuracy:false, timeout:10000, maximumAge:600000 });
  }
  function obAskNotify(){
    var btn = $("#obPermNotify"); if(!btn || btn.disabled){ return; }
    obPermFeedback("");
    if(typeof window.__tmEnablePush !== "function"){
      var c0 = obPermCtx(); c0.permissions.notify = "unsupported"; save();
      obRenderPermRow("notify"); obPermFeedback("通知通道还没准备好；不耽误用。"); return;
    }
    btn.disabled = true; btn.textContent = "请求中…";
    window.__tmEnablePush().then(function(res){
      var c = obPermCtx();
      if(res && res.ok === true){
        c.permissions.notify = "granted"; save(); obRenderPermRow("notify"); obBoing();
      } else {
        var reason = res && res.reason;
        c.permissions.notify = reason === "unsupported" ? "unsupported" : (reason === "denied" ? "denied" : "failed"); save();
        obRenderPermRow("notify"); obPermFeedback((res && res.message) || "通知没开成，稍后再试；不耽误用。");
      }
    }, function(){
      var c = obPermCtx(); c.permissions.notify = "failed"; save();
      obRenderPermRow("notify"); obPermFeedback("通知没开成，稍后再试；不耽误用。");
    });
  }
  function obAskMic(){
    var btn = $("#obPermMic"); if(!btn || btn.disabled){ return; }
    obPermFeedback("");
    if(!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function"){
      var c0 = obPermCtx(); c0.permissions.mic = "unsupported"; save();
      obRenderPermRow("mic"); obPermFeedback("这个浏览器没有麦克风；打字一样用。"); return;
    }
    btn.disabled = true; btn.textContent = "试一下…";
    navigator.mediaDevices.getUserMedia({ audio:{ channelCount:1, echoCancellation:true, noiseSuppression:true } }).then(function(stream){
      try { stream.getTracks().forEach(function(t){ try { t.stop(); } catch(e){} }); } catch(e){}
      var c = obPermCtx(); c.permissions.mic = "granted"; save();
      obRenderPermRow("mic"); obBoing();
    }, function(err){
      var name = (err && err.name) || "";
      var denied = name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError";
      var c = obPermCtx(); c.permissions.mic = denied ? "denied" : "failed"; save();
      obRenderPermRow("mic");
      obPermFeedback(denied ? "没开麦克风也没关系，打字一样用；之后可在浏览器设置里允许。" : "麦克风没试成，打字一样用；稍后再试。");
    });
  }
  function obAskPermissions(){
    obSetStep(1, "先借我三样");
    setAvatarState("listening");
    obMarkPermSeen(); /* 首屏授权只出现这一次：即使没点任何权限/中途关页，下次也不会再次自动弹 */
    var ctx = obPermCtx();
    var prev = ctx.device || {};
    var b = obCollectBasics();
    b.firstSeenAt = prev.firstSeenAt || b.seenAt;
    ctx.device = b; ctx.firstSeenAt = b.firstSeenAt;
    save();
    obScene(
      obSay("先借我三样，<b>今天准一点</b>。<span class=\"sub\">都可跳过，不点也能用；系统授权只在你点的时候才弹。</span>") +
      '<div class="ob-auto"><div class="ob-auto-line"><span class="ob-auto-glow" aria-hidden="true"></span><span><b>我顺手看到的：</b>' + obEsc(obBasicsText(b)) + '</span></div><div class="ob-auto-fine">不用授权 · 只看设备当下的样子 · 不上传通讯录/相册</div></div>' +
      '<div class="ob-perms">' +
        '<div class="ob-perm"><span class="ob-perm-ico geo" aria-hidden="true">' + OB_PERM_ICONS.geo + '</span><div class="ob-perm-txt"><b>位置</b><small id="obPermGeoHint">知道你在哪片：天气、出行、附近</small></div><button class="ob-perm-act" type="button" id="obPermGeo">允许定位</button></div>' +
        '<div class="ob-perm"><span class="ob-perm-ico notify" aria-hidden="true">' + OB_PERM_ICONS.notify + '</span><div class="ob-perm-txt"><b>通知</b><small id="obPermNotifyHint">有新的判断结果时，推到你手机</small></div><button class="ob-perm-act" type="button" id="obPermNotify">开启通知</button></div>' +
        '<div class="ob-perm"><span class="ob-perm-ico mic" aria-hidden="true">' + OB_PERM_ICONS.mic + '</span><div class="ob-perm-txt"><b>麦克风</b><small id="obPermMicHint">懒得打字时，点一下说一句</small></div><button class="ob-perm-act" type="button" id="obPermMic">试试麦克风</button></div>' +
      '</div>' +
      '<p class="ob-feedback ob-perm-feedback" id="obPermFeedback" role="status"></p>' +
      '<p class="ob-fine">相册/文件不在这儿要——发材料时再选；通讯录、短信网页拿不到。位置只用于本地天气；麦克风只在你用语音输入时用，引导里不录音。</p>'
    );
    obControls.innerHTML =
      '<button class="btn btn-primary ob-wide ob-cta" type="button" id="obPermNext">' + (obPermOnly ? "开始使用 →" : "继续 · 认识一下 →") + '</button>' +
      '<button class="ob-textlink" type="button" id="obSkipPerms">先逛逛 · 都不开也能用</button>';
    obRenderPermRow("geo"); obRenderPermRow("notify"); obRenderPermRow("mic");
    $("#obPermGeo").addEventListener("click", obAskGeo);
    $("#obPermNotify").addEventListener("click", obAskNotify);
    $("#obPermMic").addEventListener("click", obAskMic);
    $("#obPermNext").addEventListener("click", function(){ obBoing(); if(obPermOnly){ obPermOnlyFinish(); } else { obAskIdentity(); } });
    $("#obSkipPerms").addEventListener("click", function(){ if(obPermOnly){ obPermOnlyFinish(); } else { obComplete(); } });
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
      nameInput.addEventListener("keydown", function(e){ if(e.key === "Enter" && !isImeEnter(e)){ e.preventDefault(); obBoing(); obAskFocus(); } });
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
    /* 跳过给默认组合：不是空白，今日页照样先按工作 + 安排 + 重要的人排，之后随时能改 */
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
    var line, bits = [], gb = obGrantedBits();
    if(obName){ line = "<b>" + obEsc(obName) + "</b>，认识你了。"; }
    else if(obFocus){ line = "好，「<b>" + obEsc(obFocus) + "</b>」交给我先盯着。"; }
    else { line = "先陪你逛逛，想到了随时告诉我。"; }
    /* 选完立刻给回执：明确说清刚才的选择改变了什么（今日页的排法），不做装饰性提问 */
    if(obFocus){ bits.push("今日页先按「" + obEsc(obFocus) + "」给你排"); }
    if(obIdentity){ bits.push("按你" + obEsc(obIdentity) + "的日子分轻重"); }
    if(obTryText){ bits.push("刚才试说的那句已分到「" + obEsc(obTryPile) + "」，会带进对话接着聊"); }
    if(gb.length){ bits = bits.concat(gb); }
    bits.push("急的才找你，不急的攒到早上一起说");
    /* 什么都没给时不假装记下：不显示「都记下了」，就陪着逛逛 */
    var kept = (obName || obIdentity || obFocus || gb.length) ? '<span class="ob-kept">✦ 都记下了</span>' : "";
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
    try { obMarkPermSeen(); } catch(e){}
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
    /* R9.7 开局钩子：时段（Asia/Shanghai）+ onboarding 刚授权的本地天气/位置 + 称呼/身份/先盯什么/试说内容，
       统一由纯函数 TomorrowOpeningHook 生成（天气 ≤12h、无城市名、缺失/过期诚实回退）。这里只按顺序把
       messages 渲染成气泡：bot 开场 →（user 回显）→ bot 关注/分流回执；user 回显只用于试说原句与
       「先帮我盯：…」，不改持久化语义。模块缺席（旧缓存页）时保底只发一条无天气开场。 */
    var ctx = obPermCtx();
    var hookApi = window.TomorrowOpeningHook;
    var hook = (hookApi && typeof hookApi.buildOpeningHook === "function")
      ? hookApi.buildOpeningHook({
        name: obName, identity: obIdentity, focus: obFocus, tryText: obTryText, tryPile: obTryPile,
        weather: ctx.weather, location: ctx.location, nowMs: Date.now()
      })
      : { messages: [{ role: "bot", part: "opening", text: (obName ? obName + "，" : "") + "你关掉这个页面，我才开始上班；你盯着我，我反而干不了活。你不在的时候，我也在替你留意——急的才来找你，不急的攒到早上。" }] };
    for(var hi = 0; hi < hook.messages.length; hi++){
      var hm = hook.messages[hi];
      if(hm.role === "user"){ userMsg(hm.text); } else { botMsg(hm.text); }
    }
    onboarding.hidden = true;
    setAvatarState("idle"); setStatus(STATUS_IDLE);
    /* 引导答案落盘：称呼 / 身份 / 先盯什么，给了才写进 S（没给的不覆盖已有资料）；跳过也算完成，不追问 */
    S.onboarded = true;
    // 导引完成标记单独落一个小 key：S 数据变大时 localStorage 可能写失败，
    // 只存大 S 会导致"完成过但每次重弹"。小 key 独立可靠。
    try { localStorage.setItem("tm-onboarded." + (TM_OWNER || "_"), "1"); } catch(e){}
    if(obName){ S.name = obName; }
    if(obIdentity){ S.identity = obIdentity; }
    if(obFocus){ S.focus = obFocus; } if(window.__v4SaveProfile && (obName || obIdentity || obFocus)){ var obPatch = {}; if(obName){ obPatch.userName = obName; } if(obIdentity){ obPatch.identity = obIdentity; } if(obFocus){ obPatch.focus = obFocus; } window.__v4SaveProfile(obPatch); }
    save(); renderToday(); renderDims();
    obSyncOnboardingDone(); /* task-130：本机标记已写；账号级同步失败静默，不影响进入 */
    goTab("chat");
    openReturnTab();
    scrollDrawer();
    /* 2026-12-15（R8.7）：引导选完 → 若通知已开，挂首推钩子发第一条信息推送（带称呼/先盯什么+钩子文案；每账号一次，失败静默）。 */
    try { if(typeof window.__tmFirstPushHook === "function"){ window.__tmFirstPushHook({ name: obName || S.name || "", focus: obFocus || S.focus || "", identity: obIdentity || S.identity || "" }); } } catch(e){}
    showToast(obName ? "记下了，" + obName + "——有事直接跟我说" : (obIdentity || obFocus) ? "都记下了，有事直接跟我说" : "好，有事随时找我"); /* 「先逛逛」什么都没填时不说「都记下了」 */
  }
  $("#obSkipAll").addEventListener("click", function(){
    if(obPermOnly){ obPermOnlyFinish(); return; }
    /* 在第 3 步整段退出也算跳过这一步：同样给默认组合，不进空白 */
    if(obStepNow === 3 && !obFocus){ obFocusSet = OB_DEFAULT_SET.slice(); obFocus = OB_DEFAULT_FOCUS; }
    obComplete();
  });
  var replayBtn = $("#replayOnboarding");
  if(replayBtn){
    replayBtn.addEventListener("click", function(){
      obPermOnly = false; obForcePerm = true;
      obDone = false; obFocus = ""; obName = ""; obIdentity = ""; obTryText = ""; obTryPile = ""; obFocusSet = [];
      obClearTimers();
      obBody.innerHTML = ""; obControls.innerHTML = "";
      onboarding.hidden = false;
      setAvatarState("idle");
      obStart(true);
    });
  }

  /* ---------- 外观设置（聊天主题 / 形象大小 / 模式：点选立即生效，主题色变量全站同步；模式三档——
     跟随系统（默认）/ 浅色 / 深色：跟随系统时实际深浅由设备 prefers-color-scheme 决定、设备一变立刻跟着变；
     选浅色 / 深色即手动锁定、不再跟设备。选择落盘 S.appearanceMode，刷新与重开都记得；首屏由 <head> 的小脚本先定一次防闪） ---------- */
  var rootEl = document.documentElement;
  var THEME_HEX = "#008aff";
  var AP_MODE = (S.appearanceMode === "light" || S.appearanceMode === "dark" || S.appearanceMode === "system") ? S.appearanceMode : "system";
  function persistMode(){
    S.appearanceMode = AP_MODE; save();
    /* task-115：本机立即生效；账号同步带快照 CAS，失败必须让用户知道「本机已生效但没同步上」，不再静默吞掉。 */
    var pendingMode = AP_MODE;
    TomorrowAPI.syncSettings({ theme: pendingMode }).then(function(r){
      if(!r || !r.ok){
        var d = (r && r.data) || {};
        showToast("外观已在本机生效，但没同步到账号：" + (d.message || d.code || ("HTTP " + (r ? r.status : "?"))) + "（换设备可能不一致）");
      }
    });
  }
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
  var appearanceOrigin;
  function openAppearance(){
    appearanceOrigin = document.activeElement;
    apPage.hidden = false;
    $("#apBack").focus({preventScroll:true});
  }
  function closeAppearance(){
    apPage.hidden = true;
    if(appearanceOrigin && appearanceOrigin.isConnected) appearanceOrigin.focus({preventScroll:true});
    appearanceOrigin = null;
  }
  $("#appearanceOpen").addEventListener("click", openAppearance);
  /* 我的页精简（2026-12-03）：默认只露核心行，「更多设置」展开其余 */
  (function(){
    var moreBtn = $("#mineMore");
    if(!moreBtn){ return; }
    var rows = Array.prototype.slice.call(document.querySelectorAll('#page-mine .mine-row[data-more="1"], #page-mine .card[data-more="1"], #page-mine .sec-title[data-more="1"]'));
    rows.forEach(function(r){ r.classList.add("mine-more-hidden"); });
    moreBtn.addEventListener("click", function(){
      var open = moreBtn.getAttribute("aria-expanded") !== "true";
      rows.forEach(function(r){ r.classList.toggle("mine-more-hidden", !open); });
      moreBtn.setAttribute("aria-expanded", open ? "true" : "false");
      var sub = moreBtn.querySelector(".sub");
      if(sub){ sub.textContent = open ? "收起（点这里回到简洁版）" : "早报生成、今天压下的、观察与设置、云端守护、引导重看"; }
    });
  })();
  /* 退出登录（2026-12-03 内测补；2026-12-10 P0 修复）：
     POST /api/tomorrow/authn/logout 必须由服务端确认会话已删除（DB 行 + 清 cookie）才回登录页。
     网络中断/非 2xx/回包不 ok 都留在原页并提示，不再把失败当成功（否则会话仍有效）。 */
  (function(){
  
  /* 版本标记（内测排查用）：页面显示构建标识，便于确认手机拿到的是新版 */
  (function(){
    var tag = document.getElementById("buildTag"), tm = document.getElementById("buildTime");
    var sha = (typeof __BUILD_SHA !== "undefined" && __BUILD_SHA) ? String(__BUILD_SHA) : "";
    if(tag){ tag.textContent = sha ? " · v" + sha : ""; }
    if(tm){ tm.textContent = ""; }
  })();
  var logoutRow = $("#logoutRow");
    if(!logoutRow){ return; }
    logoutRow.addEventListener("click", function(){
      if(logoutRow.disabled){ return; }
      logoutRow.disabled = true;
      var done = function(){
        try {
          var o = localStorage.getItem("tm-owner") || "";
          /* task-130：退出保留纯布尔引导标记 tm-onboarded.<owner> / tm-perm-seen.<owner>（owner 后缀、无隐私），
             同账号再登录不重弹；其余本机数据缓存照旧清掉。 */
          ["tomorrow.v1." + o, "tm-perm-seen._", "tm-layout-adopted", "tm-layout-adopted." + o,
           "tm-brief-len", "tm-brief-len." + o, "tm-push-guide", "tm-task-view", "tm-nomem",
           "tm-tips-seen", "tm-tf-done", "tm-onboarded._"].forEach(function(k){ localStorage.removeItem(k); });
          for (var i = localStorage.length - 1; i >= 0; i--) {
            var key = localStorage.key(i);
            if (key && (key.indexOf("tck.autogen.") === 0 || (o && key.indexOf("tomorrow.owner." + o + ".") === 0))) localStorage.removeItem(key);
          }
          localStorage.removeItem("tm-owner");
        } catch(e){}
        location.href = "/user-login.html";
      };
      var fail = function(message){ logoutRow.disabled = false; showToast(message || "退出没成功：会话还在，请重试"); };
      var okBody = function(body){ if (body && body.ok === true) { done(); } else { fail("退出没成功：服务端未确认，会话还在，请重试"); } };
      try {
        fetch("/api/tomorrow/authn/logout", { method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-Requested-With": "fetch" }, body: "{}" })
          .then(function(res){ if (res.status === 401) { done(); return; } if (!res.ok) { fail("退出没成功：服务端返回 " + res.status + "，会话还在，请重试"); return; } return res.json().then(okBody, function(){ fail("退出没成功：回包无效，会话还在，请重试"); }); },
            function(){ fail("退出没成功：网络中断，会话还在，请重试"); });
      } catch(e){ fail("退出没成功：请求没发出，会话还在，请重试"); }
    });
  })();
  /* 点居中形象进形象页：对话顶栏 / 今日页问候 / 我的资料头 / 桌面边栏四处一致（照 Jenna 式：头像即入口） */
  $$(".tav-open-ap").forEach(function(el){ el.addEventListener("click", openAppearance); });

  /* ---------- 左侧抽屉（对话页左上角菜单键打开，参考主流抽屉：搜索 / 对话组 / 发现 / 事务 / 我的 / 最近消息 / 底部齿轮+搜索+新旁聊；分组与桌面边栏一致） ---------- */
  var drawerWrap = $("#drawerWrap"), drawerEl = $("#drawer"), drawerOpen = false;
  function syncDrawerActive(){
    if(!drawerEl){ return; }
    var cur = document.documentElement.getAttribute("data-tab") || "chat";
    $$("[data-dnav]", drawerEl).forEach(function(b){ b.classList.toggle("on", b.getAttribute("data-dnav") === cur); });
  }
  function renderDrawerRecent(){
    var box = $("#drawerRecent"), wrap = $("#drawerRecentWrap");
    if(!box || !wrap){ return; }
    // 2026-12-03 内测反馈：侧边栏"最近消息"显示的是用户原话（"做啊""随便做一个我看看样子"这类），
    // 不体面也不像"最近对话"。上方对话列表（主对话/旁聊，带标题）已覆盖该需求——此区块隐藏。
    wrap.hidden = true;
    box.innerHTML = "";
    return;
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
  var drawerOrigin = null;
  function openDrawer(event){
    if(!drawerWrap){ return; }
    drawerOrigin = event && event.currentTarget || document.activeElement;
    renderDrawerRecent(); syncDrawerActive(); renderConvLists();
    var si = $("#drawerSearch"); if(si){ si.value = ""; }
    filterDrawer("");
    drawerWrap.hidden = false; drawerWrap.inert = false; drawerOpen = true;
    $("#drawerClose").focus({preventScroll:true});
    document.documentElement.classList.add("drawer-open");
    requestAnimationFrame(function(){ requestAnimationFrame(function(){ if(drawerOpen) drawerWrap.classList.add("open"); }); });
    $$(".chat-menu-btn,.page-menu-btn").forEach(function(b){ b.setAttribute("aria-expanded", "true"); });
  }
  function closeDrawer(){
    if(!drawerWrap || !drawerOpen){ return; }
    drawerOpen = false;
    drawerWrap.inert = true;
    if(drawerOrigin && drawerOrigin.isConnected) drawerOrigin.focus({preventScroll:true});
    drawerOrigin = null;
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
  document.addEventListener("keydown", function(e){
    if(e.defaultPrevented || e.isComposing || $("dialog[open]")) return;
    if(drawerOpen){
      if(e.key === "Escape"){ closeDrawer(); return; }
      if(e.key === "Tab" && drawerEl.contains(e.target)){
        var controls = $$("button:not(:disabled),input:not(:disabled),[tabindex='0']",drawerEl).filter(function(b){ return b.getClientRects().length; });
        if(controls.length && e.target === controls[e.shiftKey ? 0 : controls.length-1]){
          e.preventDefault(); controls[e.shiftKey ? controls.length-1 : 0].focus();
        }
      }
      return;
    }
    if(e.key !== "Escape") return;
    /* v4 底部抽屉：只认 .show 为可见。wrap 创建后常驻 DOM（从不设 hidden，只切 .show），
       旧写法 `.v4-sheet-wrap:not([hidden])` 会把“开过又关了”的抽屉当成仍打开，导致此后二级页 Esc 永久失效。
       抽屉打开时 Esc 先关抽屉并返回，不误关底层二级页。 */
    var openSheets = $$(".v4-sheet-wrap.show");
    if(openSheets.length){ openSheets[openSheets.length - 1].classList.remove("show"); return; }
    /* 外观页 / 二级页：不再依赖 e.target（点空白后 activeElement 会落到 BODY），从 DOM 找当前可见页。 */
    if(apPage && !apPage.hidden){ closeAppearance(); return; }
    var activeSub = $("#page-rel-detail:not([hidden])") || $(".subpage:not([hidden])");
    if(!activeSub) return;
    /* 搜索框有值时不关（原语义）：不依赖 keydown 的 target，换成当前可见页里带值的搜索框。 */
    var subSearch = $("input[type='search']", activeSub);
    if(subSearch && subSearch.value) return;
    if(e.target && e.target.type === "search" && e.target.value) return;
    var back = $(".back-btn", activeSub);
    if(back) back.click();
  });
  $$("[data-dnav]").forEach(function(b){ b.addEventListener("click", function(){
    var name = b.getAttribute("data-dnav");
    closeDrawer();
    goTab(name);
    var menu = document.querySelector("#page-" + name + ".active .page-menu-btn");
    if(menu && menu.getClientRects().length) menu.focus({preventScroll:true});
   }); });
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
  $("#apBack").addEventListener("click", closeAppearance);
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
    // 二级页只允许右滑返回，横向浏览日历时不切换底栏。
    var activeSub = $("#page-rel-detail:not([hidden])") || $(".subpage:not([hidden])");
    if(activeSub){
      var back = $(".back-btn",activeSub);
      if(dx > 0 && back && !e.target.closest(".sched,.av-chips")) back.click();
      return;
    }
    if(dx > 0){
      if(apPage && !apPage.hidden){ closeAppearance(); return; }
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
  /* M14：首屏拉主对话后端历史——仅本机还没有真实对话时（≤1 条=只有开场清单）加载后端；
     有旧对话快照则信任本机（不叠加，Codex 契约：旧历史先核归属）。两档延迟：session 初始化需数秒。 */
  var historyLoadRevision = 0;
  // Recover the active conversation from the server, even if its local snapshot stopped mid-turn.
  setTimeout(function(){ loadConvHistory(S.activeConv); }, 0);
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
      if(conv.title){ convSyncUpsert(conv); } /* X11：首条用户消息定标题后同步后端（失败静默，本机为准） */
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
        /* 05：刷新时快照若停在 pending（流未收尾就关页），还原成「传输中断」+ 恢复按钮，不留 pending */
        if(!streaming && w.hasAttribute("data-chat-pending")){
          markChatInterrupted(w, w.getAttribute("data-turn-text") || "", w.getAttribute("data-turn-id") || null);
        }
        /* 05：刷新/切会话后，断流轮次仍然保留「传输中断」标记，并重新挂上恢复按钮 */
        if(w.hasAttribute("data-chat-interrupted")){
          var irec = w.querySelector(".chat-recovery");
          if(irec){ irec.remove(); }
          var itext = w.getAttribute("data-turn-text") || "";
          if(itext){ addChatRecovery(w, itext, w.getAttribute("data-turn-id") || null); }
        }
      }
    }); /* 历史 innerHTML 快照里的任务草案卡：按落盘到 DOM 的 runId 重新绑定（xv6-mobile-ux ②） */ if(apiOn()){ $$(".draft-card[data-run-id]", chatBody).forEach(function(card){ if(card._planBound){ return; } var host = card.closest ? card.closest(".msg") : null; if(host){ restorePlanCard(host, card.getAttribute("data-run-id")); } }); }
  }
  function sideStarterHtml(){
    /* P1-B A4 S2：旁聊起步不再写死 4 句；由 /tomorrow-inspiration.js 按 /api/tomorrow/suggestions?surface=side 动态填充（点一下填输入框不自动发）。 */
    return '<div class="conv-note-msg">旁聊 · 和主对话分开记，专门聊一件事；主对话那边不受影响。</div>' +
      '<div class="chips" role="group" aria-label="快捷提问（动态建议）" data-tmn-quick="side" aria-live="polite"></div>';
  }
  function switchConv(id, focus){
    var target = convById(id); if(!target){ return; }
    if(id === S.activeConv){
      closeSubs(); goTab("chat"); closeDrawer();
      if(focus && composerInput){ setTimeout(function(){ composerInput.focus(); }, 90); }
      return;
    }
    var cue = $("#emotionCue"); if(cue){ cue.hidden = true; }
    $$(".tav").forEach(function(avatar){ avatar.removeAttribute("data-emotion"); avatar.style.boxShadow = ""; });
    if(vsOpen){ closeVoice(false); }
    historyLoadRevision++;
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
    loadConvHistory(id);
    save();
    renderConvLists();
    closeSubs(); goTab("chat"); closeDrawer();
    scrollDrawer();
    refreshNoMemBtn();
    if(focus && composerInput){ setTimeout(function(){ composerInput.focus(); }, 90); }
  }

  /* P0：「这次不记」会话开关（后端 conversations/nomemory；服务端为准，前端只展示/切换当前会话） */
  var noMemIds = {};
  function refreshNoMemBtn(){
    var btn = $("#nomemBtn"); if(!btn){ return; }
    if(!window.TomorrowAPI || !TomorrowAPI.get){ btn.hidden = true; return; }
    TomorrowAPI.get("/api/tomorrow/conversations/nomemory").then(function(d){
      noMemIds = {};
      ((d && d.items) || []).forEach(function(x){ if(typeof x === "string"){ noMemIds[x] = true; } });
      paintNoMemBtn();
    }).catch(function(){ paintNoMemBtn(); });
  }
  function paintNoMemBtn(){
    var btn = $("#nomemBtn"); if(!btn){ return; }
    var on = !!noMemIds[S.activeConv];
    btn.hidden = false;
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.textContent = on ? "这次不记 · 开" : "这次不记";
    btn.title = on ? "当前会话不写入记忆（点一下恢复）" : "点一下：当前会话不写入记忆";
  }
  function toggleNoMem(){
    var btn = $("#nomemBtn"); if(!btn || btn.dataset.busy === "1"){ return; }
    var next = !noMemIds[S.activeConv];
    btn.dataset.busy = "1";
    TomorrowAPI.post("/api/tomorrow/conversations/nomemory", { conversationId: S.activeConv, on: next }).then(function(d){
      btn.dataset.busy = "0";
      if(d && d.ok){
        if(next){ noMemIds[S.activeConv] = true; } else { delete noMemIds[S.activeConv]; }
        paintNoMemBtn();
        if(window.showToast){ showToast(next ? "这个会话不再写入记忆" : "恢复记忆：这个会话照常记", 2200); }
      } else if(window.showToast){ showToast("没切成功，稍后再试", 2000); }
    }).catch(function(){ btn.dataset.busy = "0"; if(window.showToast){ showToast("没切成功，稍后再试", 2000); } });
  }
  var noMemBtnEl = $("#nomemBtn");
  if(noMemBtnEl){ noMemBtnEl.addEventListener("click", toggleNoMem); }
  if(document.readyState !== "loading"){ refreshNoMemBtn(); } else { document.addEventListener("DOMContentLoaded", refreshNoMemBtn); }
  function newSideConv(){
    var conv = { id:"side-" + Date.now().toString(36), kind:"side", title:"", html:"", updated:Date.now() };
    S.convs.push(conv); save();
    convSyncUpsert(conv); /* X11：新建旁聊同步后端（标题暂为「新旁聊」，首条消息后再同步真标题） */
    logActivity("对话 · 开了一个新旁聊");
    switchConv(conv.id, true);
    showToast("开了个新旁聊，和主对话分开记");
  }
  /* ---------- 旁聊改名 / 删除（X11：本机为主，后端同步是增强） ----------
     UI：右键（桌面）或长按（触屏）旁聊条目 → 浮动菜单「改名 / 删除」；改名用系统输入框，删除先确认（明确入口，防误触）。
     落盘顺序：先改本机 S.convs 并 save()，再 apiOn() 时 POST/DELETE 同步后端（后端是增强）；
     同步失败静默（本机逻辑保留，不假装成功、也不阻断本机操作）。 */
  function convSyncUpsert(c){
    if(!c || c.kind !== "side" || !apiOn()){ return; }
    try { TomorrowAPI.post(TomorrowAPI.endpoints.conversations, { id:c.id, title:convTitle(c) }).catch(function(){}); } catch(e){}
  }
  function convSyncDelete(id){
    if(!apiOn()){ return; }
    try { TomorrowAPI.del(TomorrowAPI.endpoints.conversations + "?id=" + encodeURIComponent(id)).catch(function(){}); } catch(e){}
  }
  function renameConv(id){
    var c = convById(id); if(!c || c.kind === "main"){ return; }
    var cur = convTitle(c);
    var t = window.prompt("给这个旁聊起个名字（现在叫「" + cur + "」）：", cur);
    if(t === null){ return; }
    t = String(t).trim().slice(0, 40);
    if(!t || t === cur){ return; }
    c.title = t; save(); renderConvLists();
    logActivity("对话 · 改了旁聊标题");
    convSyncUpsert(c);
    showToast("标题已改");
  }
  function deleteConv(id){
    var c = convById(id); if(!c || c.kind === "main"){ return; }
    if(!window.confirm("删除旁聊「" + convTitle(c) + "」？里面聊的内容会一起删掉，主对话不受影响。")){ return; }
    if(S.activeConv === id){ switchConv("main"); }
    S.convs = S.convs.filter(function(x){ return x.id !== id; });
    delete convFrags[id];
    save(); renderConvLists();
    logActivity("对话 · 删了一个旁聊");
    convSyncDelete(id);
    showToast("旁聊已删除");
  }
  /* 右键 / 长按旁聊条目打开的浮动菜单（JS 构建，不占 HTML/CSS） */
  var convMenuEl = null, convMenuCtx = null;
  var convMenuJustOpened = false, convLpTimer = null, convLpConv = null, convLpX = 0, convLpY = 0;
  function buildConvMenu(){
    if(convMenuEl){ return convMenuEl; }
    convMenuEl = document.createElement("div");
    convMenuEl.setAttribute("role", "menu");
    convMenuEl.style.cssText = "position:fixed;z-index:60;display:none;min-width:150px;padding:6px;border-radius:14px;" +
      "background:var(--color-surface);border:1px solid var(--color-line-soft);box-shadow:var(--shadow-dialog);";
    function mkItem(label, danger, fn){
      var b = document.createElement("button");
      b.type = "button"; b.setAttribute("role", "menuitem"); b.textContent = label;
      b.style.cssText = "display:block;width:100%;text-align:left;padding:10px 12px;border:0;border-radius:10px;background:transparent;" +
        "font-size:15px;line-height:1.4;cursor:pointer;color:" + (danger ? "var(--color-danger)" : "var(--color-ink-1)") + ";";
      b.addEventListener("mouseenter", function(){ b.style.background = "var(--color-fill)"; });
      b.addEventListener("mouseleave", function(){ b.style.background = "transparent"; });
      b.addEventListener("click", function(e){
        e.stopPropagation();
        var c = convMenuCtx; closeConvMenu();
        if(c){ fn(c.id); }
      });
      convMenuEl.appendChild(b);
    }
    mkItem("改名", false, renameConv);
    mkItem("删除", true, deleteConv);
    document.body.appendChild(convMenuEl);
    return convMenuEl;
  }
  function openConvMenu(conv, anchor, suppressClick){
    if(!conv || conv.kind !== "side"){ return; }
    if(convMenuEl && convMenuEl.style.display !== "none" && convMenuCtx === conv){ return; }
    var menu = buildConvMenu();
    convMenuCtx = conv;
    convMenuJustOpened = !!suppressClick;
    menu.style.display = "block";
    var r = anchor.getBoundingClientRect();
    var vw = window.innerWidth, vh = window.innerHeight;
    var left = Math.max(12, Math.min(r.left, vw - 150 - 12));
    var top = r.bottom + 6;
    if(top + 100 > vh - 12){ top = Math.max(12, r.top - 106); }
    menu.style.left = left + "px"; menu.style.top = top + "px";
    if(navigator.vibrate){ try { navigator.vibrate(8); } catch(e){} }
  }
  function closeConvMenu(){ convMenuCtx = null; convMenuJustOpened = false; if(convMenuEl){ convMenuEl.style.display = "none"; } }
  document.addEventListener("click", function(e){
    if(convMenuEl && convMenuEl.style.display !== "none" && !convMenuEl.contains(e.target)){ closeConvMenu(); }
  });
  document.addEventListener("keydown", function(e){ if(e.key === "Escape"){ closeConvMenu(); } });
  document.addEventListener("pointerup", function(){ if(convLpTimer){ clearTimeout(convLpTimer); convLpTimer = null; } });
  document.addEventListener("pointercancel", function(){ if(convLpTimer){ clearTimeout(convLpTimer); convLpTimer = null; } });
  document.addEventListener("pointermove", function(e){
    if(convLpTimer && (Math.abs(e.clientX - convLpX) > 10 || Math.abs(e.clientY - convLpY) > 10)){ clearTimeout(convLpTimer); convLpTimer = null; }
  });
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
    btn.addEventListener("click", function(){
      if(convMenuJustOpened){ convMenuJustOpened = false; return; } /* 长按刚开过菜单：吞掉这一次点击，不切对话 */
      switchConv(conv.id);
    });
    if(conv.kind === "side"){
      btn.setAttribute("aria-haspopup", "menu");
      btn.addEventListener("contextmenu", function(e){ e.preventDefault(); openConvMenu(conv, btn, false); });
      btn.addEventListener("pointerdown", function(e){
        if(e.pointerType === "mouse"){ return; } /* 桌面右键已走 contextmenu，长按只给触屏 / 触控笔 */
        convLpConv = conv; convLpX = e.clientX; convLpY = e.clientY;
        if(convLpTimer){ clearTimeout(convLpTimer); }
        convLpTimer = setTimeout(function(){
          convLpTimer = null;
          if(convLpConv && convById(convLpConv.id) && document.body.contains(btn)){ openConvMenu(convLpConv, btn, true); }
        }, 480);
      });
    }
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
    x9Post("activity", text); /* X9：动态同步后端（失败静默 toast「仅本机保存」） */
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
  /* ---------- X9：动态 / 点子 / 资源库后端同步胶水（后端泳道 B 建 /api/tomorrow/x9，返回 {activities,ideas,library}；
     本机数据仍是主体照常显示，后端数据是增强：合并去重按 updatedAt；新增条目 POST，资源库删除走真实 DELETE 后端） ---------- */
  var X9 = { activities: [], ideas: [], library: [] };
  var x9Fetching = null;
  var x9LibraryError = false;
  var x9PendingLibrary = {};
  function x9Time(it){
    if(it && it.updatedAt){ var u = Date.parse(String(it.updatedAt)); if(Number.isFinite(u)){ return u; } }
    if(it && it.at){ var a = Date.parse(String(it.at)); if(Number.isFinite(a)){ return a; } }
    if(it && typeof it.t === "number"){ return it.t; }
    if(it && it.t){ var t2 = Date.parse(String(it.t)); if(Number.isFinite(t2)){ return t2; } }
    return 0;
  }
  function x9Text(it){ return String(it && (it.text || it.title || it.d) || "").trim(); }
  function x9Post(kind, text){
    if(!apiOn() || !text){ return Promise.resolve({ ok:false, status:0, data:{ code:"offline" } }); }
    return TomorrowAPI.post("/api/tomorrow/x9", { kind: kind, text: text }, true).then(function(r){
      return r || { ok:false, status:0, data:{} };
    }, function(){ return { ok:false, status:0, data:{} }; });
  }
  function x9Fetch(){
    if(!apiOn()){ return Promise.resolve(false); }
    if(x9Fetching){ return x9Fetching; }
    x9Fetching = TomorrowAPI.get("/api/tomorrow/x9").then(function(d){
      x9Fetching = null;
      if(!d || typeof d !== "object" || Array.isArray(d)
        || !Array.isArray(d.activities) || !Array.isArray(d.ideas) || !Array.isArray(d.library)){
        /* 严格读：读失败/形状不对时保留旧数据并亮可重试提示，不静默当空、不覆盖本机收藏。 */
        x9LibraryError = true; renderLibrary(); return false;
      }
      x9LibraryError = false;
      X9.activities = d.activities;
      X9.ideas = d.ideas;
      X9.library = d.library;
      renderActivity(); renderIdeas(); renderLibrary();
      return true;
    }, function(){ x9Fetching = null; x9LibraryError = true; renderLibrary(); return false; });
    return x9Fetching;
  }
  function relTime(t){
    var d = Date.now() - (t || 0);
    if(d < 60000){ return "刚刚"; }
    if(d < 3600000){ return Math.floor(d / 60000) + " 分钟前"; }
    if(d < 86400000){ return Math.floor(d / 3600000) + " 小时前"; }
    var dt = new Date(t);
    return (dt.getMonth() + 1) + " 月 " + dt.getDate() + " 日";
  }
  /* ---------- 动态 = AI 资讯流（2026-12-01 形态改造）：帖子来自真实 RSS，可按「版块说明」prompt 定制 ---------- */
  var feedCache = null;
  function feedGet(force){
    if(!apiOn()){ return Promise.resolve(null); }
    if(feedCache && !force && (Date.now() - feedCache.at) < 60000){ return Promise.resolve(feedCache.data); }
    return TomorrowAPI.get("/api/tomorrow/x9/feed").then(function(d){
      if(d){ feedCache = { data: d, at: Date.now() }; }
      return d;
    });
  }
  /* RSS 描述常带 HTML（<a href=...>查看全文</a>）甚至实体编码过的标签：先解实体、剥标签，再当纯文本渲染，
     不让用户看到 &lt;a href=...&gt; 这种代码。只做文本清洗，渲染仍走 textContent，不引入 XSS 面。 */
  function feedCleanText(value){
    var text = String(value == null ? "" : value);
    for(var i = 0; i < 2; i++){
      var decoded = text.replace(/&#(\d+);/g, function(m, n){ return String.fromCharCode(+n); })
        .replace(/&#x([0-9a-fA-F]+);/g, function(m, n){ return String.fromCharCode(parseInt(n, 16)); })
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&");
      if(decoded === text){ break; }
      text = decoded;
    }
    text = text.replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<\/(p|div|li)>/gi, " ")
      .replace(/<[^>]*>/g, " ");
    return text.replace(/\s+/g, " ").trim();
  }
  function feedRelTime(ts){
    if(!ts){ return ""; }
    var d = Date.now() - ts;
    if(d < 60000){ return "刚刚"; }
    if(d < 3600000){ return Math.floor(d / 60000) + "分钟前"; }
    if(d < 86400000){ return Math.floor(d / 3600000) + "小时前"; }
    var dt = new Date(ts); return (dt.getMonth() + 1) + "月" + dt.getDate() + "日";
  }
  /* R7.1/D7：动态标签诚实 —— 默认通用 AI 资讯只写「AI 资讯 · 可改主题」；只有用户自定义主题生效时
     才显示「按你写的主题筛的资讯 · 当前：X」，并同步全景能力列表 desc 与动态页顶部说明。 */
  var FEED_META = null;
  function feedIsCustom(d){ return !!(d && d.customPrompt === true && d.topic && String(d.topic).trim()); }
  function feedTopicLabel(d){
    if(feedIsCustom(d)) return "当前主题：" + String(d.topic).trim() + "（按你写的版块说明筛出）";
    return "AI 资讯（默认版块）· 可在「版块说明」里改主题";
  }
  function applyFeedCapabilityMeta(d){
    FEED_META = d || null;
    var custom = feedIsCustom(d);
    for(var i=0;i<CAPABILITIES.length;i++){
      if(CAPABILITIES[i] && CAPABILITIES[i].name === "动态"){
        CAPABILITIES[i].desc = custom ? ("按你写的主题筛的资讯 · 当前：" + String(d.topic).trim()) : "AI 资讯 · 可在版块说明里改主题";
        break;
      }
    }
    if(typeof renderCapabilities === "function"){ try { renderCapabilities(); } catch(e){} }
    return feedTopicLabel(d);
  }
  function renderActivity(){
    var box = $("#activityList"); if(!box){ return; }
    box.innerHTML = '<div class="card"><p class="empty-note">正在看今天的资讯…</p></div>';
    /* 动态页数据源 = x9/feed（真实 RSS 资讯流，server/tomorrow/x9Feed.js 抓取）
       此前误用 feedGet（明天卡片 feed）→ 永远 posts=0，页面显示「抓不到」 */
    TomorrowAPI.get("/api/tomorrow/x9/feed").then(function(d){
      box.innerHTML = "";
      if(!apiOn()){
        box.innerHTML = '<div class="card"><p class="empty-note">动态需要连上服务端才能抓真实资讯。现在是离线模式。</p></div>';
        return;
      }
      if(!d || d.ok === false){
        /* 红线：抓取失败如实显示，不拿假资讯充数 */
        box.innerHTML = '<div class="card"><p class="empty-note">资讯暂时抓不到（' + esc((d && d.message) || "网络异常") + '）。一会儿再刷新，或者点右上角改版块说明。</p></div>';
        return;
      }
      var feedTopicNote = applyFeedCapabilityMeta(d);

      var posts = Array.isArray(d.posts) ? d.posts : [];
      if(!posts.length){
        box.innerHTML = '<div class="card"><p class="empty-note">这个版块还没有帖子。点右上角「版块说明」写下你想看什么，我会按它去筛。</p></div>';
        return;
      }
      var topicCard = document.createElement("div");
      topicCard.className = "card";
      topicCard.style.cssText = "margin-bottom:10px;padding:8px 12px";
      topicCard.textContent = feedTopicNote;
      box.appendChild(topicCard);
      posts.forEach(function(p){
        var card = document.createElement("div");
        card.className = "card";
        card.style.cssText = "margin-bottom:10px";
        var head = document.createElement("div");
        head.style.cssText = "display:flex;align-items:flex-start;gap:10px";
        var ic = document.createElement("span");
        ic.textContent = p.icon || "📰"; ic.style.cssText = "font-size:20px;line-height:1.2";
        var mid = document.createElement("div");
        mid.style.cssText = "flex:1;min-width:0";
        var h = document.createElement("h3");
        h.textContent = feedCleanText(p.title); h.style.cssText = "font-size:15px;margin:0 0 4px";
        var sub = document.createElement("p");
        sub.textContent = feedCleanText(p.desc); sub.style.cssText = "font-size:13px;color:var(--color-ink-2);margin:0 0 6px;line-height:1.5";
        var meta = document.createElement("p");
        meta.textContent = (p.source || "") + " · " + feedRelTime(p.publishedAt);
        meta.style.cssText = "font-size:11px;color:var(--color-ink-3);margin:0";
        mid.appendChild(h); mid.appendChild(sub); mid.appendChild(meta);
        head.appendChild(ic); head.appendChild(mid);
        card.appendChild(head);
        if(p.image){
          var img = document.createElement("img");
          img.src = p.image; img.alt = ""; img.loading = "lazy";
          img.style.cssText = "width:100%;max-height:180px;object-fit:cover;border-radius:10px;margin-top:8px";
          img.addEventListener("error", function(){ img.remove(); });
          card.appendChild(img);
        }
        var acts = document.createElement("div");
        acts.style.cssText = "display:flex;gap:14px;margin-top:8px;font-size:12px;color:var(--color-ink-3)";
        var like = document.createElement("button");
        like.type = "button"; like.className = "btn btn-quiet"; like.textContent = "♡ 收藏";
        like.style.cssText = "font-size:12px;padding:2px 8px";
        like.addEventListener("click", function(){
          var cleanDesc = feedCleanText(p.desc);
          addToLibrary("news", feedCleanText(p.title) + (cleanDesc ? " —— " + cleanDesc : ""));
          showToast("收进资源库了");
        });
        var open = document.createElement("button");
        open.type = "button"; open.className = "btn btn-quiet"; open.textContent = "原文";
        open.style.cssText = "font-size:12px;padding:2px 8px";
        open.addEventListener("click", function(){
          if(p.link){ window.open(p.link, "_blank", "noopener"); }
          else { showToast("这条没有带原文链接"); }
        });
        acts.appendChild(like); acts.appendChild(open);
        card.appendChild(acts);
        box.appendChild(card);
      });
    });
  }
  /* ---------- 动态版块说明（prompt 定制弹窗）---------- */
  function openFeedPrompt(){
    if(!apiOn()){ showToast("离线模式：版块说明需要连上服务端"); return; }
    feedGet(false).then(function(d){
      var cur = (d && d.prompt) || "为我打造一个关于 AI 每日新闻资讯的动态版块。保持内容简洁直接。确保可快速浏览。尽量避免点击诱饵。";
      var mask = document.createElement("div");
      mask.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px";
      var modal = document.createElement("div");
      modal.className = "card";
      modal.style.cssText = "width:100%;max-width:420px;background:#fff;padding:18px";
      modal.innerHTML = '<h3 style="margin:0 0 6px;font-size:17px">动态版块说明</h3>'
        + '<p style="font-size:13px;color:#666;margin:0 0 10px;line-height:1.5">你的动态版块由下面这段指示提供支持。你对此做的任何编辑，都会应用到今后的动态帖子。</p>';
      var ta = document.createElement("textarea");
      ta.value = cur; ta.rows = 6;
      ta.style.cssText = "width:100%;box-sizing:border-box;font-size:13px;line-height:1.6;padding:10px;border:1px solid #d9d9e0;border-radius:10px;resize:vertical";
      modal.appendChild(ta);
      var row = document.createElement("div");
      row.style.cssText = "display:flex;gap:10px;margin-top:14px";
      var cancel = document.createElement("button");
      cancel.type = "button"; cancel.className = "btn btn-quiet"; cancel.textContent = "取消"; cancel.style.flex = "1";
      var save = document.createElement("button");
      save.type = "button"; save.className = "btn btn-primary"; save.textContent = "保存"; save.style.flex = "1";
      cancel.addEventListener("click", function(){ mask.remove(); });
      save.addEventListener("click", function(){
        var text = (ta.value || "").trim();
        if(!text){ showToast("指示不能为空"); return; }
        TomorrowAPI.post("/api/tomorrow/x9/feed", { prompt: text }).then(function(r){
          mask.remove();
          if(r && r.ok){
            feedCache = null;
        showToast("版块说明已保存，下次按新主题筛");
            renderActivity();
          } else { showToast("没保存上，稍后再试"); }
        });
      });
      row.appendChild(cancel); row.appendChild(save);
      modal.appendChild(row);
      mask.appendChild(modal);
      mask.addEventListener("click", function(e){ if(e.target === mask){ mask.remove(); } });
      document.body.appendChild(mask);
    });
  }

  /* ---------- 云端守护（24 小时电脑 · 云端守护状态面：状态只读真实来源，没接云端就如实未连接；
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
        (status ? (online ? "云端运行中" : "还没连上云端") : "还没连上云端") + '</span>' +
      '<span class="guard-sub">24 小时守护 · ' + (status ? "知道了" : "暂时读不到") + '</span></div>' +
      (status
        ? srow("连接状态", online ? "云端在替你盯着" : "云端还没接上", online ? "" : "等云端接上后，这里会变成实时状态。") +
          srow("云端电脑", online ? "已经接上云端电脑" : "还没有云端电脑", "没接上也不影响你用手机里的这些功能。") +
          srow("上次活跃", hbLabel, hb ? "" : "还没有活动记录。") +
          srow("它管的范围", (Array.isArray(status.scope) && status.scope.length) ? status.scope.join(" / ") : "还没定", "")
        : srow("连接状态", "还没连上云端", "等云端接上后，这里会显示真实状态。") +
          srow("云端电脑", "还没有云端电脑", "") +
          srow("上次活跃", "暂时没有记录", "")) +
      srow("本地最近动态", lastLocal ? (lastLocal.text + "（" + relTime(lastLocal.t) + "）") : "暂无", "这台设备上真实发生过的事，和下面的记录同一条。") +
      '<p class="small" style="margin-top:10px">你现在用的判断、任务和简报都跑在本机这边；云端 24 小时守护接进来之后，不用打开页面它也会持续替你看着，状态会在这里变成真实的心跳。</p>';
    /* 守护范围底部回执：端点声明的范围 + 已定偏好实时算，没定就如实说没定 */
    var gp = $("#guardScopePrefs");
    if(gp){
      var on = PREF_DEFS.filter(function(d){ return S.prefs[d.key]; });
      var scopeLine = status
        ? "<b>它管的范围</b>：" + esc((Array.isArray(status.scope) && status.scope.length) ? status.scope.join(" / ") : "还没定") + "。"
        : "<b>云端还没接上</b>：下面只显示你在本机定下的偏好。";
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
      ln.textContent = "下面是它替你做过的事。";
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
        ? "它还没替你做过什么；等有任务、记忆、反馈或收藏产生，这里才会有记录。"
        : "云端还没接上，本机也还没有记录。等有任务、记忆、反馈或收藏产生，这里会出现在这。") + '</p></div>';
      return;
    }
    var note = document.createElement("p");
    note.className = "guard-note";
    note.textContent = status
      ? "云端那边还没有记录；下面是这台设备上真实发生过的事。"
      : "云端还没接上；下面是这台设备上真实发生过的事。";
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
  /* ---------- 点子 = AI 能力提案「我可以为你做的事」（2026-12-01 形态改造）：LLM 按真实状态生成分组 ---------- */
  function renderIdeas(){
    var box = $("#ideaList"); if(!box){ return; }
    box.innerHTML = '<div class="card"><p class="empty-note">正在按你的记忆和任务想点子…（模型生成，通常十几秒，慢一点别急）</p></div>';
    if(!apiOn()){
      box.innerHTML = '<div class="card"><p class="empty-note">点子需要连上服务端（按你的真实记忆和任务生成）。现在是离线模式。</p></div>';
      return;
    }
    TomorrowAPI.get("/api/tomorrow/x9/ideas").then(function(d){
      box.innerHTML = "";
      if(!d || d.ok === false){
        box.innerHTML = '<div class="card"><p class="empty-note">暂时想不出有依据的点子（' + esc((d && d.message) || "模型未可用") + '）。等我多了解你一点再来。</p></div>';
        return;
      }
      var groups = Array.isArray(d.groups) ? d.groups : [];
      if(!groups.length){
        box.innerHTML = '<div class="card"><p class="empty-note">暂时没有有依据的点子。你多聊几句、多记两件事，我会有具体的「我可以帮你做」放这里。</p></div>';
        return;
      }
      groups.forEach(function(g){
        var head = document.createElement("h3");
        head.className = "tier-lab"; head.textContent = g.name;
        box.appendChild(head);
        (g.ideas || []).forEach(function(it){
          var card = document.createElement("div");
          card.className = "card";
          card.style.cssText = "margin-bottom:10px";
          card.innerHTML = '<div style="display:flex;align-items:flex-start;gap:10px">'
            + '<span style="font-size:18px;line-height:1.2">💡</span>'
            + '<div style="flex:1;min-width:0">'
            + '<h3 style="font-size:15px;margin:0 0 4px"></h3>'
            + '<p style="font-size:13px;color:var(--color-ink-2);margin:0;line-height:1.55"></p>'
            + '</div></div>';
          $("h3", card).textContent = it.title || "";
          $("p", card).textContent = it.promise || "";
          box.appendChild(card);
        });
      });
    });
  }

  /* ---------- 资源库（收藏落盘 + 渲染；含生成的可视化页入口） ---------- */
  function addToLibrary(kind, text){
    text = (text || "").trim(); if(!text){ return; }
    if(!Array.isArray(S.library)){ S.library = []; }
    var item = { id:"lib-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 999), kind:kind, text:text.slice(0, 300), at:Date.now() };
    S.library.unshift(item);
    save();
    logActivity("资源库 · 收藏了一条" + (kind === "card" ? "卡片" : "消息"));
    /* X9：资源库同步后端。记下服务端返回的 x9 id，删除时据此真正删后端记录（不再只删本机）。 */
    if(apiOn()){
      var syncing = x9Post("library", text).then(function(r){
        var saved = r && r.ok && r.data && r.data.item;
        if(!saved || !saved.id){ return null; }
        item.x9Id = String(saved.id);
        if(!Array.isArray(X9.library)){ X9.library = []; }
        if(!X9.library.some(function(x){ return x && x.id === item.x9Id; })){ X9.library.push(saved); }
        save();
        return saved;
      });
      x9PendingLibrary[item.id] = syncing;
      syncing.then(function(){ delete x9PendingLibrary[item.id]; }, function(){ delete x9PendingLibrary[item.id]; });
    }
  }
  /* 本机条目对应的远端 x9 id：只认显式绑定——addToLibrary 拿到服务端回包后写入的 x9Id。
     旧条目没有 x9Id 就返回 []，绝不按同文案/时间窗猜测远端记录（猜错会误删别人的收藏）。
     同一 remote 只认第一条显式绑定它的本机条目，避免一条远端被多条本地共用/重复删。 */
  function x9LocalRemoteIds(it){
    if(!it || !it.x9Id){ return []; }
    var id = String(it.x9Id);
    var owner = null;
    (S.library || []).some(function(x){
      if(x && x.x9Id && String(x.x9Id) === id){ owner = x; return true; }
      return false;
    });
    if(!owner){ return [id]; }
    var same = owner === it || (it && it.id && owner.id === it.id);
    return same ? [id] : [];
  }
  /* 逐条调 DELETE /api/tomorrow/x9?kind=library&id=…；2xx 或 404（服务端已不存在）算删成功，
     网络/5xx/其它非 2xx 一律 ok:false（调用方保留本地条目并提示，绝不假装删掉）。 */
  function x9DeleteLibraryIds(ids){
    var list = (Array.isArray(ids) ? ids : []).filter(Boolean);
    var removed = [];
    var chain = Promise.resolve();
    list.forEach(function(id){
      chain = chain.then(function(){
        return TomorrowAPI.delResult("/api/tomorrow/x9?kind=library&id=" + encodeURIComponent(id)).then(function(r){
          if(r && (r.ok === true || r.status === 404)){ removed.push(String(id)); return; }
          throw new Error((r && r.data && r.data.message) || "删除失败");
        });
      });
    });
    return chain.then(function(){ return { ok:true, removed:removed }; }, function(){ return { ok:false, removed:removed }; });
  }
  function x9RemoveLocalLibrary(it){
    S.library = (S.library || []).filter(function(x){ return x.id !== it.id; });
    save();
  }
  function x9LibraryDeleteFailed(btn){
    if(btn){ btn.disabled = false; }
    showToast("没删成：资源库同步失败，稍后再试");
  }
  function x9DeleteLocalItem(it, btn){
    if(btn){ btn.disabled = true; }
    /* 刚收藏还没回包就被点删除：等那次 POST 落定（拿到 x9Id 或确认失败）再决定能否删远端，避免 POST 晚到造成“刷新复活”。 */
    var pending = x9PendingLibrary[it.id];
    Promise.resolve(pending || null).then(function(){
      var ids = apiOn() ? x9LocalRemoteIds(it) : [];
      if(!ids.length){
        /* 无法证明它对应哪条云端记录（旧条目没有 x9Id，或同一 remote 已归另一条本机条目）：
           只删本机副本，不猜、不调 DELETE；云端若有同名收藏会在列表里单独列出，用户可再点删除。 */
        x9RemoveLocalLibrary(it);
        renderLibrary();
        showToast(apiOn() ? "已从本机删除；云端若有同名收藏会单独列出，可再点删除" : "已从资源库删除");
        return;
      }
      /* 有显式 x9Id：只删除自己明确绑定的那一条远端记录。 */
      return x9DeleteLibraryIds(ids).then(function(res){
        if(!res.ok){ x9LibraryDeleteFailed(btn); return; }
        X9.library = (X9.library || []).filter(function(r){ return !(r && res.removed.indexOf(String(r.id)) >= 0); });
        x9RemoveLocalLibrary(it);
        renderLibrary();
        showToast("已从资源库删除");
      });
    }).catch(function(){ x9LibraryDeleteFailed(btn); });
  }
  function x9DeleteRemoteItem(it, btn){
    if(btn){ btn.disabled = true; }
    x9DeleteLibraryIds([it.remoteId]).then(function(res){
      if(!res.ok){ x9LibraryDeleteFailed(btn); return; }
      X9.library = (X9.library || []).filter(function(r){ return !(r && String(r.id) === String(it.remoteId)); });
      renderLibrary();
      showToast("已从资源库删除");
    }, function(){ x9LibraryDeleteFailed(btn); });
  }
  function x9LibraryCard(kind, text, at, onDelete){
    var card = document.createElement("div");
    card.className = "card lib-card";
    card.innerHTML = '<div class="lib-top"><span class="tag tag-brief"></span><span class="lib-tm"></span></div><p class="lib-tx"></p><div class="lib-act"><button class="btn btn-quiet" type="button">删除</button></div>';
    $(".tag", card).textContent = kind === "card" ? "卡片" : "消息";
    $(".lib-tm", card).textContent = relTime(at);
    $(".lib-tx", card).textContent = text;
    $("button", card).addEventListener("click", function(){ onDelete(this); });
    return card;
  }
  function renderLibrary(){
    var box = $("#libraryList"); if(!box){ return; }
    box.innerHTML = "";
    var syncNote = null;
    if(x9LibraryError && apiOn()){
      syncNote = document.createElement("p");
      syncNote.className = "small lib-sync-note";
      syncNote.setAttribute("role", "status");
      syncNote.textContent = "资源库同步没读全，暂时只显示这台设备上的收藏。";
      var syncRetry = document.createElement("button");
      syncRetry.type = "button"; syncRetry.className = "btn btn-ghost"; syncRetry.id = "libSyncRetry"; syncRetry.textContent = "重试";
      syncRetry.addEventListener("click", function(){ syncRetry.disabled = true; x9Fetch(); });
      syncNote.appendChild(syncRetry);
      box.appendChild(syncNote);
    }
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
    /* X9：后端收藏是增强——claimed 只认显式 x9Id（同一 remote 只由第一条本地绑定认领），
       不做同文案/时间窗模糊占位：无 x9Id 的旧本机条目与云端记录各自独立显示、分别可删。
       远端条目也带「删除」按钮：删的是后端真实记录，刷新后不会复活。 */
    var claimed = {};
    (S.library || []).forEach(function(x){ x9LocalRemoteIds(x).forEach(function(id){ claimed[id] = true; }); });
    var remoteLib = (X9.library || []).map(function(it){ return { remoteId: it && it.id ? String(it.id) : "", kind: (it && it.kind) === "card" ? "card" : "msg", text:x9Text(it).slice(0, 300), at:x9Time(it) }; })
      .filter(function(it){ return !!it.text && !!it.remoteId && !claimed[it.remoteId]; });
    if(!S.library.length && !remoteLib.length){
      if(syncNote){ return; }
      var emp = document.createElement("div");
      emp.className = "card";
      emp.innerHTML = '<p class="empty-note">还没有收藏。在对话里长按一条消息选「收藏」，或在今日页的卡片上点「收藏」，就会存到这里。</p>';
      box.appendChild(emp);
      return;
    }
    (S.library || []).forEach(function(it){
      box.appendChild(x9LibraryCard(it.kind, it.text, it.at, function(btn){ x9DeleteLocalItem(it, btn); }));
    });
    remoteLib.forEach(function(it){
      box.appendChild(x9LibraryCard(it.kind, it.text, it.at, function(btn){ x9DeleteRemoteItem(it, btn); }));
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
    return "全部都推 vs 按你情况给";
  }
  var VIZ_ICON = {
    brief:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.5h7l4 4V20a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"/><path d="M14 3.5V8h4.5"/><path d="M9 12.5h6M9 16h4"/></svg>',
    report:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V11M10 20V4M16 20v-6M22 20H2"/></svg>',
    compare:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v18M6.5 7.5 3 14h7L6.5 7.5ZM17.5 7.5 14 14h7l-3.5-6.5Z"/></svg>'
  };
  var VIZ_ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  function vizMiniStats(kind){
    if(kind === "brief"){
      return [ { v:S.cards.length, k:"今天的卡片" },
        { v:S.tasks.filter(function(t){ return t.disp && t.disp.key === "pending"; }).length, k:"待处置任务" },
        { v:S.ref.schedule.length, k:"今日日程" } ];
    }
    if(kind === "report"){
      return [ { v:S.tasks.length, k:"任务" },
        { v:S.tasks.filter(function(t){ return t.disp && t.disp.key === "done"; }).length, k:"已完成" },
        { v:(S.activity ? S.activity.length : 0), k:"最近动态" } ];
    }
    var nowN = S.cards.filter(function(c){ return c.decision === "now" || c.decision === "reform"; }).length;
    var held = S.cards.filter(function(c){ return c.decision === "later" || c.decision === "drop"; }).length;
    return [ { v:S.cards.length, k:"卡片" }, { v:nowN, k:"现在给" }, { v:held, k:"没打扰" } ];
  }
  function vizPreview(kind){
    if(kind === "brief"){ return "把今天该给你的、要办的、日程，收在一页里。"; }
    if(kind === "report"){ return "任务进展、最近动静、记忆和反馈，一页看完。"; }
    return "同一批卡片，全部推给你 vs 按你的情况给，差多少一眼看到。";
  }
  function createVizPage(kind, extra){
    // extra：{title, preview, url, source} —— 真实对话产出的内容（不再只有模板页）
    extra = extra || {};
    var page = { id:"viz-" + Date.now().toString(36), kind:kind, title:extra.title || vizTitle(kind), at:Date.now(),
      preview: extra.preview || "", url: extra.url || "", source: extra.source || "" };
    S.vizPages.unshift(page);
    if(S.vizPages.length > 20){ S.vizPages.length = 20; }
    save();
    logActivity("可视化 · 生成了一张「" + VIZ_KIND[kind].label + "」页");
    return page;
  }
  /* 六缺件结构化提问卡（对齐 today 的问卷式选择卡）：
     问题 + 选项按钮（点选即答）+ 进度 1/N。
     点选项 → 把答案带进输入框（可编辑）→ 用户按回车发送。
     这解决"打字追问"的体验差距：today 是点选，我们之前是打字。 */
  function renderClarifyAsks(data, bubble){
    var asks = (data && Array.isArray(data.asks)) ? data.asks : [];
    if(!asks.length){ return; }
    var host = (bubble && bubble.wrap) ? bubble.wrap.parentNode : document.getElementById("chatBody");
    if(!host){ return; }
    if(document.getElementById("clarifyCard")){ var old = document.getElementById("clarifyCard"); if(old.parentNode) old.parentNode.removeChild(old); }
    var card = document.createElement("div");
    card.id = "clarifyCard";
    card.className = "clarify-card";
    var html = '<div class="cc-head"><span class="cc-icon">?</span>先问' + asks.length + '件事，答完我就动手</div>';
    asks.forEach(function(ask, idx){
      var q = String(ask.question || "");
      var opts = Array.isArray(ask.options) ? ask.options : [];
      html += '<div class="cc-q"><b>' + (idx + 1) + '.</b> ' + esc(q) + '</div>';
      if(opts.length){
        html += '<div class="cc-opts">' + opts.map(function(o){
          var label = String(o.label || o.id || o.value || "");
          return '<button class="cc-opt" type="button" data-ans="' + esc(label) + '">' + esc(label) + '</button>';
        }).join("") + '</div>';
      } else {
        html += '<div class="cc-free">直接说就行（打字发我）</div>';
      }
    });
    html += '<div class="cc-foot"><span class="cc-progress">进度 1/' + asks.length + '</span><span class="cc-tip">点选项即可，也可自己打字补充</span></div>';
    card.innerHTML = html;
    // 点选项 → 填入输入框
    card.querySelectorAll(".cc-opt").forEach(function(btn){
      btn.addEventListener("click", function(){
        var ans = btn.getAttribute("data-ans") || "";
        var input = document.getElementById("composerInput");
        if(input){
          input.value = (input.value ? input.value.replace(/\s+$/,'') + "，" : "") + ans;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.focus();
        }
        btn.classList.add("on");
        card.querySelectorAll(".cc-opt").forEach(function(x){ if(x !== btn) x.classList.remove("on"); });
      });
    });
    bubble.wrap.appendChild(card);
    scrollDrawer();
    logActivity("追问 · 结构化提问卡");
  }
  function appendVizCard(page){
    var card = document.createElement("div");
    card.className = "viz-card viz-card--" + page.kind;
    card.innerHTML = '<div class="viz-top"><span class="viz-badge">' + VIZ_KIND[page.kind].label + '</span><span class="viz-tm">刚刚生成</span></div>' +
      '<div class="viz-card-main"><span class="viz-ic" aria-hidden="true">' + VIZ_ICON[page.kind] + '</span>' +
      '<div style="flex:1;min-width:0"><h3></h3><p class="viz-prev"></p></div></div>' +
      '<div class="viz-mini"></div>' +
      (page.url
        ? '<a class="viz-open" href="' + page.url + '" target="_blank" rel="noreferrer">打开完整页' + VIZ_ARROW + '</a>'
        : '<button class="viz-open" type="button" data-vizopen="' + page.id + '">打开完整页' + VIZ_ARROW + '</button>');
    $("h3", card).textContent = page.title;
    $(".viz-prev", card).textContent = (page.preview ? page.preview : vizPreview(page.kind));
    var mini = $(".viz-mini", card);
    vizMiniStats(page.kind).forEach(function(s){
      var d = document.createElement("div"); d.className = "m";
      var b = document.createElement("b"); b.textContent = s.v;
      var sp = document.createElement("span"); sp.textContent = s.k;
      d.appendChild(b); d.appendChild(sp); mini.appendChild(d);
    });
    chatBody.appendChild(card);
    scrollDrawer();
  }
  function handleVizRequest(text){
    var kind = "brief";
    if(/对比/.test(text)){ kind = "compare"; }
    else if(/汇报|报告|进展/.test(text)){ kind = "report"; } /* ⑩ 统一后自由文本的汇报/报告走服务端文档链路；此分支保留给直接调用/chip */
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
  /* O20：导出 / 分享——把当前可视化内容包成独立 HTML（简单内联样式），新窗口打开；
      navigator.share 可用且支持 files 时顺带发起系统分享，失败一律静默 */
  function vizExportHtml(){
    var page = S.vizPages.filter(function(p){ return p.id === currentVizId; })[0];
    var title = page ? page.title : "Tomorrow 可视化页";
    var bodyEl = $("#vizBody");
    var content = bodyEl ? bodyEl.innerHTML : "";
    var css = 'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;background:#eef2f8;color:#1c1c1e;margin:0;padding:24px 16px}' +
      '.wrap{max-width:720px;margin:0 auto}h1{font-size:20px;margin:0 0 14px;font-weight:700;letter-spacing:-.02em}' +
      '.viz-page{display:flex;flex-direction:column;gap:14px}' +
      '.viz-hero{border-radius:24px;padding:22px;color:#fff;background:linear-gradient(135deg,#0A6FE8 0%,#2E9BFF 54%,#63C0FF 100%)}' +
      '.vh-kicker{display:inline-block;font-size:11px;font-weight:650;letter-spacing:.06em;background:rgba(255,255,255,.2);border:1px solid rgba(255,255,255,.28);border-radius:999px;padding:4px 11px}' +
      '.viz-hero h2{font-size:25px;font-weight:700;letter-spacing:-.02em;line-height:1.28;margin:10px 0 6px}' +
      '.vh-sub{font-size:13.5px;line-height:1.55;color:rgba(255,255,255,.92);margin:0}' +
      '.vh-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:12px}' +
      '.vh-chip{font-size:11px;font-weight:600;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.26);border-radius:999px;padding:3px 10px}' +
      '.tag{display:inline-block;font-size:10.5px;padding:1px 8px;border-radius:999px;background:#e8f4ff;color:#005cb3;margin:0}' +
      '.tag-ok{background:#f0fdf4;color:#15803d}.tag-fail{background:#fef3f2;color:#b42318}.tag-later{background:#f5f5f7;color:#6e6e73}' +
      '.tag-now{background:#e8f4ff;color:#005cb3}.tag-run{background:#fff4e5;color:#92400e}.tag-mute{background:#f5f5f7;color:#6e6e73}' +
      '.viz-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}' +
      '.viz-stat{position:relative;background:#fff;border-radius:18px;padding:14px 15px;box-shadow:0 1px 3px rgba(16,24,40,.06)}' +
      '.viz-stat .st-ic{width:30px;height:30px;border-radius:10px;display:grid;place-items:center;background:rgba(0,113,227,.1);color:#0060C9;margin-bottom:8px}' +
      '.viz-stat .st-ic svg{width:17px;height:17px}.viz-stat svg{width:17px;height:17px}' +
      '.viz-stat b{display:block;font-size:27px;font-weight:750;letter-spacing:-.03em;line-height:1.1}' +
      '.viz-stat span{display:block;font-size:12px;color:#6e6e73;margin-top:3px}' +
      '.viz-stat .st-bar{height:5px;border-radius:999px;background:rgba(0,113,227,.1);margin-top:10px;overflow:hidden}' +
      '.viz-stat .st-bar i{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,#0071E3,#66C2FF);min-width:3px}' +
      '.viz-sec-title{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:650;color:#1c1c1e;margin:4px 2px 0}' +
      '.viz-sec-title::before{content:"";width:4px;height:15px;border-radius:2px;background:linear-gradient(180deg,#0071E3,#66C2FF)}' +
      '.viz-sec-title .n{margin-left:auto;font-weight:500;font-size:12px;color:#98989f}' +
      '.viz-panel{border-radius:20px;background:#fff;box-shadow:0 2px 8px rgba(16,24,40,.05);padding:4px 16px 8px}' +
      '.viz-quote-mark{font-size:30px;line-height:1;color:rgba(0,113,227,.3);font-weight:700;display:block;margin-bottom:2px}' +
      '.viz-para{font-size:15.5px;line-height:1.72;margin:0;color:#1c1c1e}' +
      '.viz-tl-row{display:flex;gap:10px;align-items:center;padding:12px 0;border-top:1px solid rgba(60,60,67,.1);flex-wrap:wrap}' +
      '.viz-tl-row:first-child{border-top:none;padding-top:4px}' +
      '.viz-tl-dot{width:9px;height:9px;border-radius:50%;background:#0071E3;box-shadow:0 0 0 4px rgba(0,113,227,.1);flex:none}' +
      '.viz-tl-t{font-size:11.5px;font-weight:700;color:#0060C9;background:rgba(0,113,227,.09);border-radius:8px;padding:3px 8px;min-width:44px;text-align:center}' +
      '.viz-tl-n{font-size:14px;font-weight:650;color:#1c1c1e}.viz-tl-x{flex:1;min-width:110px;font-size:14px;line-height:1.5}' +
      '.viz-legend{display:flex;gap:14px;font-size:11.5px;color:#6e6e73;margin:2px 0 10px}' +
      '.viz-legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}' +
      '.viz-legend .lg-a{background:#B9B9C0}.viz-legend .lg-b{background:#0071E3}' +
      '.viz-cmp-row{display:flex;gap:10px;align-items:center;padding:11px 0;border-top:1px solid rgba(60,60,67,.1)}' +
      '.viz-cmp-row:first-of-type{border-top:none;padding-top:6px}' +
      '.viz-cmp-lab{width:74px;flex:none;font-size:12.5px;font-weight:550;color:#424245}' +
      '.viz-cmp-col{flex:1;display:flex;align-items:center;gap:8px;min-width:0}' +
      '.viz-cmp-col .track{flex:1;height:10px;border-radius:999px;background:rgba(0,0,0,.05);overflow:hidden}' +
      '.viz-cmp-col i{display:block;height:100%;border-radius:999px;background:#B9B9C0;min-width:3px}' +
      '.viz-cmp-col.alt .track{background:rgba(0,113,227,.08)}.viz-cmp-col.alt i{background:#0071E3}' +
      '.viz-cmp-col em{font-style:normal;font-size:13px;font-weight:700;min-width:18px;text-align:right}' +
      '.viz-diff{font-size:12.5px;color:#424245;background:rgba(0,113,227,.06);border:1px solid rgba(0,113,227,.12);border-radius:12px;padding:9px 12px;line-height:1.5}' +
      '.viz-diff b{color:#0060C9}' +
      '.viz-empty{border-radius:20px;padding:26px 20px;text-align:center;background:#fff;border:1px dashed rgba(0,113,227,.22)}' +
      '.viz-empty .ve-ic{width:52px;height:52px;border-radius:16px;margin:0 auto 12px;display:grid;place-items:center;background:rgba(0,113,227,.1);color:#0060C9}' +
      '.viz-empty svg{width:26px;height:26px}.viz-empty p{margin:0;font-size:13.5px;color:#6e6e73;line-height:1.6}' +
      '.viz-empty b{display:block;font-size:15px;color:#1c1c1e;margin-bottom:4px}' +
      '.viz-note{font-size:11.5px;color:#98989f;line-height:1.5}';
    return '<!doctype html><html><head><meta charset="utf-8"><title>' + esc(title) + '</title><style>' + css + '</style></head>' +
      '<body><div class="wrap"><h1>' + esc(title) + '</h1>' + content + '</div></body></html>';
  }
  function shareVizPage(){
    var html = vizExportHtml();
    try {
      var blob = new Blob([html], { type:"text/html" });
      var url = URL.createObjectURL(blob);
      window.open(url, "_blank");
      if(navigator.share && navigator.canShare && typeof File === "function"){
        var f = new File([html], "tomorrow-viz.html", { type:"text/html" });
        if(navigator.canShare({ files:[f] })){
          navigator.share({ files:[f], title:"Tomorrow 可视化页" }).catch(function(){});
        }
      }
    } catch(e){ /* 分享失败静默 */ }
  }
  var vizShareBtnEl = $("#vizShareBtn");
  if(vizShareBtnEl){ vizShareBtnEl.addEventListener("click", shareVizPage); }
  function vizEmpty(box, title, text){
    var c = document.createElement("div");
    c.className = "viz-empty";
    c.innerHTML = '<span class="ve-ic" aria-hidden="true">' + (VIZ_ICON[box._vizKind] || VIZ_ICON.brief) + '</span><p><b></b><span></span></p>';
    $("b", c).textContent = title || "还没有内容";
    $("p span", c).textContent = text || "";
    box.appendChild(c);
  }
  var VIZ_ST_IC = {
    cards:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M7.5 9.5h9M7.5 14.5h5"/></svg>',
    task:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 6.5h10M9.5 12h10M9.5 17.5h10"/><path d="m3.2 6.8 1.2 1.2 2-2.3M3.2 12.3l1.2 1.2 2-2.3M3.2 17.8l1.2 1.2 2-2.3"/></svg>',
    cal:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3.5V7M16 3.5V7"/></svg>',
    done:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.2 2.4 2.4 4.6-5"/></svg>',
    flow:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17.5c3.5 0 3.5-11 7-11s3.5 11 7 11"/><path d="M18 3.5v5M15.5 6h5"/></svg>',
    quiet:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4Z"/><path d="M16 9.2c.9.7 1.4 1.7 1.4 2.8s-.5 2.1-1.4 2.8"/><path d="m19 6 3 12" opacity=".0"/></svg>'
  };
  function vizStatGrid(box, stats){
    var g = document.createElement("div");
    g.className = "viz-stats";
    var max = 1;
    stats.forEach(function(s){ if(typeof s.v === "number" && s.v > max){ max = s.v; } });
    stats.forEach(function(s){
      var d = document.createElement("div");
      d.className = "viz-stat";
      d.innerHTML = '<span class="st-ic" aria-hidden="true">' + (VIZ_ST_IC[s.ic] || VIZ_ST_IC.cards) + '</span><b></b><span></span><span class="st-bar"><i style="width:' + Math.max(3, Math.round((Number(s.v) || 0) / max * 100)) + '%"></i></span>';
      $("b", d).textContent = s.v;
      $("span:not(.st-ic,.st-bar)", d).textContent = s.k;
      g.appendChild(d);
    });
    box.appendChild(g);
  }
  function vizSection(box, title, count){
    var h = document.createElement("div");
    h.className = "viz-sec-title";
    h.innerHTML = '<span></span>';
    $("span", h).textContent = title;
    if(count !== undefined && count !== null){ var n = document.createElement("span"); n.className = "n"; n.textContent = count; h.appendChild(n); }
    box.appendChild(h);
    var card = document.createElement("div");
    card.className = "viz-panel";
    box.appendChild(card);
    return card;
  }
  function vizBarRow(card, label, aVal, bVal, max){
    var row = document.createElement("div");
    row.className = "viz-cmp-row";
    row.innerHTML = '<span class="viz-cmp-lab"></span>' +
      '<span class="viz-cmp-col"><span class="track"><i style="width:' + (max ? Math.round(aVal / max * 100) : 0) + '%"></i></span><em>' + aVal + '</em></span>' +
      '<span class="viz-cmp-col alt"><span class="track"><i style="width:' + (max ? Math.round(bVal / max * 100) : 0) + '%"></i></span><em>' + bVal + '</em></span>';
    $(".viz-cmp-lab", row).textContent = label;
    card.appendChild(row);
  }
  function vizRow(box, opts){
    var r = document.createElement("div");
    r.className = "viz-tl-row";
    r.innerHTML = '<span class="viz-tl-dot" aria-hidden="true"></span>';
    if(opts.time !== undefined){ var t = document.createElement("span"); t.className = "viz-tl-t"; t.textContent = opts.time; r.appendChild(t); }
    if(opts.name){ var n = document.createElement("span"); n.className = "viz-tl-n"; n.textContent = opts.name; r.appendChild(n); }
    if(opts.text){ var x = document.createElement("span"); x.className = "viz-tl-x"; x.textContent = opts.text; r.appendChild(x); }
    (opts.tags || []).forEach(function(tg){ var t2 = document.createElement("span"); t2.className = "tag " + tg.cls; t2.textContent = tg.label; r.appendChild(t2); });
    box.appendChild(r);
    return r;
  }
  function vizTagLabel(label){ return String(label || "").replace(/^执行\s*·\s*/, "").replace(/^处置\s*·\s*/, "").replace(/^推送\s*·\s*/, ""); }
  function renderViz(){
    var box = $("#vizBody"); if(!box){ return; }
    var page = S.vizPages.filter(function(p){ return p.id === currentVizId; })[0];
    var titleEl = $("#vizTitle");
    box.innerHTML = "";
    box._vizKind = page ? page.kind : "brief";
    if(!page){ vizEmpty(box, "这张页面找不到了", "回到对话里重新生成一张吧。"); return; }
    if(titleEl){ titleEl.textContent = page.title; }
    var wrap = document.createElement("div");
    wrap.className = "viz-page";
    box.appendChild(wrap);

    /* 顶部渐变头：一眼知道这是什么、什么时候生成、大概讲了什么 */
    var hero = document.createElement("div");
    hero.className = "viz-hero";
    var heroSub = page.kind === "brief" ? "把今天该给你的、要办的、日程，收在一页里。"
      : page.kind === "report" ? "任务进展、最近的动静、记忆和反馈，一页看完。"
      : "同一批卡片，全部都推 vs 按你的情况给，差多少一眼看到。";
    var chips = ["生成于 " + relTime(page.at), "按当前真实数据"];
    if(page.kind === "brief" && S.ref.schedule.length){ chips.push("日程 " + S.ref.schedule.length + " 个"); }
    if(page.kind === "report"){ chips.push("任务 " + S.tasks.length + " 件"); }
    if(page.kind === "compare"){ chips.push("卡片 " + S.cards.length + " 张"); }
    hero.innerHTML = '<span class="vh-kicker"></span><h2></h2><p class="vh-sub"></p><div class="vh-chips"></div>';
    $(".vh-kicker", hero).textContent = "今天 · " + VIZ_KIND[page.kind].label;
    $("h2", hero).textContent = page.title;
    $(".vh-sub", hero).textContent = heroSub;
    var chipBox = $(".vh-chips", hero);
    chips.forEach(function(x){ var c = document.createElement("span"); c.className = "vh-chip"; c.textContent = x; chipBox.appendChild(c); });
    wrap.appendChild(hero);

    if(page.kind === "brief"){
      if(!S.cards.length && !S.tasks.length && !S.ref.schedule.length && !S.brief){
        vizEmpty(box, "还没有可简报的内容", "在对话里聊几句、记几件事，这里就会有内容了。");
        return;
      }
      vizStatGrid(wrap, [
        { v:S.cards.length, k:"今天的卡片", ic:"cards" },
        { v:S.tasks.filter(function(t){ return t.disp && t.disp.key === "pending"; }).length, k:"待处置任务", ic:"task" },
        { v:S.ref.schedule.length, k:"今日日程", ic:"cal" },
        { v:S.silence.length, k:"没打扰你", ic:"quiet" }
      ]);
      var bc = vizSection(wrap, "今天的一句话");
      bc.innerHTML = '<span class="viz-quote-mark" aria-hidden="true">“</span><p class="viz-para"></p>';
      $(".viz-para", bc).textContent = S.brief || composeBrief();
      var pend = S.tasks.filter(function(t){ return t.disp && t.disp.key === "pending"; });
      if(pend.length){
        var pc = vizSection(wrap, "接下来要办的", pend.length + " 件");
        pend.slice(0, 8).forEach(function(t){ vizRow(pc, { name:t.title, tags:[{ cls:t.disp.cls, label:vizTagLabel(t.disp.label) }] }); });
      }
      if(S.ref.schedule.length){
        var sc = vizSection(wrap, "今天的日程", S.ref.schedule.length + " 个");
        S.ref.schedule.forEach(function(s){ vizRow(sc, { time:s.t, text:s.n }); });
      }
    } else if(page.kind === "report"){
      if(!S.tasks.length && !(S.activity && S.activity.length) && !S.facts.length){
        vizEmpty(box, "还没有可汇报的进展", "任务、动态和记忆攒起来之后，这里会生成一份完整的进展汇报。");
        return;
      }
      vizStatGrid(wrap, [
        { v:S.tasks.length, k:"任务总数", ic:"flow" },
        { v:S.tasks.filter(function(t){ return t.disp && t.disp.key === "done"; }).length, k:"已完成", ic:"done" },
        { v:S.tasks.filter(function(t){ return t.disp && t.disp.key === "pending"; }).length, k:"待处置", ic:"task" },
        { v:S.tasks.filter(function(t){ return t.exec && t.exec.key === "failed"; }).length, k:"失败", ic:"cards" }
      ]);
      if(S.tasks.length){
        var tc = vizSection(wrap, "任务进展", S.tasks.length + " 件");
        S.tasks.slice(0, 10).forEach(function(t){
          vizRow(tc, { text:t.title, tags:[{ cls:t.exec.cls, label:vizTagLabel(t.exec.label) }, { cls:t.disp.cls, label:vizTagLabel(t.disp.label) }] });
        });
      }
      if(S.activity && S.activity.length){
        var ac = vizSection(wrap, "最近动态", S.activity.length + " 条");
        S.activity.slice(0, 8).forEach(function(a){ vizRow(ac, { time:relTime(a.t), text:a.text }); });
      }
      var up = S.msgFeedback.filter(function(r){ return r.kind !== "reaction" && r.rating === "up"; }).length;
      var down = S.msgFeedback.filter(function(r){ return r.kind !== "reaction" && r.rating === "down"; }).length;
      var mc = vizSection(wrap, "记忆与反馈");
      var mp = document.createElement("p");
      mp.className = "viz-para";
      mp.textContent = "事实 " + S.facts.length + " 条 · 不再提的 " + S.taboos.length + " 条 · 关系 " + S.people.length + " 人 · 你标过「有帮助」" + up + " 次、「不对」" + down + " 次。";
      mc.appendChild(mp);
    } else {
      if(!S.cards.length && !S.tasks.length){
        vizEmpty(box, "还没有可对比的数据", "卡片和任务攒起来之后，这里会把「全部都推」和「按你的情况给」并排比给你看。");
        return;
      }
      var total = S.cards.length;
      var nowN = S.cards.filter(function(c){ return c.decision === "now" || c.decision === "reform"; }).length;
      var laterN = S.cards.filter(function(c){ return c.decision === "later"; }).length;
      var dropN = S.cards.filter(function(c){ return c.decision === "drop"; }).length;
      var saved = laterN + dropN;
      vizStatGrid(wrap, [
        { v:total, k:"卡片", ic:"cards" },
        { v:nowN, k:"现在给你", ic:"done" },
        { v:saved, k:"没打扰你", ic:"quiet" },
        { v:(total ? Math.round(saved / total * 100) : 0) + "%", k:"少打扰的比例", ic:"flow" }
      ]);
      var cc = vizSection(wrap, "全部都推 vs 按你的情况给", total + " 张");
      var lg = document.createElement("div");
      lg.className = "viz-legend";
      lg.innerHTML = '<span><i class="lg-a"></i>全部都推</span><span><i class="lg-b"></i>按你的情况给</span>';
      cc.appendChild(lg);
      vizBarRow(cc, "立即给你", total, nowN, total);
      vizBarRow(cc, "晚点再说", 0, laterN, total);
      vizBarRow(cc, "没打扰", 0, dropN, total);
      if(saved > 0){
        var diff = document.createElement("p");
        diff.className = "viz-diff";
        diff.innerHTML = "少打扰了 <b>" + saved + "</b> 次——这些没有立刻打断你，但都还留着，找得到。";
        cc.appendChild(diff);
      }
      if(S.tasks.length){
        var dc = vizSection(wrap, "任务都到哪一步了", S.tasks.length + " 件");
        [["待处置","pending"],["晚点再说","deferred"],["已完成","done"]].forEach(function(pair){
          var n = S.tasks.filter(function(t){ return t.disp && t.disp.key === pair[1]; }).length;
          vizRow(dc, { text:pair[0], tags:[{ cls:"tag-now", label:n + " 件" }] });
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
      var h = apiSessionHeader(tk, method, path);
      var o = { method: method, headers: h, cache: "no-store" };
      if(signal){ o.signal = signal; }
      if(body !== undefined){ h["Content-Type"] = "application/json"; o.body = JSON.stringify(body); }
      return fetch(b + path, o).then(function(r){ if(r.status === 401){ __apiSessionToken = null; } return r; });
    });
  }
    function apiSend(method, path, body){
      if(!apiOn()){ return Promise.resolve({ ok:false, status:0, data:{ message:"本地模式，没有连接服务" } }); }
      if(method === "GET") return TomorrowAPI.getResult(path);
      /* task-120 P2-3：非 GET 写入前后都清 GET 缓存/推进 epoch，避免写进行中启动的旧 GET 在写成功后回填 stale 缓存。
         proactive/tick 是只读心跳（与 TomorrowAPI.post 同一豁免），不能清缓存，否则会打断首屏 GET 合并并产生重复请求。 */
      var clearGetOnWrite = String(path).split("?")[0] !== "/api/tomorrow/proactive/tick";
      if (clearGetOnWrite) { try { TomorrowAPI.invalidate(); } catch(e){} }
    var ctl = new AbortController(), tm = setTimeout(function(){ ctl.abort(); }, 15000);
    var once = function(){
      return apiStream(method, path, body, ctl.signal).then(function(r){
        return r.json().catch(function(){ return {}; }).then(function(j){ return { ok:r.ok, status:r.status, data:j || {} }; });
      });
    };
    return once().then(function(res){ return res.status === 401 ? once() : res; })
      .catch(function(e){ return { ok:false, status:0, data:{ message: ctl.signal.aborted ? "服务超时" : ("网络不通：" + ((e && e.message) || e)) } }; })
        .then(function(res){ clearTimeout(tm); if (clearGetOnWrite) { try { TomorrowAPI.invalidate(); } catch(e){} } return res; });
  }
  var ERR_TEXT = { illegal_transition:"当前状态不能直接这样改（先恢复到待处置）", illegal_action:"不支持这个操作" };
  function apiErr(r){ var d = (r && r.data) || {}; var m = d.message || d.error || ("请求失败（" + (r ? r.status : "?") + "）"); return ERR_TEXT[m] || m; }
  /* E1 断线续传（12-11）：响应带 X-Run-Resume（服务端开了 TOMORROW_CHAT_DETACH）时，流在收到结束事件前断掉
     （切后台 / 断网 / 读错）→ 带最后序号自动续看，最多 6 次；已收到的不重复。没有这个头 = 旧行为逐字不变。 */
  function sseConsume(resp, onEvent, st){
    st = st || { resume: resp.headers && resp.headers.get ? resp.headers.get("X-Run-Resume") : null, lastId: 0, terminal: false, tries: 0 };
    if(st.resume){ window.__runLive = st; }
    var reader = resp.body.getReader(), dec = new TextDecoder(), buf = "";
    function pump(){
      return reader.read().then(function(r){
        buf += r.done ? dec.decode() : dec.decode(r.value, { stream:true });
        var m;
        while((m = /\r?\n\r?\n/.exec(buf))){
          var block = buf.slice(0, m.index); buf = buf.slice(m.index + m[0].length);
          var ev = "message", lines = [], id = null;
          block.split(/\r?\n/).forEach(function(l){
            if(l.indexOf("event:") === 0){ ev = l.slice(6).trim(); }
            else if(l.indexOf("data:") === 0){ lines.push(l.slice(5).replace(/^ /, "")); }
            else if(l.indexOf("id:") === 0){ id = Number(l.slice(3).trim()); }
          });
          if(id !== null && id <= st.lastId){ continue; }
          if(id !== null){ st.lastId = id; }
          if(ev === "turn.completed" || ev === "turn.failed" || ev === "turn.cancelled" || ev === "run.unavailable"){ st.terminal = true; }
          if(lines.length){ var data; try { data = JSON.parse(lines.join("\n")); } catch(e){ data = {}; } try { onEvent(ev, data); } catch(he){ he.__fromHandler = true; throw he; } }
        }
        if(r.done){ return again(null); }
        return pump();
      }, function(err){ return again(err); });
    }
    function again(err){
      if(!st.resume || st.terminal || st.stopped || st.tries >= 6){ if(err){ throw err; } return; }
      st.tries++;
      return new Promise(function(ok){ setTimeout(ok, Math.min(1000 * st.tries, 5000)); }).then(function(){
        return apiStream("GET", st.resume + "/events?after=" + st.lastId);
      }).then(function(r2){
        if(!r2.ok || !r2.body){ return again(err); }
        return sseConsume(r2, onEvent, st);
      }, function(){ return again(err); });
    }
    return pump().catch(function(e){ if(e && e.__fromHandler){ throw e; } return again(e); });
  }
  function refreshMain(pages){ if(apiOn() && typeof fetchMainChain === "function"){ fetchMainChain(pages); } }
  var lastFeed = null;
  /* ================= 批次3 ②：可协商刹车（held 任务 →「这条其实该告诉我」+「撤回纠正」）=================
     合同（2026-12 实测）：GET /api/tomorrow/brakes → {ok, object:'brakes', items:[{taskId, hold:true,
       code, reason, brakeRuleId, negotiable, canOverride, feedbackAction:{label,method,path,body:{taskId}}}],
       overrides:[{taskId, acceptedAt, expiresAt,...}]}；POST /api/tomorrow/brakes/override {taskId} 放行一次
       （仅这条任务当前软约束，最长 24h）；DELETE /api/tomorrow/brakes/override {taskId} 撤回纠正。
     渲染：Feed 卡片（含「今天压下的」分组）若对应 items 里的 held 任务 → 按钮用 feedbackAction 的
       label/method/path/body 驱动（不写死路径）；成功后刷新 Feed，失败 toast 带 code/message。
     与页面既有 .wake「这条其实该告诉我」区分：旧按钮打 /api/tomorrow/feed/wake =「现在就看」语义，保留不动。 */
  var BRAKE_BY_TASK = {}, brakesFetching = false, brakesFetchedAt = 0;
  function brakeOfCard(c){
    var id = c && (c.taskId || c.id);
    if(id && BRAKE_BY_TASK[id]){ return BRAKE_BY_TASK[id]; }
    var gate = c && c.brake;
    return gate && (gate.hold === true || gate.overridden === true) ? gate : null;
  }
  function rememberBrakeGates(gates){
    (Array.isArray(gates) ? gates : []).forEach(function(g){
      if(g && typeof g.taskId === "string" && g.taskId && (g.hold === true || g.overridden === true)){ BRAKE_BY_TASK[g.taskId] = g; }
    });
  }
  function fetchBrakes(){
    if(!apiOn() || brakesFetching || Date.now() - brakesFetchedAt < 2000){ return; }
    brakesFetching = true;
    TomorrowAPI.get("/api/tomorrow/brakes").then(function(d){
      if(d && typeof d === "object"){
        rememberBrakeGates(d.items);
        (Array.isArray(d.overrides) ? d.overrides : []).forEach(function(o){
          if(!o || typeof o.taskId !== "string" || !o.taskId){ return; }
          var g = BRAKE_BY_TASK[o.taskId] || { taskId:o.taskId, hold:false, code:"overridden",
            reason:"这条你已经纠正过：按你的意思告诉你（可撤回）", negotiable:true };
          g.hold = false; g.overridden = true; g.override = o;
          BRAKE_BY_TASK[o.taskId] = g;
        });
        if(apiOn()){ renderTodayCards(); renderSilence(); }
      }
    }).then(function(){ brakesFetching = false; brakesFetchedAt = Date.now(); });
  }
  function brakeActionButton(label, run){
    var b = document.createElement("button");
    b.className = "wake"; b.type = "button"; b.textContent = label;
    b.style.cssText = "min-height:40px;padding:0 14px;border:1px solid var(--color-line);border-radius:var(--radius-full);background:var(--color-surface);font:inherit;font-size:var(--text-sm);color:var(--color-brand-ink)";
    b.addEventListener("click", function(){
      b.disabled = true;
      Promise.resolve().then(run).catch(function(){ showToast("操作失败，请重试"); }).finally(function(){ b.disabled = false; });
    });
    return b;
  }
  function appendBrakeControls(el, c){
    if(!el || !c || !c.remote){ return; }
    var gate = brakeOfCard(c);
    if(!gate){ return; }
    var taskId = gate.taskId || c.taskId || c.id;
    if(!taskId){ return; }
    var box = document.createElement("div");
    box.className = "brake-actions";
    box.setAttribute("data-brake-task", taskId);
    box.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px";
    var note = null;
    if(gate.reason && gate.hold === true){
      note = document.createElement("p");
      note.className = "small";
      note.style.cssText = "flex-basis:100%;margin:0 0 4px";
      note.textContent = "先压着的原因：" + gate.reason;
    }
    if(gate.hold === true && gate.feedbackAction && gate.canOverride !== false){
      var fa = gate.feedbackAction;
      var label = fa.label || "这条其实该告诉我";
      var method = fa.method || "POST";
      var path = typeof fa.path === "string" ? fa.path : "";
      if(path.indexOf("/api/tomorrow/brakes/") !== 0){ path = "/api/tomorrow/brakes/override"; }
      var body = fa.body && typeof fa.body === "object" ? fa.body : { taskId:taskId };
      var ov = brakeActionButton(label, function(){
        return apiSend(method, path, body).then(function(r){
          if(!r || !r.ok){
            var d = (r && r.data) || {};
            showToast("没放行：" + apiErr(r) + (d.code ? "（" + d.code + "）" : ""));
            return;
          }
          delete BRAKE_BY_TASK[taskId];
          showToast("已纠正：这条按你的意思告诉你（只对这条当前的约束例外，可撤回）");
          refreshMain(["page-today"]);
        });
      });
      ov.setAttribute("data-brake-override", taskId);
      if(note){ box.appendChild(note); }
      box.appendChild(ov);
    } else if(gate.overridden === true){
      var un = brakeActionButton("撤回纠正", function(){
        return apiSend("DELETE", "/api/tomorrow/brakes/override", { taskId:taskId }).then(function(r){
          if(!r || !r.ok){
            var d = (r && r.data) || {};
            showToast("没撤回：" + apiErr(r) + (d.code ? "（" + d.code + "）" : ""));
            return;
          }
          delete BRAKE_BY_TASK[taskId];
          showToast("已撤回纠正，仍按原来的约束压着");
          refreshMain(["page-today"]);
        });
      });
      un.setAttribute("data-brake-revoke", taskId);
      box.appendChild(un);
    }
    if(box.childNodes.length){ el.appendChild(box); }
  }
  /* ================= 批次3 ④：Feed 呈现配方（recipe）=================
     合同（2026-12 实测 feed 响应顶层）：recipe = {scene, slots:[{candidateId, form:'one', order:0, text}], fallback?}。
     渲染：slots 非空 → 卡片按 slot.order 排序（按 candidateId 对应 items 里的卡片），并把 slot.text 作为
     卡片的一句话概述（卡片其它字段仍用 items 数据）；找不到对应卡片的 slot 跳过不报错。无 recipe 保持原状。 */
  var FEED_RECIPE = { scene:null, slots:[], byId:{} };
  function applyFeedRecipe(cards, feed){
    var v = Array.isArray(cards) ? cards : [];
    var recipe = feed && feed.recipe && typeof feed.recipe === "object" ? feed.recipe : null;
    var slots = recipe && Array.isArray(recipe.slots) ? recipe.slots.slice() : [];
    slots.sort(function(a, b){
      var oa = a && Number.isFinite(a.order) ? a.order : 0, ob = b && Number.isFinite(b.order) ? b.order : 0;
      return oa - ob;
    });
    FEED_RECIPE = { scene:recipe ? recipe.scene : null, slots:slots, byId:{} };
    if(!slots.length){ return v; }
    var byId = {};
    slots.forEach(function(slot){
      if(!slot || typeof slot.candidateId !== "string" || !slot.candidateId){ return; }
      byId[slot.candidateId] = slot;
      FEED_RECIPE.byId[slot.candidateId] = slot;
    });
    var cardById = {}, picked = {};
    v.forEach(function(c){
      if(!c){ return; }
      cardById[c.id] = c;
      if(c.taskId){ cardById[c.taskId] = c; }
      var slot = byId[c.id] || (c.taskId ? byId[c.taskId] : null);
      if(slot){
        c.recipeText = typeof slot.text === "string" ? slot.text : "";
        c.recipeForm = slot.form || "";
        c.recipeOrder = slot.order;
      }
    });
    var ordered = [];
    slots.forEach(function(slot){
      var c = cardById[slot.candidateId];
      if(c && !picked[c.id]){ picked[c.id] = true; ordered.push(c); } /* 找不到对应 item 的槽位跳过，不报错 */
    });
    var rest = v.filter(function(c){ return c && !picked[c.id]; });
    return ordered.concat(rest);
  }
  function renderNowPanel(){
    var panel = $("#nowPanel"); if(!panel){ return; }
    panel.hidden = !apiOn();
    var j = S.judge || {}, p = j.params || {}, src = j.source || {};
    $$("#sceneChips [data-scene]").forEach(function(b){ var on = p.context === b.getAttribute("data-scene") && src.context === "explicit"; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on ? "true" : "false"); });
    var c = j.counts, el = $("#judgeCounts");
    var dl = $("#dayLoadLine"), day = lastFeed && lastFeed.judgment && lastFeed.judgment.day;
    if(dl){ dl.textContent = day ? ("今天 " + day.dayLoad.count + " 个日程" + (day.dayLoad.next ? " · 下一个：" + day.dayLoad.next.title : "") + (day.quiet.active ? " · 安静时段中（不急的先给一句）" : "")) : ""; }
    if(el){ el.textContent = c ? ("现在给你 " + c.keep + " 条 · 说短点 " + c.reform + " 条 · 晚点再说 " + c.defer + " 条 · 不打扰 " + c.drop + " 条（后面都能找回）") : ""; }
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
  function fmtWhen(iso){ var t = Date.parse(iso); if(!Number.isFinite(t)){ return String(iso || ""); } var d = new Date(t+ 28800000); return (d.getUTCMonth() + 1) + "月" + d.getUTCDate() + "日 " + String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0"); }

  /* ---------- 主链读口映射（服务端形状 → 页面形状；全部带 remote 标记，写操作据此走后端） ---------- */
  var FEED_DEC = { give_now:"now", give_brief:"reform", later:"later", skip:"drop" };
  function mapFeedItem(it){
    var br = it.brief || {};
    return { id: it.id, taskId: it.id, remote: true, cardContract:it.card || null, title: it.title || it.id,
      reason: it.reason || "", why: it.reason || "", decision: FEED_DEC[it.decision] || "later",
      timeLabel: it.deferredUntil ? ("稍后 · 到期 " + fmtWhen(it.deferredUntil)) : (it.calendarLabel || ""),
      behaviorLabel: it.behaviorLabel || "", behaviorBasis: it.behaviorBasis || "", deliveryAction: it.deliveryAction || null,
      suppressionId: it.suppressionId || null,
      conclusion: br.conclusion || it.title || "", basis: String(it.source || "").replace(/^原文依据：/, ""),
      uncertain: (br.uncertainties || []).join("；"), sources: (br.evidence || []).slice(0, 3),
      disposition: it.disposition || "pending", taskState: it.taskState || "pending",
      feedbackItems: it.feedbackItems || [], inputs: judgmentInputs(it.judgment), judgment: it.judgment || null,
      group: it.judgment ? it.judgment.group : null, woken: !!(it.judgment && it.judgment.woken),
      brake: it.brake && typeof it.brake === "object" ? it.brake : null };
  }
  /* judge4：判断卡「判断输入」四芯片直接用服务端 params（未设显示「未设」，来源非你确认的标「推断/默认」） */
  var J_LBL = { capacity:{ ok:"够", tight:"紧", full:"满了" }, context:{ work:"工作", commute:"通勤", home:"居家", rest:"休息" }, relation:{ core:"核心", mid:"周边", low:"外围" }, timing:{ yes:"合适", later:"可延后", no:"不行" } };
  var J_SRC = { explicit:"", inferred:"", derived:"", "default":"" };
  function judgmentInputs(j){
    if(!j || !j.params){ return null; }
    var p = j.params, src = p.source || {}, o = {};
    ["capacity","context","relation","timing"].forEach(function(k){
      o[k] = p[k] ? (J_LBL[k][p[k]] + (J_SRC[src[k]] || "")) : "未设";
    });
    return o;
  }
  function applyFeedCards(v, d){
    cardReasonLabels = d && d.cardFeedbackReasons || {};
    if(d && d.judgment){ S.judge = { params: d.judgment.params, source: d.judgment.source, counts: d.judgment.counts }; }
    /* 批次3 ④：recipe.slots 非空时按 order 排卡片，并把 slot.text 挂在对应卡片上做一句话概述 */
    S.cards = applyFeedRecipe(v, d);
    S.cards.forEach(function(c){
      var kinds = (c.feedbackItems || []).map(function(f){ return f.kind; });
      if(kinds.indexOf("not_interested") >= 0){ S.feedback[c.id] = "不感兴趣"; }
      else if(kinds.indexOf("dismiss") >= 0){ S.feedback[c.id] = "忽略"; }
      else if(S.feedback[c.id] !== "有用"){ delete S.feedback[c.id]; }
    });
    /* 批次3 ②：feed 响应自带 brakes（只用它先渲染），再按合同拉一次 GET /api/tomorrow/brakes 补 overrides */
    BRAKE_BY_TASK = {};
    rememberBrakeGates(d && d.brakes);
    S.cards.forEach(function(c){ rememberBrakeGates(c.brake ? [c.brake] : null); });
    fetchBrakes();
  }
  var EXEC_MAP = { running:{cls:"tag-run",label:"执行中",key:"running"}, succeeded:{cls:"tag-ok",label:"已完成",key:"succeeded"}, failed:{cls:"tag-fail",label:"执行失败",key:"failed"}, queued:{cls:"tag-mute",label:"排队中",key:"queued"}, needs_reconciliation:{cls:"tag-fail",label:"结果待核对",key:"failed"}, canceled:{cls:"tag-mute",label:"已取消",key:"canceled"} };
  var DISP_MAP = { done:{cls:"tag-ok",label:"已完成",key:"done"}, deferred:{cls:"tag-later",label:"延后",key:"deferred"}, pending:{cls:"tag-now",label:"待处置",key:"pending"}, cancelled:{cls:"tag-mute",label:"已取消",key:"cancelled"} };
  /* 九态推送标签：deliveryState 非 push/pending 默认态才显示；不在映射里的值不显示 */
  var DELIVERY_MAP = { deferred_dnd:{cls:"tag-later",label:"推送 · 已延后"}, suppressed:{cls:"tag-mute",label:"推送 · 已压下"}, quarantined:{cls:"tag-fail",label:"推送 · 待处理"}, not_run:{cls:"tag-mute",label:"推送 · 未推送"}, unknown:{cls:"tag-mute",label:"推送 · 未知"} };
  /* ⑨ 延后标签只读接口给的 salience（前端不算）：snoozed = 还在 1 小时延后窗口 → 「晚点再说 · …」；
     窗口过了 phase 就不再是 snoozed → 「延后过」，别让人以为还在等（cc 文档 #9）。 */
  function taskDispOf(t){
    var d = DISP_MAP[t.disposition || "pending"] || DISP_MAP.pending;
    var s = t.salience && typeof t.salience.phase === "string" ? t.salience : null;
    if(d.key === "deferred" && s){ d = { cls:"tag-later", label: s.phase === "snoozed" ? ("晚点再说 · " + deferLabel()) : "延后过", key:"deferred" }; }
    return d;
  }
  /* 到期时间按 dueTime.js T1 precision 显示：day=全天 / slot=时段 / minute=具体时刻 / week=周范围；无 dueAt=时间待确认。
     只有日期/时段的任务，09:00、14:00 等默认到点只是内部到点判定，不是用户承诺的时间；无 precision 的旧任务保持具体时刻（不猜）。 */
  var DUE_SLOT_WORD = { 5:"凌晨", 8:"早上", 10:"上午", 12:"中午", 14:"下午", 18:"傍晚", 19:"晚上", 22:"夜里" };
  function dueDayRelOf(ms, now){ var d = Math.floor((new Date(ms+ 28800000).getTime()) / 86400000) - Math.floor((new Date(now+ 28800000).getTime()) / 86400000); return d === 0 ? "今天" : d === 1 ? "明天" : d === -1 ? "昨天" : d > 0 ? "还有 " + d + " 天" : "已过 " + (-d) + " 天"; }
  function dueDisplayOf(task, nowMs){
    var dueAt = Number(task && task.dueAt), p = task && task.duePrecision, now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if(!Number.isFinite(dueAt) || !dueAt){ return { text:"时间待确认", rel:"", hasTime:false }; }
    var d = new Date(dueAt+ 28800000), day = (d.getUTCMonth() + 1) + "月" + d.getUTCDate() + "日", hm = String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0");
    if(p === "day"){ return { text: day + " · 全天", rel: dueDayRelOf(dueAt, now), hasTime:true }; }
    if(p === "slot"){ return { text: day + " · " + (DUE_SLOT_WORD[new Date(dueAt+ 28800000).getUTCHours()] || "时段"), rel: dueDayRelOf(dueAt, now), hasTime:true }; }
    if(p === "week"){ var end = new Date(now+ 28800000); var bjDayIdx = Math.floor(end.getTime()/86400000); var endMs = (bjDayIdx + (new Date(now+ 28800000).getUTCDay() === 0 ? 1 : 7 - new Date(now+ 28800000).getUTCDay())) * 86400000 + 86399999; return { text: (dueAt > endMs ? "下周" : "本周") + "（截止 " + day + "）", rel: dueDayRelOf(dueAt, now), hasTime:true }; }
    return { text: day + " " + hm, rel: taskDueRel(task), hasTime:true };
  }
  function mapTaskItem(t){
    var res = t.result || {}, items = Array.isArray(res.items) ? res.items : [];
    /* 服务端 completedAt 是 ISO 字符串、dueAt 是毫秒数：统一转成毫秒，缺失就是 NaN（不猜时间） */
    var completedMs = Number.isFinite(t.completedAt) ? t.completedAt : Date.parse(t.completedAt || "");
    var ok = t.status === "succeeded";
    var steps = [{ t:"整理成草案", d:"你确认后建成任务", s:"ok" }].concat(items.map(function(x){
      return { t: x.what, d: x.when || "时间待确认", s: ok ? "ok" : (t.status === "failed" ? "fail" : "wait") };
    }));
    var ev = res.evidence || {};
    /* 2026-11-30：单事项任务 title 用事项名、subtitle 补时间；多事项保留清单标题、subtitle 列前几项。 */
    var single = items.length === 1 ? (items[0].what || "").trim() : "";
    var subtitle = items.length
      ? items.slice(0, 3).map(function(x){ return (x.what || "") + (x.when ? "（" + x.when + "）" : ""); }).join("；") + (items.length > 3 ? " 等 " + items.length + " 项" : "")
      : (t.description ? String(t.description).slice(0, 60) : "");
    if(single && items[0].when){ subtitle = items[0].when; }
    return { id: t.id, remote: true, cardContract:t.card || null, title: single || t.name || res.title || t.id,
      subtitle: subtitle,
      /* 任务卡与详情用的真实时间轴：创建 / 到期 / 完成处置 / 引用的记忆（都可缺省，缺省就不显示，不猜） */
      createdAt: t.createdAt || null,
      dueAt: Number.isFinite(t.dueAt) ? t.dueAt : null, duePrecision: typeof t.duePrecision === "string" ? t.duePrecision : null,
      completedAt: Number.isFinite(completedMs) ? completedMs : null,
      version: Number.isInteger(t.version) && t.version >= 1 ? t.version : null,
      memoryRefs: Array.isArray(res.memoryRefs) ? res.memoryRefs.filter(function(r){ return r && typeof r.factId === "string"; }) : [],
      sourceQuote: (res.evidence && res.evidence.sourceText) || t.description || "",
      time: t.createdAt ? relTime(Date.parse(t.createdAt)) : "",
      exec: EXEC_MAP[t.status] || EXEC_MAP.queued, disp: taskDispOf(t),
      /* ⑨ 任务页轻重与短标、⑪ 兄弟任务标注：只读接口给的字段，前端不算 salience */
      salience: (t.salience && typeof t.salience === "object") ? t.salience : null,
      labels: Array.isArray(t.labels) ? t.labels : [],
      /* P0 任务系统（2026-12-12）：项目/父子/优先级/标签/依赖/看板列随任务读取透传；前端不在本地推导。 */
      projectId: typeof t.projectId === "string" ? t.projectId : null,
      parentId: typeof t.parentId === "string" ? t.parentId : null,
      priority: (t.priority === "high" || t.priority === "med" || t.priority === "low") ? t.priority : null,
      tags: Array.isArray(t.tags) ? t.tags.filter(function(x){ return typeof x === "string"; }) : [],
      dependsOn: Array.isArray(t.dependsOn) ? t.dependsOn.filter(function(x){ return typeof x === "string"; }) : [],
      boardStatus: (t.boardStatus === "in_progress" || t.boardStatus === "done") ? t.boardStatus : "todo",
      boardOrder: Number.isFinite(t.boardOrder) ? t.boardOrder : 0,
      progress: Number.isFinite(t.progress) && t.progress >= 0 && t.progress <= 100 ? t.progress : null,
      delivery: DELIVERY_MAP[t.deliveryState] || null,
      conclusion: res.title || t.name || "", basis: t.description || res.sourceText || "",
      uncertain: Array.isArray(res.uncertainties) ? (res.uncertainties.join("；") || "当前未记录不确定项") : "尚未记录，不能据此认为没有不确定性",
      sources: (ev.quotes && ev.quotes.length) ? ev.quotes.slice(0, 3) : ["你在对话里的原话"],
      steps: steps, why: "你确认了草案，我才建成这个任务。", decision: null, inputs: null,
      hint: t.status === "failed" ? ("失败原因：" + ((t.error && (t.error.message || t.error)) || "未知")) : "" };
  }
  function mapFactItem(f){
    return { id: f.factId, remote: true, text: f.text, source: f.source || "你说的",
      version: f.version || 1, scope: f.scope || "global",
      type: f.type || "fact", topic: f.topic || "", goal: f.type === "goal" || f.goal === true,
      pinned: f.pinned === true,
      updated: (f.version || 1) > 1 && f.updatedAt && typeof relLastText === "function" ? relLastText(f.updatedAt) : "",
      declared: f.provenance === "user_statement" };
  }
  /* task-126：通知/系统推送的 ?task=<id> 与 ?tab=tasks&taskId=<id> 都定位到具体任务详情；并暴露给铃铛 task_due 跳转。 */
  function openTaskById(taskId){
    goTab("tasks");
    if(!/^[A-Za-z0-9._-]{1,150}$/.test(String(taskId || ""))){
      showToast("任务编号无效");
      return true;
    }
    /* 铃铛/推送可能从已打开的另一条任务详情跳来：先关旧详情再读新任务，避免被 currentDetail 守卫吞掉。 */
    if(typeof closeDetail === "function" && currentDetail){ try { closeDetail(); } catch(e){} }
    apiSend("GET", "/api/tomorrow/tasks/" + encodeURIComponent(taskId)).then(function(r){
      if(document.documentElement.getAttribute("data-tab") !== "tasks" || currentDetail){ return; }
      var task = r.data && r.data.task;
      if(!r.ok || !task || task.id !== taskId){
        showToast(r.status === 404 ? "任务不存在或已移除" : "任务详情暂时读不到：" + apiErr(r));
        return;
      }
      showTaskDetail(mapTaskItem(task));
    });
    return true;
  }
  function openTaskLink(){
    var params = new URLSearchParams(window.location.search);
    var taskId = params.get("taskId") || params.get("task");
    if(!taskId || (params.get("tab") !== "tasks" && !params.get("task"))){ return false; }
    window.__tmDeepLinkTaskHandled = true;
    return openTaskById(taskId);
  }
  window.__tmOpenTaskById = openTaskById;
  var DEPTH_TIER = { core:"core", peripheral:"often", stranger:"rare" }, TIER_DEPTH = { core:"core", often:"peripheral", rare:"stranger" };
  function mapRelations(d){ return window.RelationLabelUI.mapRelations(d, DEPTH_TIER); }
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
  function composerRouteOf(t){ /* 2026-12-14 工作闭环：服务端 chat.intent=event/routine 时走聊天层确定性落库+SSE 回执，不进任务草案（composerRoute 对带时间事件仍判 plan）。 cc 12-06（DSH 审计②）/ 12-08 P0-4：分流口径只认服务端 composerRoute（/api/tomorrow/intent，与聊天层 routeIntent 同一判断）；判不了/超 2.5s 不再用本地词表猜，直接按聊天处理（聊天层会再按同一判断决定工具；2026-12-15 用户口径「不要老问用户/不催重发」：降级静默，仅 console.warn，不再弹「意图判断超 2.5 秒/没返回结果，要出任务草案请重发」误导 toast）。 */ var timer, done = false, fallback = function(reason){ if(!done){ done = true; clearTimeout(timer); try{ console.warn("[intent-fallback] " + reason); }catch(e){} } return "chat"; }; return Promise.race([apiSend("POST", "/api/tomorrow/intent", { text: t, conversationId: S.activeConv || "main" }).then(function(r){ return r && r.ok && r.data && (r.data.route === "plan" || r.data.route === "chat") ? (done = true, clearTimeout(timer), ((r.data.chat && (r.data.chat.intent === "event" || r.data.chat.intent === "routine")) || r.data.direct === true) ? "chat" : r.data.route) : fallback("意图判断没返回结果，已先按聊天处理；要出任务草案请重发"); }), new Promise(function(res){ timer = setTimeout(function(){ res(fallback("意图判断超过 2.5 秒，已先按聊天处理；要出任务草案请重发")); }, 2500); })]).catch(function(){ return fallback("意图判断服务暂时不可用，已先按聊天处理；要出任务草案请重发"); }).then(function(route){ done = true; clearTimeout(timer); return route === "plan" ? "plan" : "chat"; }); }
  function wantsPlan(t){
    var intent = t.trim();
    if(/^(?:回到|切回|继续聊)|^(?:补充|标准|验收标准|负责人|执行人|验收人|需求方|问题|现状|顾虑|预算)\s*[：:是为]|^(?:我|你)(?:自己|来)?(?:验收|负责)|^(?:(?:请)?帮我)?把.{1,24}(?:装一下|装修|弄一下)(?:吧)?[。！!?？]?$/u.test(intent)){
      return false;
    }
    /* P0 修复（QA）：「今天还有什么安排？」曾被"安排"误判成建任务草案——
       疑问句必须先生效（问号/吗/呢收尾 → 只是问，不是让办）。 */
    if(/([？?]|吗|呢)\s*$/.test(t)){ return false; }
    /* 5a 修复（QA）：提问意图（"问我/问你/问几个"）优先走 chat——「你先问我几个选择题…」
       含"帮我"也不能被路由到 plan 生成行动草案。 */
    if(/(?:问我|问你|问几个)/.test(t)){ return false; }
    /* 产出类请求不本地生成草案（2026-12-03，⑩ isViz 统一补简报/早报）：周报/PPT/报告/文档/清单/总结/纪要/表格/可视化 → 交给服务器（服务器判断该不该追问或直接生成），前端不要劫持。 */
    if(/(周报|月报|季度报告|PPT|ppt|幻灯片|演示文稿|报告|简报|早报|文档|清单|总结|纪要|表格|可视化|汇报|方案)/.test(t)){ return false; }
    /* cc 2026-12-06 真机：推荐/咨询/闲聊/情绪且无显式提醒 → 聊天（「推荐个下午茶零食」曾因"下午"进草案）；只有时间词不算任务，须时间+具体动作（服务端 intentRouter 同口径子集，不用后行断言兼容旧 Safari） */
    var explicitTask = /(提醒我|提醒一下|叫我起|喊我起|叫醒我|定个闹钟|记得|别忘|待办|建个?任务|加个?任务|建个?提醒)/.test(t); if(!/^(?:请)?(?:提醒我|记得)/.test(t) && /(取消|删掉|删除|撤销|撤掉|撤了)/.test(t)){ return false; }
    if(!explicitTask && /(推荐|介绍|讲讲|聊聊|说说|解释|翻译|建议|意见|怎么样|好不好|去哪|哪里|哪儿|哪个|哪家|什么|为什么|怎么|如何|好累|好烦|累死|心情|开心|难过|郁闷|无聊)/.test(t)){ return false; }
    return explicitTask || /帮我/.test(t) || (/(今天|明天|后天|今晚|明早|早上|上午|中午|下午|傍晚|晚上|周[一二三四五六日天]|下周|本周|这周|周末|月底|\d{1,2}\s*[点:：时])/.test(t) && /(开会|会议|有会|提交|上交|交报告|交材料|交作业|交钱|交费|报销|缴费|付款|转账|预约|体检|复查|健身|上课|考试|面试|值班|出差|汇报|述职|答辩|截止|上线|搬家|报名|签到|买|订|寄|约|送|取快递|取件|取药|取钱|还款|还钱|还书|接孩子|接娃|接机|接人|见面|见客户|拜访|出发|去|回|办|看医生|看牙|理发|洗车|年检|聚餐|吃饭|家长会|生日|安排|发)/.test(t));
  }
  function serverRespond(text, turnId, userWrap, voice){
    if(streaming){ return Promise.resolve(""); }
    var att = !!(window.__v4AttachReady && window.__v4AttachReady()); var mi = att ? null : memoryIntent(text); /* 带附件的这轮直接聊（问的是文件） */
    if(mi){ return doMemoryIntent(mi, text, userWrap); }
    /* 问答卡的可读答复固定走聊天（qa-card.js isAnswerText），不被意图路由当成清单去建任务草案 */
    var qaAnswer = !!(window.__qaCard && window.__qaCard.isAnswerText && window.__qaCard.isAnswerText(text));
    return (qaAnswer || att ? Promise.resolve("chat") : composerRouteOf(text)).then(function(route){ return route === "plan" ? planTurn(text, turnId, userWrap, voice) : chatTurn(text, turnId, userWrap, voice); });
  }
  /* ---------- 对话持久化（Codex M14 接线）：后端历史加载 ----------
     倒序页反转成正序渲染；只渲染 user/assistant 文本；旁聊各自 conversationId 不串。 */
  function loadConvHistory(convId){
    if(!apiOn()){ return; }
    var id = convId || "main";
    if(id !== S.activeConv){ return; }
    var revision = ++historyLoadRevision;
    var reactionReadRevision = reactionRevision;
    TomorrowAPI.get("/api/tomorrow/messages?conversationId=" + encodeURIComponent(id) + "&limit=20&includeReactions=1").then(function(m){
      var items = (m && (m.items || m.messages)) || [];
      if(!items.length || revision !== historyLoadRevision || id !== S.activeConv || streaming){ return; }
      // Keep local plan controls and legacy IDs. Only a persisted message ID can identify the same turn.
      var rendered = new Map();
      $$(".msg[data-mid]", chatBody).forEach(function(w){ rendered.set(w.getAttribute("data-mid"), w); });
      var anchor = null, lastId = items[items.length - 1].id;
      items.forEach(function(it){
        if(!it || !it.id || !it.text || (it.role !== "assistant" && it.role !== "user")){ return; }
        if(reactionReadRevision === reactionRevision){ restoreMessageReactions(it, id); }
        var w = rendered.get(it.id);
        if(w && !w.hasAttribute("data-chat-pending")){ if(it.role === "user"){ markHistoryInterrupted(w, it, it.id === lastId); if(it.private){ w.setAttribute("data-nomem","1"); } } paintRxBadge(w); if(it.role === "assistant" && it.planRunId && !w._planLoading){ restorePlanCard(w,it.planRunId); } if(it.role === "assistant"){ rcRenderHistoryReceipts(w, it.receipts); } anchor = w; return; }
        var fresh = document.createElement("div");
        fresh.setAttribute("data-mid", it.id);
        fresh.className = it.role === "assistant" ? "msg bot" : "msg user";
        fresh.innerHTML = it.role === "assistant"
          ? '<div class="who"><span class="who-name">Tomorrow</span></div><div class="bubble"></div>'
          : '<div class="bubble"></div><span class="meta">你</span>';
        $(".bubble", fresh).textContent = it.text;
        if(it.role === "user"){ markHistoryInterrupted(fresh, it, it.id === lastId); if(it.private){ fresh.setAttribute("data-nomem","1"); } } /* 「这次聊天不记」的那几句刷新后也标出来 */
        if(it.role === "assistant"){
          if(it.mode === "rule"){ $(".who", fresh).insertAdjacentHTML("beforeend", '<span class="pro-tag">任务澄清</span>'); } else if(it.mode === "mock"){ $(".who", fresh).insertAdjacentHTML("beforeend", '<span class="pro-tag">演示回复 · 真实模型未启用</span>'); }
          attachFeedback(fresh, "chat_reply");
          if(it.planRunId){ restorePlanCard(fresh,it.planRunId); }
          if(Array.isArray(it.citations) && it.citations.length && window.SuiteCitations){ window.SuiteCitations.render(fresh, it.citations); }
          rcRenderHistoryReceipts(fresh, it.receipts);
        }
        paintRxBadge(fresh);
        if(w){ w.replaceWith(fresh); } else { chatBody.insertBefore(fresh, anchor); }
        anchor = fresh;
      });
      scrollDrawer();
    }).catch(function(){ /* 后端历史拉不到（离线/未接）→ 本机内容照常 */ });
  }
  function botBubble(messageId){
    var wrap = document.createElement("div");
    wrap.className = "msg";
    wrap.innerHTML = '<div class="who"><span class="tav" aria-hidden="true">' + tavInner() + '</span><span class="meta">Tomorrow · 刚刚</span></div>' +
      '<div class="bubble"><span class="typing" aria-hidden="true"><i></i><i></i><i></i></span><span class="txt"></span></div>';
    wrap._fbTarget = messageId ? null : "chat_reply";
    if(messageId){ wrap.setAttribute("data-mid", messageId); } else { ensureMsgId(wrap); }
    chatBody.appendChild(wrap); lastBotWrap = wrap; scrollDrawer();
    return { wrap: wrap, txt: $(".txt", wrap), typing: $(".typing", wrap),
      tag: function(t){ $(".who", wrap).insertAdjacentHTML("beforeend", '<span class="pro-tag">' + esc(t) + '</span>'); },
      done: function(t, withRetryText, turnId){
        if(this.typing.parentNode){ this.typing.remove(); }
        if(t !== undefined){ this.txt.textContent = t; }
        if(withRetryText){ addRetry(wrap, withRetryText, turnId); } else { attachFeedback(wrap, "chat_reply"); }
        setStatus(STATUS_IDLE); setAvatarState("idle"); scrollDrawer();
      } };
  }
  /* 05/11：断流 / 不可重试回执的恢复入口。
     继续=同一 turnId 重做这轮（后端按 turnId 幂等，不重复落盘）；重新发送=另起一轮新 turnId。
     只在没收到 turn.completed 的轮次上出现。 */
  function addChatRecovery(wrap, text, turnId){
    if(!wrap || !text){ return; }
    var old = wrap.querySelector(".chat-recovery");
    if(old){ old.parentNode.removeChild(old); }
    var row = document.createElement("div");
    row.className = "chat-recovery";
    function mk(label, tid){
      var btn = document.createElement("button");
      btn.className = "btn btn-ghost"; btn.type = "button"; btn.textContent = label;
      btn.addEventListener("click", function(){
        if(streaming){ return; }
        if(row.parentNode){ row.parentNode.removeChild(row); }
        serverRespond(text, tid);
      });
      row.appendChild(btn);
    }
    if(turnId){ mk("继续", turnId); }
    mk("重新发送", null);
    wrap.appendChild(row);
  }
  /* 05：断流轮次的可持久标记（刷新后由 rebindChat 重新挂恢复按钮），并清掉 DOM 的 pending */
  function markChatInterrupted(wrap, text, turnId){
    if(!wrap){ return; }
    wrap.classList.remove("streaming");
    wrap.removeAttribute("data-chat-pending");
    wrap.setAttribute("data-chat-interrupted", "1");
    if(text){ wrap.setAttribute("data-turn-text", text); }
    if(turnId){
      wrap.setAttribute("data-turn-id", turnId);
      /* 半截正文不是服务端消息：换个 data-mid，避免刷新时被当成已落盘那条而不补全 */
      wrap.setAttribute("data-mid", "interrupted-" + turnId + "-" + Date.now().toString(36));
    }
    if(!wrap.querySelector(".intr-tag")){
      var who = wrap.querySelector(".who");
      if(who){ who.insertAdjacentHTML("beforeend", '<span class="intr-tag">传输中断 · 未确认完成</span>'); }
    }
  }
  /* PF-05（呈现→反馈审计 2026-12-08）：服务端持久标记的断流轮次——刷新/换设备后重读历史也显示「传输中断」+ 恢复入口 */
  function markHistoryInterrupted(wrap, it, allowRecovery){
    if(!wrap || !it || it.interrupted !== true){ return; }
    var m = /^user-(.+)$/.exec(String(it.id || ""));
    if(m && chatBody.querySelector('.msg[data-chat-interrupted][data-turn-id="' + m[1] + '"]')){ return; } /* 本机快照已有标记，不重复 */
    wrap.setAttribute("data-chat-interrupted", "1");
    if(!wrap.querySelector(".intr-tag")){ var tag = document.createElement("span"); tag.className = "intr-tag"; tag.textContent = "传输中断 · 未确认完成"; wrap.appendChild(tag); }
    if(allowRecovery && m && it.text && !wrap.querySelector(".chat-recovery")){ addChatRecovery(wrap, it.text, m[1]); }
  }
  /* 11：不可重试回执只给核对入口（重读服务端历史），不重发同一 turnId */
  function addRefreshHistory(wrap, convId){
    var btn = document.createElement("button");
    btn.className = "btn btn-ghost"; btn.type = "button"; btn.textContent = "刷新核对"; btn.style.marginTop = "6px";
    btn.addEventListener("click", function(){
      if(streaming){ return; }
      btn.remove();
      loadConvHistory(convId || S.activeConv);
      showToast("已重新读取服务端历史，以服务端记录为准");
    });
    wrap.appendChild(btn);
  }
  function addRetry(wrap, text, turnId){
    var btn = document.createElement("button");
    btn.className = "btn btn-ghost"; btn.type = "button"; btn.textContent = "重试"; btn.style.marginTop = "6px";
    btn.addEventListener("click", function(){ if(streaming){ return; } btn.remove(); serverRespond(text, turnId); });
    wrap.appendChild(btn);
  }
  function doMemoryIntent(mi, said, userWrap){ var cmdTurn = said ? { conversationId: S.activeConv || "main", turnId: "turn-" + uuid(), utterance: said } : undefined; if(cmdTurn && userWrap){ userWrap.setAttribute("data-mid", "user-" + cmdTurn.turnId); } /* 12-10：本机气泡与服务端账本同 id，刷新后不重复显示 */ /* DSH 审计⑥：指令轮由服务端落进会话账本 */
    var b = botBubble(cmdTurn ? "assistant-" + cmdTurn.turnId : undefined);
    if(mi.kind === "fact"){
      if(!mi.fact){ b.done("记什么？你直接说一句，我帮你记着。"); return Promise.resolve("记什么？你直接说一句。"); }
      return apiSend("POST", "/api/tomorrow/memory", { text: mi.fact, scope:"global", source:"对话 · 你说的", turn: cmdTurn }).then(function(r){
        if(!r.ok){ var m = "没记上：" + apiErr(r) + "。什么都没改。"; b.done(m, "记住：" + mi.fact); return m; }
        var t = "好，记下了。";
        b.done(t); try { addMemoryUpdatedNote(b.wrap, { items: [{ factId: r.data && r.data.fact && r.data.fact.factId, text: mi.fact, op: "create" }] }); } catch(e){} /* 12-10 P1：「记住：」也走同一行回执（带撤销），不再说版本号/未核实这类系统话 */ logActivity("记忆 · 记下一条事实"); refreshMain(["page-memory"]); return t;
      });
    }
    if(!mi.topic){ b.done("哪件事以后别再提？说一下名字，我转进禁忌区（不删除，可恢复）。"); return Promise.resolve("哪件事以后别再提？"); }
    return apiSend("POST", "/api/tomorrow/taboos", { text: mi.topic, source:"你在对话里说别再提", turn: cmdTurn }).then(function(r){
      if(!r.ok){ var m = "没转成禁忌：" + apiErr(r) + "。什么都没改。"; b.done(m, mi.topic + "别再提了"); return m; }
      var t = "好，「" + mi.topic + "」转进禁忌区了——不删除，只是以后不拿它打扰你；想恢复，去记忆页点「恢复提醒」。";
      b.done(t); logActivity("记忆 · 把「" + mi.topic + "」转入禁忌"); refreshMain(["page-memory","page-today"]); return t;
    });
  }
  var serverAbort = null;

  /* 服务端错误原文 → 用户语言（内部术语「回执/预占/计费/reconciliation」绝不给用户看） */
  function humanizeServerError(msg){
    var s = String(msg || "").trim();
    if(!s){ return "刚才没接上，这次没成立"; }
    if(/回执|预占|计费|reconciliation|billing|对账/i.test(s)){ return "这次回复没有完整结束，暂未确认为完成。已收到的内容仅供参考，本轮用量还在核对，请稍后查看记录。"; }
    if(/timeout|超时|ETIMEDOUT/i.test(s)){ return "响应太久，这轮超时了"; } if(/预算|额度|quota/i.test(s)){ return "今天的对话额度用完了，明天再试（或找管理员调整）"; }
    if(/rate|限流|429|频繁/i.test(s)){ return "刚才请求太密，缓一下再来"; }
    if(/upstream|provider|模型/i.test(s)){ return "模型那边刚才没应答，这轮没成"; }
    if(/storage|sqlite|存储|database/i.test(s)){ return "存的时候出了点小状况"; }
    if(/unauthorized|401|403/i.test(s)){ return "这轮没通过身份校验，刷新一下再试"; }
    return "刚才出了点小状况，这轮没成";
  }

  /* ④ 工具回填多轮循环（第二批 ④，服务端 loop.warn/loop.hard_stop）——前端消费面：
     · loop.hard_stop：达 max_turns 硬停（服务端不再执行、不再调模型，兜底文案随 message.delta 到达）
       → 给这轮气泡挂「已达最大步骤，点击继续」按钮；点击重发一条「继续」（新 turnId、新一轮预算）。
     · loop.warn：同集工具重复（疑似原地打转）/ 逼近上限 —— 服务端记录后继续，前端只轻提示不打断；
       降级形态（downgraded:true + max_turns_exceeded）行为与硬停相同，同样给「点击继续」按钮。
     · loop.round：每轮工具执行边界（round/maxTurns/tools），已识别、不产生 UI。
     内部术语（round/maxTurns/tools）不进用户可见文案。 */
  function loopWarnText(data){
    var d = data || {};
    var round = Number(d.round) > 0 ? Number(d.round) : 0;
    var max = Number(d.maxTurns) > 0 ? Number(d.maxTurns) : 0;
    var near = round && max ? ("（第 " + round + "/" + max + " 轮）") : "";
    if(d.reason === "same_tool_repeat"){ return "这轮工具调用在重复（疑似原地打转），我先继续看看" + near; }
    if(d.reason === "approaching_limit"){ return "工具轮数快到上限了" + near; }
    if(d.reason === "max_turns_exceeded" && d.downgraded === true){ return "已达本轮工具步数上限，回一句「继续」我就接着做"; }
    return "本轮工具执行有提醒" + near;
  }
  function addLoopContinue(wrap){
    if(!wrap || wrap.querySelector('[data-loop-continue]')){ return null; }
    var row = document.createElement("div");
    row.className = "loop-continue";
    row.setAttribute("data-loop-continue", "1");
    var btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-primary";
    btn.textContent = "已达最大步骤，点击继续";
    btn.addEventListener("click", function(){
      if(streaming){ return; }
      if(row.parentNode){ row.parentNode.removeChild(row); }
      addUserMsg("继续");
      botReply("继续");
    });
    row.appendChild(btn);
    wrap.appendChild(row);
    scrollDrawer();
    return row;
  }
  /* 显式 handoff 消费（卡 D1）：SSE handoff 事件 → 该轮气泡挂「已交接给 <to 中文名>」轻提示行。
     to 中文名：tasks.create=任务助手 / documents.generate=文档助手 / memory.append=记忆助手 / chat.plain=普通聊天。
     正文照常经 message.delta 流式渲染（换 agent 后的回复），绝不拦截、绝不拼接；同一气泡重复交接只更新不堆行。 */
  var HANDOFF_TARGET_LABEL = { "tasks.create":"任务助手", "documents.generate":"文档助手", "memory.append":"记忆助手", "chat.plain":"普通聊天" };
  function handoffTargetLabel(target){
    var t = String(target || "").trim();
    return Object.prototype.hasOwnProperty.call(HANDOFF_TARGET_LABEL, t) ? HANDOFF_TARGET_LABEL[t] : t;
  }
  function addHandoffNote(wrap, data){
    if(!wrap){ return null; }
    var d = data || {};
    var to = handoffTargetLabel(d.to) || "对方";
    var row = wrap.querySelector('[data-handoff-note]');
    if(!row){
      row = document.createElement("div");
      row.className = "handoff-note";
      row.setAttribute("data-handoff-note", "1");
      wrap.appendChild(row);
    }
    row.textContent = "已交接给 " + to;
    scrollDrawer();
    return row;
  }
  /* 路由失败回执消费（卡 D2）：SSE route.failed 事件 → 挂「路由已停止（原因码）」提示行。
     事件字段 {target:null,hop,maxHops,via,status:'refused',routeId,reasonCode,reason,message}；
     reasonCode ∈ ak7-hop-limit-exceeded / ak7-handoff-loop / ak7-handoff-unknown-target。
     reason/message 绝不在此重复渲染——回执文案仍由服务端经 message.delta 说出口；同一气泡只更新一行。 */
  function addRouteFailedNote(wrap, data){
    if(!wrap){ return null; }
    var d = data || {};
    var row = wrap.querySelector('[data-route-failed-note]');
    if(!row){
      row = document.createElement("div");
      row.className = "route-failed-note";
      row.setAttribute("data-route-failed-note", "1");
      wrap.appendChild(row);
    }
    var code = String(d.reasonCode || "").trim().slice(0, 64);
    row.textContent = code ? ("路由已停止（" + code + "）") : "路由已停止";
    scrollDrawer();
    return row;
  }
  /* 记忆写入回执（DSH D3b · Today 文案 memoryUpdatedFromChat「记忆已更新：%s」，spec-L3-L6 §1.6.6）：
     SSE memory.updated {turnId, conversationId, via:'explicit', items:[{factId,text,op}]} → 该轮气泡下补一行；
     op=create →「记忆已更新：X」，op=duplicate →「早就记着了：X」（同一句本来就在记忆里，不重复写）。
     写入是真实副作用：失败/中断轮次也保留回执（与 handoff/route.failed 的进程态提示不同）；
     同一 factId 只显示一次，消息正文仍只由 message.delta 渲染，这里绝不碰 out/b.txt。 */
  function addMemoryUpdatedNote(wrap, data){
    if(!wrap){ return null; }
    var d = data || {};
    var items = Array.isArray(d.items) ? d.items : [];
    var shown = wrap._memUpdatedFacts || (wrap._memUpdatedFacts = []);
    var row = wrap.querySelector('[data-memory-updated-note]');
    var appended = null;
    items.forEach(function(it){
      var text = String((it && it.text) || "").trim();
      if(!text){ return; }
      var key = String((it && it.factId) || text);
      if(shown.indexOf(key) >= 0){ return; }
      shown.push(key);
      if(!row){
        row = document.createElement("div");
        row.className = "memory-updated-note";
        row.setAttribute("data-memory-updated-note", "1");
        wrap.appendChild(row);
      }
      var line = document.createElement("span");
      line.className = "mu-line";
      line.setAttribute("data-mem-fact", key);
      line.textContent = ((it && it.op === "duplicate") ? "早就记着了：" : "记忆已更新：") + text.replace(/用户的/g, "你的").replace(/用户/g, "你");
      row.appendChild(line);
      appended = line;
    });
    if(appended){ scrollDrawer(); }
    return appended;
  }

  /* 工作闭环回执卡（2026-12-14 批A）：SSE event.created/reminder.created/routine.created/artifact.created
     → 对应助手消息下渲染回执卡，只用事件数据（落库为准，不编）。
     纪律：chatBody 有 MutationObserver——卡片只 append 一次，状态更新写前比对，渲染幂等（同 id 不重复出卡）；
     流式失败/中断后已收回执卡保留（真实副作用，与 memory.updated 同口径），失败文案由既有失败态呈现，不假成功。 */
  var RC_WEEK = ["日", "一", "二", "三", "四", "五", "六"];
  function rcPad(n){ return (n < 10 ? "0" : "") + n; }
  /* Asia/Shanghai 墙钟部件（与 v4 zParts 同口径）：手机在别的时区也不错位 */
  function rcParts(ms){
    var o = {};
    new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", weekday: "short" })
      .formatToParts(new Date(ms)).forEach(function(p){ o[p.type] = p.value; });
    o.wd = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[o.weekday];
    return o;
  }
  function rcDayDiff(ms, nowMs){
    var a = rcParts(ms), n = rcParts(nowMs || Date.now());
    var key = function(x){ return Date.UTC(+x.year, +x.month - 1, +x.day); };
    return Math.round((key(a) - key(n)) / 864e5);
  }
  /* 日程时间：「12月15日（周二） 9:00」；allDay 只到日；解析不了返回空串（不编时间） */
  function rcFmtEventWhen(startIso, allDay){
    var ms = Date.parse(startIso || "");
    if(!isFinite(ms)){ return ""; }
    var p = rcParts(ms);
    var base = p.month + "月" + p.day + "日（周" + RC_WEEK[p.wd] + "）";
    if(allDay){ return base + " 全天"; }
    return base + " " + Number(p.hour) + ":" + p.minute + (Number(p.second) ? ":" + p.second : "");
  }
  /* 提醒时间：「明天 08:30 提醒你」/「今天 08:30 提醒你」/ 其余「12月20日（周日） 08:30 提醒你」 */
  function rcFmtFireAt(fireAtIso, nowMs){
    var ms = Date.parse(fireAtIso || "");
    if(!isFinite(ms)){ return ""; }
    var p = rcParts(ms), diff = rcDayDiff(ms, nowMs);
    var hm = rcPad(Number(p.hour)) + ":" + p.minute + (Number(p.second) ? ":" + p.second : "");
    if(diff === 0){ return "今天 " + hm + " 提醒你"; }
    if(diff === 1){ return "明天 " + hm + " 提醒你"; }
    if(diff === 2){ return "后天 " + hm + " 提醒你"; }
    return p.month + "月" + p.day + "日（周" + RC_WEEK[p.wd] + "） " + hm + " 提醒你";
  }
  /* 定时任务 schedule → 人话（与服务端 scheduleText 同口径；事件带 scheduleText 时优先用它） */
  function rcScheduleText(routine){
    var r = routine || {};
    if(r.scheduleText){ return String(r.scheduleText); }
    var s = r.schedule || {}, at = String(s.at || "");
    if(s.type === "daily"){ return "每天 " + at; }
    if(s.type === "weekly"){
      var days = Array.isArray(s.days) ? s.days : [];
      if(days.length === 7){ return "每天 " + at; }
      if(days.join(",") === "1,2,3,4,5"){ return "工作日 " + at; }
      return "每周" + days.map(function(d){ return RC_WEEK[d] || ""; }).join("、") + " " + at;
    }
    if(s.type === "monthly"){ return "每月 " + (s.day || "") + " 号 " + at; }
    if(s.type === "once"){ return (s.date || "") + " " + at; }
    return at;
  }
  function rcRepeatText(repeat){
    var r = String(repeat || "");
    if(!r){ return ""; }
    if(/FREQ=DAILY/.test(r)){ return "每天重复"; }
    if(/FREQ=WEEKLY/.test(r)){ return "每周重复"; }
    if(/FREQ=MONTHLY/.test(r)){ return "每月重复"; }
    if(/FREQ=YEARLY/.test(r)){ return "每年重复"; }
    return "重复";
  }
  function rcReminderText(reminders){
    var list = Array.isArray(reminders) ? reminders : [];
    if(!list.length){ return ""; }
    var mins = list.map(function(x){ return Number(x && x.minutesBefore) || 0; });
    return mins.map(function(m){ return m > 0 ? ("提前 " + m + " 分钟提醒") : "准点提醒"; }).join("、");
  }
  /* 产物去重键：优先 hash，其次 downloadUrl/previewUrl 里的 hash 段，最后整 URL */
  function rcArtifactKey(d){
    var x = d || {};
    if(x.hash){ return "h:" + x.hash; }
    var url = String(x.downloadUrl || x.previewUrl || "");
    var m = /\/artifacts\/([A-Za-z0-9_-]{8,128})/.exec(url);
    return m ? ("h:" + m[1]) : (url ? ("u:" + url) : "");
  }
  function rcSetText(el, text){ if(el && el.textContent !== text){ el.textContent = text; } }
  function rcCard(wrap, kind, key){
    if(!wrap || !key){ return null; }
    var sel = '[data-receipt="' + kind + '"][data-receipt-key="' + key.replace(/"/g, "") + '"]';
    var card = wrap.querySelector(sel);
    if(card){ return card; }
    card = document.createElement("div");
    card.className = "rc-card rc-" + kind;
    card.setAttribute("data-receipt", kind);
    card.setAttribute("data-receipt-key", key);
    wrap.appendChild(card);
    return card;
  }
  function rcHead(card, icon, title, sub){
    var head = card.querySelector(".rc-head");
    if(!head){
      head = document.createElement("div"); head.className = "rc-head";
      head.innerHTML = '<span class="rc-ic" aria-hidden="true"></span><span class="rc-main"><b class="rc-title"></b><small class="rc-sub"></small></span>';
      card.appendChild(head);
    }
    rcSetText(head.querySelector(".rc-ic"), icon);
    rcSetText(head.querySelector(".rc-title"), title);
    rcSetText(head.querySelector(".rc-sub"), sub || "");
    return head;
  }
  function rcActions(card){
    var row = card.querySelector(".rc-actions");
    if(!row){ row = document.createElement("div"); row.className = "rc-actions"; card.appendChild(row); }
    return row;
  }
  function rcBtn(row, label, cls, act){
    var b = document.createElement("button");
    b.type = "button"; b.className = "btn " + (cls || "btn-ghost") + " rc-btn";
    if(act){ b.setAttribute("data-rc-act", act); }
    b.textContent = label;
    row.appendChild(b);
    return b;
  }
  function rcNote(card, text){
    var n = card.querySelector(".rc-note");
    if(!n){ n = document.createElement("p"); n.className = "rc-note"; n.setAttribute("role", "status"); card.appendChild(n); }
    rcSetText(n, text || "");
    n.hidden = !text;
    return n;
  }
  /* 刷新相关缓存：日程区（我的页 schedCard）/ 定时任务区（任务页 v4Routines）/ 记忆页。
     各模块暴露的刷新钩子缺失时静默跳过（进入页面时既有逻辑会重拉），不报错。 */
  function rcRefreshSched(){ try { if(typeof window.__tmRefreshSched === "function"){ window.__tmRefreshSched(); } } catch(_){} }
  function rcRefreshRoutines(){ try { if(typeof window.__v4RefreshRoutines === "function"){ window.__v4RefreshRoutines(); } } catch(_){} }
  function rcRefreshMemory(){
    try { refreshMain(["page-memory"]); } catch(_){}
    try { if(typeof renderFacts === "function"){ renderFacts(); } } catch(_){}
    try { if(typeof renderTaboos === "function"){ renderTaboos(); } } catch(_){}
  }

  /* Phase 1.5B：回执卡上的日程写操作（设提醒 / 删除）必须带 expectedVersion（CAS）。
     - 新卡 / 新回执：addEventReceipt 从 ev.version 写 data-rc-event-version。
     - 设提醒：每次都先 GET 当前事件，拿到当前 reminders 与 version，再把 min 合并去重排序后整体 PATCH（绝不拿卡片旧快照覆盖当前提醒）。
     - 旧缓存卡 / 历史回执没有版本：不猜版本、不省略参数，先 GET 当前事件；删除用当前 version 只写一次；不循环重试。
     - 超过 5 条上限 / 数据非法 → 不写并明确提示；已有同一 min → no-op 成功。
     - 409 → 清掉卡上的 data-rc-event-version（下次重新 GET）、明确提示刷新，不谎称成功；成功文案保持不变。 */
  var RC_EVENT_CONFLICT_TEXT = "日程已被别处修改，请刷新后再试";
  var RC_REMINDER_MAX_COUNT = 5;
  var RC_REMINDER_MAX_MINUTES = 7 * 24 * 60;
  function rcPositiveVersion(value){
    var n = typeof value === "number" ? value : (typeof value === "string" && /^[1-9]\d*$/.test(value) ? Number(value) : NaN);
    return Number.isSafeInteger(n) && n >= 1 ? n : null;
  }
  function rcCardEventVersion(card){
    var raw = card && card.getAttribute ? card.getAttribute("data-rc-event-version") : null;
    return raw === null || raw === "" ? null : rcPositiveVersion(raw);
  }
  function rcCardSetEventVersion(card, ev){
    var v = ev ? rcPositiveVersion(ev.version) : null;
    if(card && card.setAttribute && v !== null){ card.setAttribute("data-rc-event-version", String(v)); }
    return v;
  }
  function rcCardClearEventVersion(card){
    if(card && typeof card.removeAttribute === "function"){ card.removeAttribute("data-rc-event-version"); }
  }
  /* 读当前事件（清 GET 缓存后）：设提醒要拿当前 reminders；删除在卡片无版本时也用它拿当前 version。 */
  function rcFetchCurrentEvent(id){
    try { if(TomorrowAPI && typeof TomorrowAPI.invalidate === "function"){ TomorrowAPI.invalidate(); } } catch(_){}
    return apiSend("GET", "/api/tomorrow/events/" + encodeURIComponent(id)).then(function(res){
      return res && res.ok && res.data && res.data.object === "event" ? res.data.event : null;
    }, function(){ return null; });
  }
  function rcResolveEventVersion(card, id){
    var known = rcCardEventVersion(card);
    if(known !== null){ return Promise.resolve(known); }
    return rcFetchCurrentEvent(id).then(function(ev){
      return ev ? rcCardSetEventVersion(card, ev) : null;
    });
  }
  /* 当前事件的 reminders → 去重升序的合法分钟数数组；非数组（null/undefined 视作空）/ 非整数 / 越界 → null（视为非法，不写）。 */
  function rcReminderMins(ev){
    if(!ev || ev.reminders === undefined || ev.reminders === null){ return []; }
    if(!Array.isArray(ev.reminders)){ return null; }
    var out = [];
    for(var i = 0; i < ev.reminders.length; i += 1){
      var item = ev.reminders[i];
      var n = typeof item === "number" ? item : (item && typeof item.minutesBefore === "number" ? item.minutesBefore : NaN);
      if(!Number.isInteger(n) || n < 0 || n > RC_REMINDER_MAX_MINUTES){ return null; }
      if(out.indexOf(n) < 0){ out.push(n); }
    }
    out.sort(function(a, b){ return a - b; });
    return out;
  }
  function rcFinishReminderAdded(card, picker, min){
    if(picker){ picker.hidden = true; }
    var rb = card.querySelector('[data-rc-act="remind"]'); if(rb){ rb.hidden = true; }
    rcNote(card, "已设提醒：提前 " + min + " 分钟");
  }
  /* 设提醒（合并当前 reminders，不覆盖）：每次先 GET 当前事件 → 用它当前的 reminders + version；
     min 已存在 → no-op 成功；合并后 >5 或当前/入参非法 → 不写并明确提示；否则 PATCH 合并后的 reminders + 当前 version。
     409：清掉卡上版本（下次重新 GET）并提示刷新，不循环重试。 */
  function rcAddReminderFromCard(card, evId, min, picker){
    function enablePicker(){
      if(picker){ Array.prototype.forEach.call(picker.querySelectorAll("button"), function(x){ x.disabled = false; }); }
    }
    function fail(text){ enablePicker(); rcNote(card, text); }
    if(!Number.isInteger(min) || min < 0 || min > RC_REMINDER_MAX_MINUTES){
      fail("提醒分钟数不合法，提醒没设上，请重试。");
      return Promise.resolve(null);
    }
    rcNote(card, "正在给你设提醒…");
    return rcFetchCurrentEvent(evId).then(function(ev){
      if(!ev){ fail("没读到这条日程的最新版本，提醒没设上，请刷新后再试。"); return null; }
      var curVer = rcPositiveVersion(ev.version);
      rcCardSetEventVersion(card, ev);
      if(curVer === null){ fail("没读到这条日程的最新版本，提醒没设上，请刷新后再试。"); return null; }
      var current = rcReminderMins(ev);
      if(current === null){ fail("这条日程的提醒数据异常，提醒没设上；请到日程里看看或刷新后再试。"); return null; }
      var existingSame = current.indexOf(min) >= 0;
      var merged = existingSame ? current.slice() : current.concat([min]).sort(function(a, b){ return a - b; });
      if(merged.length > RC_REMINDER_MAX_COUNT){
        fail("一条日程最多设 " + RC_REMINDER_MAX_COUNT + " 条提醒，这条已有 " + current.length + " 条；这次没加上，请先到日程里删掉一条再试。");
        return null;
      }
      if(existingSame){
        rcFinishReminderAdded(card, picker, min);
        return ev;
      }
      return apiSend("PATCH", "/api/tomorrow/events/" + encodeURIComponent(evId), { reminders: merged, expectedVersion: curVer }).then(function(res){
        if(res && res.ok && res.data && res.data.object === "event" && res.data.event){
          rcFinishReminderAdded(card, picker, min);
          rcCardSetEventVersion(card, res.data.event);
          try { TomorrowAPI.invalidate(); } catch(_){}
          rcRefreshSched();
          return res.data.event;
        }
        enablePicker();
        if(res && res.status === 409){
          rcCardClearEventVersion(card);
          rcNote(card, RC_EVENT_CONFLICT_TEXT);
          try { TomorrowAPI.invalidate(); } catch(_){}
          rcRefreshSched();
          return null;
        }
        rcNote(card, "提醒没设上，点上面的分钟数再试一次。");
        return null;
      });
    }).catch(function(){
      fail("提醒没设上，点上面的分钟数再试一次。");
    });
  }
  /* 删除回执卡对应日程：版本取卡片已知值或 GET 当前事件；409 清掉卡上版本（下次重新 GET）并提示刷新。 */
  function rcDeleteEventFromCard(card, delId, btn){
    function restoreBtn(){
      btn.removeAttribute("data-rc-armed"); btn.disabled = false; rcSetText(btn, "删除");
    }
    return rcResolveEventVersion(card, delId).then(function(evVer){
      if(evVer === null){
        restoreBtn();
        rcNote(card, "没读到这条日程的最新版本，没删掉，请刷新后再试。");
        return null;
      }
      return apiSend("DELETE", "/api/tomorrow/events/" + encodeURIComponent(delId) + "?expectedVersion=" + encodeURIComponent(String(evVer))).then(function(res){
        if(res && res.ok){
          rcNote(card, "已删除这条日程。");
          Array.prototype.forEach.call(card.querySelectorAll(".rc-actions button"), function(x){ x.disabled = true; });
          try { TomorrowAPI.invalidate(); } catch(_){}
          rcRefreshSched();
          return true;
        }
        restoreBtn();
        if(res && res.status === 409){
          rcCardClearEventVersion(card);
          rcNote(card, RC_EVENT_CONFLICT_TEXT);
          try { TomorrowAPI.invalidate(); } catch(_){}
          rcRefreshSched();
          return false;
        }
        rcNote(card, "没删掉，稍后再试。");
        return false;
      });
    }).catch(function(){
      restoreBtn();
      rcNote(card, "没删掉，稍后再试。");
    });
  }

  function addEventReceipt(wrap, data){
    var ev = (data && data.event) || {};
    if(!wrap || !ev.id){ return null; }
    var card = rcCard(wrap, "event", "event:" + ev.id);
    if(card.dataset.rcDone){ return card; }
    card.dataset.rcDone = "1";
    card.setAttribute("data-rc-event-id", String(ev.id));
    var evVer = rcPositiveVersion(ev.version);
    if(evVer !== null){ card.setAttribute("data-rc-event-version", String(evVer)); }
    if(ev.start){ card.setAttribute("data-rc-start", String(ev.start)); }
    var when = rcFmtEventWhen(ev.start, ev.allDay === true);
    var meta = [when, ev.location ? String(ev.location) : "", rcRepeatText(ev.repeat), rcReminderText(ev.reminders)].filter(Boolean).join(" · ");
    rcHead(card, "🗓", String(ev.title || "日程"), meta);
    var row = rcActions(card);
    var hasReminder = Array.isArray(ev.reminders) && ev.reminders.length > 0;
    if(!hasReminder && apiOn()){
      var remindBtn = rcBtn(row, "提前提醒", "btn-primary", "remind");
      var picker = document.createElement("div");
      picker.className = "rc-picker"; picker.hidden = true;
      picker.setAttribute("role", "group"); picker.setAttribute("aria-label", "提前多久提醒你");
      [10, 15, 30].forEach(function(min){
        var opt = rcBtn(picker, "提前 " + min + " 分钟", min === 15 ? "btn-primary" : "btn-ghost", "remind-min");
        opt.setAttribute("data-rc-min", String(min));
      });
      card.appendChild(picker);
    }
    var viewBtn = rcBtn(row, "查看日程", null, "view-sched");
    if(apiOn()){
      var delBtn = rcBtn(row, "删除", null, "delete");
    }
    scrollDrawer();
    return card;
  }

  function addReminderReceipt(wrap, data){
    var d = data || {};
    if(!wrap || !d.eventId){ return null; }
    var card = rcCard(wrap, "reminder", "reminder:" + d.eventId + ":" + (d.minutesBefore || 0));
    if(card.dataset.rcDone){ return card; }
    card.dataset.rcDone = "1";
    var fire = rcFmtFireAt(d.fireAt);
    rcHead(card, "⏰", String(d.title || "提醒"), fire || "已设提醒");
    scrollDrawer();
    return card;
  }

  function addRoutineReceipt(wrap, data){
    var rt = (data && data.routine) || {};
    if(!wrap || !rt.id){ return null; }
    var card = rcCard(wrap, "routine", "routine:" + rt.id);
    if(card.dataset.rcDone){ return card; }
    card.dataset.rcDone = "1";
    var when = rcScheduleText(rt);
    rcHead(card, "🔁", String(rt.title || "定时任务"), when ? (when + (rt.enabled === false ? " · 已暂停" : "")) : "");
    var row = rcActions(card);
    var viewBtn = rcBtn(row, "查看定时任务", null, "view-routines");
    scrollDrawer();
    return card;
  }

  function addArtifactReceipt(wrap, data){
    var d = data || {};
    var key = rcArtifactKey(d);
    if(!wrap || !key){ return null; }
    /* 文本标记卡已存在（fileCards 先跑）→ 只补元数据到那张卡，不出第二张 */
    var hash = key.indexOf("h:") === 0 ? key.slice(2) : "";
    if(hash){
      var links = wrap.querySelectorAll(".v4-file a[href]");
      for(var i = 0; i < links.length; i++){
        if(String(links[i].getAttribute("href") || "").indexOf("/artifacts/" + hash) >= 0){
          var small = links[i].closest(".v4-file").querySelector("small");
          var extra = rcArtifactMeta(d);
          if(small && extra && small.textContent.indexOf(extra) < 0){
            rcSetText(small, small.textContent + " · " + extra);
          }
          return links[i].closest(".v4-file");
        }
      }
    }
    var card = rcCard(wrap, "artifact", "artifact:" + key);
    if(card.dataset.rcDone){ return card; }
    card.dataset.rcDone = "1";
    if(hash){ card.setAttribute("data-artifact-hash", hash); }
    var isVisual = d.kind === "visual" || (!d.kind && !!d.previewUrl && !/\.docx/i.test(String(d.filename || "")));
    var name = String(d.filename || d.title || (isVisual ? "可视化页面" : "生成的文件"));
    var meta = [(isVisual ? "可视化页面" : "文档"), rcArtifactMeta(d)].filter(Boolean).join(" · ");
    rcHead(card, isVisual ? "◫" : "⤓", name, meta);
    var row = rcActions(card);
    var url = isVisual ? (d.previewUrl || d.downloadUrl) : (d.downloadUrl || d.previewUrl);
    if(url && /^\//.test(String(url))){
      var a = document.createElement("a");
      a.className = "btn btn-primary rc-btn rc-open";
      a.href = String(url);
      a.textContent = isVisual ? "打开" : "下载";
      if(isVisual){ a.target = "_blank"; a.rel = "noopener noreferrer"; }
      else if(d.filename){ a.setAttribute("download", String(d.filename)); }
      row.appendChild(a);
    }
    scrollDrawer();
    return card;
  }
  function rcArtifactMeta(d){
    var parts = [];
    if(d && typeof d.sourcesCount === "number"){ parts.push("依据 " + d.sourcesCount + " 条来源"); }
    var gaps = d && Array.isArray(d.gaps) ? d.gaps.length : 0;
    if(gaps > 0){ parts.push("待补 " + gaps + " 处"); }
    if(d && d.docVersion){ parts.push("第 " + d.docVersion + " 版"); }
    if(d && d.taskId){ parts.push("在任务里"); }
    else if(d && d.projectId){ parts.push("在项目里"); }
    return parts.join(" · ");
  }
  /* 供整合阶段自测/复用：纯函数口径与卡片一致 */
  /* R1 事件委托：回执卡按钮统一在 chatBody 上处理——刷新/切会话从 conv.html 快照恢复的卡
     没有 addEventListener，委托照样能点；旧快照无 data-rc-act 时按按钮文案推断动作，
     eventId 从 data-receipt-key（event:<id>）解析。产物打开/下载是原生链接，本就不依赖监听。 */
  function rcCardEventId(card){
    var id = card.getAttribute("data-rc-event-id");
    if(id){ return id; }
    var m = /^event:(.+)$/.exec(card.getAttribute("data-receipt-key") || "");
    return m ? m[1] : "";
  }
  function rcActOf(btn){
    var act = btn.getAttribute("data-rc-act");
    if(act){ return act; }
    var t = (btn.textContent || "").trim();
    if(t === "提前提醒"){ return "remind"; }
    if(/^提前 \d+ 分钟$/.test(t)){ return "remind-min"; }
    if(t === "查看日程"){ return "view-sched"; }
    if(t === "删除" || t === "确认删除？"){ return "delete"; }
    if(t === "查看定时任务"){ return "view-routines"; }
    return "";
  }
  if(typeof document !== "undefined" && typeof chatBody !== "undefined" && chatBody && chatBody.addEventListener){
    chatBody.addEventListener("click", function(e){
      var btn = e.target && e.target.closest ? e.target.closest(".rc-card button") : null;
      if(!btn || btn.disabled){ return; }
      var card = btn.closest(".rc-card");
      var act = rcActOf(btn);
      if(!card || !act){ return; }
      if(act === "remind"){
        var picker = card.querySelector(".rc-picker");
        if(picker){ picker.hidden = !picker.hidden; }
        return;
      }
      if(act === "remind-min"){
        var min = Number(btn.getAttribute("data-rc-min")) || Number((btn.textContent.match(/\d+/) || [])[0]) || 15;
        var evId = rcCardEventId(card);
        if(!evId){ rcNote(card, "这条日程的记录不完整，没法设提醒，去日程里看看。"); return; }
        var picker2 = card.querySelector(".rc-picker");
        if(picker2){ Array.prototype.forEach.call(picker2.querySelectorAll("button"), function(x){ x.disabled = true; }); }
        rcAddReminderFromCard(card, evId, min, picker2);
        return;
      }
      if(act === "view-sched"){
        goTab("mine");
        try { if(typeof window.__tmOpenSchedDay === "function"){ window.__tmOpenSchedDay(card.getAttribute("data-rc-start") || null); } } catch(_){}
        setTimeout(function(){ var c = document.getElementById("schedCard"); if(c && c.scrollIntoView){ c.scrollIntoView({ block: "start" }); } }, 80);
        return;
      }
      if(act === "delete"){
        if(btn.getAttribute("data-rc-armed") !== "1"){
          btn.setAttribute("data-rc-armed", "1"); rcSetText(btn, "确认删除？");
          setTimeout(function(){ btn.removeAttribute("data-rc-armed"); rcSetText(btn, "删除"); }, 4000);
          return;
        }
        var delId = rcCardEventId(card);
        if(!delId){ rcNote(card, "这条日程的记录不完整，没法在这里删，去日程里看看。"); return; }
        btn.disabled = true;
        rcDeleteEventFromCard(card, delId, btn);
        return;
      }
      if(act === "view-routines"){
        goTab("tasks");
        rcRefreshRoutines();
        setTimeout(function(){
          var box = document.getElementById("v4Routines");
          if(box){
            box.dataset.open = "1";
            var det = box.querySelector("details"); if(det){ det.open = true; }
            if(box.scrollIntoView){ box.scrollIntoView({ block: "start" }); }
          }
        }, 120);
      }
    });
  }
  /* P1-C 历史回执：messages items 带 receipts（kind + 完整字段，见 createReceiptCollector），
     按 kind 适配回现有渲染；rcCard 幂等键防重复，产物与文本标记卡按 hash 去重（addArtifactReceipt 内置）。 */
  function rcRenderHistoryReceipts(wrap, receipts){
    if(!wrap || !Array.isArray(receipts)){ return; }
    var memItems = receipts.filter(function(r){ return r && (r.kind === "memory" || r.kind === "taboo") && r.text; })
      .filter(function(r){ return !wrap.querySelector('[data-mem-fact="' + String(r.factId || r.text).replace(/"/g, "") + '"]'); });
    if(memItems.length){ addMemoryUpdatedNote(wrap, { items: memItems }); }
    receipts.forEach(function(r){
      if(!r || typeof r !== "object"){ return; }
      if(r.kind === "event" && r.eventId){
        addEventReceipt(wrap, { event: { id: r.eventId, title: r.title, start: r.start, end: r.end, allDay: r.allDay === true,
          location: r.location, repeat: r.repeat, reminders: Array.isArray(r.reminders) ? r.reminders : [] } });
      } else if(r.kind === "reminder" && r.eventId){
        addReminderReceipt(wrap, { eventId: r.eventId, title: r.title, minutesBefore: r.minutesBefore, fireAt: r.fireAt });
      } else if(r.kind === "routine" && r.routineId){
        addRoutineReceipt(wrap, { routine: { id: r.routineId, title: r.title, schedule: r.schedule, scheduleText: r.scheduleText, enabled: r.enabled } });
      } else if(r.kind === "artifact" && (r.hash || r.downloadUrl || r.previewUrl)){
        addArtifactReceipt(wrap, { hash: r.hash, kind: r.kind2 || null, title: r.title, template: r.template,
          filename: r.filename, downloadUrl: r.downloadUrl, previewUrl: r.previewUrl,
          gaps: r.gaps, sourcesCount: r.sourcesCount, docVersion: r.docVersion, taskId: r.taskId, projectId: r.projectId });
      }
    });
  }
  if(typeof window !== "undefined"){ window.__tmReceipts = { fmtEventWhen: rcFmtEventWhen, fmtFireAt: rcFmtFireAt, scheduleText: rcScheduleText, artifactKey: rcArtifactKey, artifactMeta: rcArtifactMeta }; }

  function chatTurn(text, turnId, userWrap, voice){
    var tid = turnId || ("turn-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6));
    historyLoadRevision++;
    if(userWrap){ userWrap.setAttribute("data-mid", "user-" + tid); }
    var b = botBubble("assistant-" + tid);
    b.wrap.setAttribute("data-chat-pending", "1");
    /* 05：先记下本轮原文与 turnId，刷新时若快照停在 pending 可还原成「传输中断」+ 恢复按钮 */
    b.wrap.setAttribute("data-turn-text", text);
    b.wrap.setAttribute("data-turn-id", tid);
    streaming = true; streamWrap = b.wrap; streamDoneCb = null; refreshSend();
    setStatus("正在回复…"); setAvatarState("thinking");
    var ctl = new AbortController(); serverAbort = ctl;
    if(voice){ voice.controller = ctl; }
    // Codex M14 接线：conversationId=当前会话（主/旁聊隔离）；turnId 复用=同轮重试（后端不重复落盘）
    var convId = voice ? voice.conversationId : (S.activeConv || "main");
    var model = null, out = "", gotDelta = false, completed = false, pendingEmotion = null;
    var emotionCue = $("#emotionCue"); if(emotionCue){ emotionCue.hidden = true; }
    $$(".tav").forEach(function(avatar){ avatar.removeAttribute("data-emotion"); avatar.style.boxShadow = ""; });
    /* 内测承诺兑现（GPT 对齐 2026-12-03）：文档产出类请求开工具（生成文档），其余保持 noTools。⑩ isViz 同词三路统一（2026-12-06）：报告/汇报/简报族统一走服务端并开工具（动词表补 交/写/翻译/整理/汇报/总结，裸"汇报一下/总结一下"也开）；不全局打开所有工具——只开放文档生成路径。 */
    var wantsDoc = /(?:做|生成|给我|要|整|来|弄|交|写|翻译|整理|汇报|总结)[^。！？]{0,14}(?:PPT|ppt|幻灯片|演示文稿|文档|表格|Excel|PDF|pdf|周报|月报|季报|日报|报告|简报|早报|汇报|纪要|总结|清单|方案|可视化)/.test(text) || /^(?:PPT|ppt|文档|表格|Excel|PDF|pdf)/.test(text) || /(?:^|[。！？，、])\s*(?:汇报|总结|整理)[一下]?(?:吧)?\s*$/.test(text);
    /* 5a 修复（QA）：提问类消息（"问我/问你/问几个"）也开工具——模型需要 ask_user 才能出问答卡。 */
    var wantsAsk = /(?:问我|问你|问几个)/.test(text);
    return apiStream("POST", TomorrowAPI.endpoints.chat, { text: text, noTools: !(wantsDoc || wantsAsk), conversationId: convId, turnId: tid, channel: voice ? "voice" : undefined, attachments: !voice && window.__v4TakeAttach ? window.__v4TakeAttach(userWrap) : undefined, noMemory: !voice && window.__v4NoMem ? window.__v4NoMem(convId, userWrap) : undefined }, ctl.signal).then(function(resp){
      if(!resp.ok || !resp.body){
        return resp.json().catch(function(){ return {}; }).then(function(j){
          var he = new Error(j.message || ("聊天请求失败（" + resp.status + "）"));
          he.chatHttp = true; he.status = resp.status;
          throw he;
        });
      }
      return sseConsume(resp, function(ev, data){
        if(ev === "turn.started"){ model = data.model || null; if(window.__qaCard && window.__qaCard.onTurnStarted){ try { window.__qaCard.onTurnStarted(data); } catch(_) {} } }
        else if(ev === "turn.completed" && data.turnId === tid){
          /* 流式完成：把结构化内容渲染成组件（KPI/清单/表格） */
          /* 先处理代码块（观感最差的问题优先）；有代码块就不再结构化，避免互相覆盖 */
          try {
            if(renderCodeBlocks(b.txt, out)){ b.txt.setAttribute('data-codefold', '1'); }
            else if(renderStructured(b.txt, out)){ b.txt.setAttribute('data-structured', '1'); }
          } catch(_) {}

          /* 05：只有这个事件（服务端确认完成）才允许进入完成态（落缓存 / 反馈 / 朗读） */
          completed = true;
          if(pendingEmotion && S.activeConv === convId){ showEmotionCue(pendingEmotion); }
          if(data.messageId){ b.wrap.setAttribute("data-mid", data.messageId); }
          b.wrap.removeAttribute("data-chat-pending"); b.wrap._fbTarget = "chat_reply";
        }
        else if(ev === "emotion.updated" && data.turnId === tid && S.activeConv === convId && !ctl.signal.aborted){
          pendingEmotion = data.emotion;
          if(completed){ showEmotionCue(pendingEmotion); }
        }
        else if(ev === "message.delta"){
          if(!gotDelta){ gotDelta = true; if(b.typing.parentNode){ b.typing.remove(); } b.wrap.classList.add("streaming"); if(streamWrap === b.wrap){ setAvatarState("speaking"); } }
          out += data.delta || ""; b.txt.textContent = out; scrollDrawer();
        }
        else if(ev === "clarify.asks"){
          /* 11b QA 卡 v2（独立文件 public/qa/qa-card.js）：带 askId 的 v2 结构走新问答卡（分页/多选/其他/跳过/结构化回传）；
             其余（开关关/未落记录）照旧走 renderClarifyAsks 选项卡。 */
          try { if(window.__qaCard && data && data.version === 2 && data.questions && data.askId){ window.__qaCard.render(data, b, { scrollDrawer: scrollDrawer, showToast: showToast }); } else { renderClarifyAsks(data, b); } } catch(_) {}
        }
        else if(ev === "tool.refused"){ out += "\n（这个动作要你确认后走任务链，没有直接执行）"; b.txt.textContent = out; }
        else if(ev === "tool.result" && data && data.suite === true){ if(window.SuiteCitations){ window.SuiteCitations.tool(b.wrap, data); } } else if(ev === "citations"){ if(window.SuiteCitations){ window.SuiteCitations.render(b.wrap, data && data.citations); } } else if(ev === "suite.fallback"){ if(window.SuiteCitations){ window.SuiteCitations.fallback(b.wrap, data); } }
        else if(ev === "loop.hard_stop"){
          /* ④ 硬停（默认开，fail-closed）：服务端已达 max_turns 且模型仍要工具——不再执行、不再调模型，
             兜底文案随后经 message.delta 到达。这里只追加「已达最大步骤，点击继续」按钮，不碰正文渲染。 */
          addLoopContinue(b.wrap);
        }
        else if(ev === "loop.warn"){
          /* ④ 轻提示：重复工具 / 接近上限——服务端记录后继续，前端不打断。
             降级形态（downgraded:true + max_turns_exceeded）与硬停同行为：也挂「点击继续」按钮。 */
          var warnData = data || {};
          if(warnData.downgraded === true && warnData.reason === "max_turns_exceeded"){ addLoopContinue(b.wrap); }
          if(S.activeConv === convId && !ctl.signal.aborted){ showToast(loopWarnText(warnData)); }
        }
        else if(ev === "loop.round"){ /* ④ 已识别：每轮工具执行边界（round/maxTurns/tools），不产生 UI */ }
        else if(ev === "task.completed"){
          /* ⑫ 聊天里标完成（后端盖戳 {taskId,name,via}）：刷新任务页 + 今天页，卡片/任务跟着变 */
          refreshMain(["page-tasks","page-today"]);
        }
        else if(ev === "handoff"){
          /* 卡 D1：工具轮决定交接 → 服务端换 agent 上下文重跑。挂「已交接给 <to 中文名>」轻提示；
             后续正文照常经 message.delta 流式渲染。 */
          addHandoffNote(b.wrap, data || {});
        }
        else if(ev === "route.failed"){
          /* 卡 D2：路由失败回执（四不变量显式拒绝）→ 挂「路由已停止（原因码）」提示行。
             回执文案仍由服务端经 message.delta 说出口——正文渲染路径零改动、不重复渲染。 */
          addRouteFailedNote(b.wrap, data || {});
        }
        else if(ev === "turn.failed"){
          /* 11：服务端回执带 retryable，错误对象保留回执，交给 catch 按真实响应呈现 */
          var fe = new Error(data.message || "模型回复失败");
          fe.chatFailed = true; fe.code = data.code || null; fe.serverMessage = data.message || "";
          fe.retryable = data.retryable !== false;
          throw fe;
        }
        else if(ev === "memory.admission"){
          if(data.turnId !== tid || S.activeConv !== convId || ctl.signal.aborted) return;
          if(data.ok === false){ showToast("记忆未抽成，可重发"); }
          /* 自动记忆由后端落库；前端不再挂待确认标签或红点。直写回执走 memory.updated。 */
        }
        else if(ev === "memory.updated"){
          /* D3b：明说「记住 X」→ 后端当场写入并发回执；在该轮气泡下补一行（op=create 新建 / duplicate 早就有）。
             批A：同步刷新记忆页缓存，新禁忌进「不再提」可见（不恢复确认卡/红点）。 */
          if(data.turnId !== tid || S.activeConv !== convId || ctl.signal.aborted) return;
          addMemoryUpdatedNote(b.wrap, data);
          rcRefreshMemory();
        }
        else if(ev === "event.created"){
          if(S.activeConv !== convId || ctl.signal.aborted) return;
          addEventReceipt(b.wrap, data);
          rcRefreshSched();
        }
        else if(ev === "reminder.created"){
          if(S.activeConv !== convId || ctl.signal.aborted) return;
          addReminderReceipt(b.wrap, data);
          rcRefreshSched();
        }
        else if(ev === "routine.created"){
          if(S.activeConv !== convId || ctl.signal.aborted) return;
          addRoutineReceipt(b.wrap, data);
          rcRefreshRoutines();
        }
        else if(ev === "artifact.created"){
          if(S.activeConv !== convId || ctl.signal.aborted) return;
          addArtifactReceipt(b.wrap, data);
          try { if(typeof window.__tmInvalidateMaterials === "function"){ window.__tmInvalidateMaterials(data && data.taskId, data && data.projectId); } } catch(_){}
        }
        else if(ev === "turn.cancelled"){ throw new Error("已停止生成"); }
      });
    }).then(function(){
      if(serverAbort === ctl){ serverAbort = null; }
      if(b.typing.parentNode){ b.typing.remove(); }
      /* 05：没收到 turn.completed（首段前断 / 首段后断）都算传输中断，绝不进完成态 */
      if(!completed){
        var ie = new Error("服务未完成本轮回复（传输中断）");
        ie.chatInterrupted = true;
        throw ie;
      }
      b.wrap.removeAttribute("data-chat-pending");
      b.wrap.removeAttribute("data-turn-text"); b.wrap.removeAttribute("data-turn-id");
      if(model?.requestMode === "rule"){ b.tag("任务澄清"); } else if(!model || model.requestMode !== "real"){ b.tag("演示回复 · 真实模型未启用"); }
      if(streamWrap === b.wrap){
        finishStream();
        if(S.activeConv === convId){ persistConv(convById(convId)); save(); }
        if(S.prefs.typeRead && !vsOpen){ speakText(out); }
      } else {
        b.wrap.classList.remove("streaming");
        if(b.wrap._fbTarget){ attachFeedback(b.wrap, b.wrap._fbTarget); }
      }
      return voice && (!model || !["real", "rule"].includes(model.requestMode)) ? "演示回复：" + out : out;
    }).catch(function(e){
      if(serverAbort === ctl){ serverAbort = null; }
      var aborted = ctl.signal.aborted;
      if(b.typing.parentNode){ b.typing.remove(); }
      b.wrap.classList.remove("streaming");
      b.wrap.removeAttribute("data-chat-pending"); /* 05：任何失败/中断都不把 DOM 留在 pending */
      var lcRow = b.wrap.querySelector('[data-loop-continue]'); /* ④ 失败/中断轮次不保留「点击继续」 */
      if(lcRow){ lcRow.remove(); }
      var hfRow = b.wrap.querySelector('[data-handoff-note]'); /* 卡 D1：失败/中断轮次不保留交接提示 */
      if(hfRow){ hfRow.remove(); }
      var rfRow = b.wrap.querySelector('[data-route-failed-note]'); /* 卡 D2：失败/中断轮次不保留路由失败提示 */
      if(rfRow){ rfRow.remove(); }
      var partial = (out || "").trim();
      var serverFailed = !!(e && e.chatFailed);
      var interrupted = !aborted && !serverFailed && (!!(e && e.chatInterrupted) || !!partial);
      var failText;
      if(aborted){
        failText = (partial ? partial + "\n\n" : "") + "（已停止生成）";
      } else if(serverFailed){
        if(e.retryable === false){
          /* 11：已响应但保存失败且不可重试 → 明说没保存成功，只给核对入口，不重发同一 turnId */
          failText = (partial ? partial + "\n\n" : "") + "这条没保存成功：" + humanizeServerError(e.serverMessage) + "。刷新核对记录，请勿立即重发。";
          addRefreshHistory(b.wrap, convId);
        } else {
          failText = (partial ? partial + "\n\n" : "") + "这条没处理成：" + humanizeServerError(e.serverMessage) + "。可以重试。";
          addRetry(b.wrap, text, tid);
        }
      } else if(interrupted){
        /* 05：断流 → 正文保留 + 标「传输中断」+ 恢复按钮；不写完成态、不朗读 */
        failText = (partial ? partial : "（这轮没有收到正文）") + "\n\n（传输中断：没有收到服务端的完成确认，这段正文没有算作完成，也没有朗读。可以继续或重新发送。）";
        markChatInterrupted(b.wrap, text, tid);
        addChatRecovery(b.wrap, text, tid);
      } else if(e && e.chatHttp){ /* 429（频控/每日 token 预算）重试必然再失败：只说明原因，不给无效重试按钮 */
        var httpNoRetry = e.status === 429; failText = "这轮没发出去：" + humanizeServerError(e && e.message) + (httpNoRetry ? "。" : "。没有写入回复，可以重试。");
        if(!httpNoRetry){ addRetry(b.wrap, text, tid); }
      } else {
        failText = "没连上回复服务：" + humanizeServerError(e && e.message) + "。这条没成。";
        addRetry(b.wrap, text, tid);
      }
      b.txt.textContent = failText;
      if(streamWrap === b.wrap){
        streaming = false; streamWrap = null; streamTimer = null; refreshSend();
        setStatus(STATUS_IDLE); setAvatarState("idle");
      }
      if(voice){ throw e; }
      return aborted ? out : (interrupted ? out : failText);
    });
  }

  /* ---------- 整理成任务：/plan → runs/stream（SSE）→ 确认卡（补答 clarify / 确认 confirm / 取消） ---------- */
  function planTurn(text, turnId, userWrap, voice){
    var tid = voice ? voice.id : (turnId || "turn-" + uuid());
    var convId = voice ? voice.conversationId : (S.activeConv || "main");
    historyLoadRevision++;
    if(userWrap){ userWrap.setAttribute("data-mid", "user-" + tid); }
    setStatus("正在整理成清单…"); setAvatarState("thinking");
    var body = {text:text,conversationId:convId,turnId:tid};
    return apiSend("POST", "/api/tomorrow/plan", body).then(function(r){
      if(S.activeConv !== convId || (voice && voice.cancelled)){ return ""; }
      if(r.ok && r.data && r.data.draft){ return showPlan(r.data, null, voice, tid); }
      if(voice){ throw new Error("整理没成功："+apiErr(r)); }
      var b = botBubble(), m = "整理没成功：" + apiErr(r) + "。没有建任何任务。";
      b.done(m, text, tid); return m;
    });
  }
  function draftSummary(d){
    var items = (d && d.items) || [];
    return "清单：" + ((d && d.title) || "") + "\n" + items.map(function(x, i){ return "第" + (i + 1) + "项：" + x.what + (x.when ? "（" + x.when + "）" : "（时间待确认）"); }).join("\n");
  }
  function planReadyText(draft, voice){
    var count = ((draft && draft.items) || []).length;
    return "我把它整理成 " + count + " 项，放在对话里了。" + (voice ? "请切回对话查看草案，点确认后才会建任务。" : "你确认了，我再建成任务。");
  }
  function showPlan(data, note, voice, turnId){
    var convId = S.activeConv;
    var runId = data.runId || (data.run && data.run.id);
    var messageId = turnId ? "assistant-" + turnId : null;
    var existing = messageId && $$(".msg[data-mid]", chatBody).find(function(w){ return w.getAttribute("data-mid") === messageId; });
    if(existing){
      if(!existing._planLoading){ restorePlanCard(existing, runId); }
      setStatus(STATUS_IDLE); setAvatarState("idle");
      return Promise.resolve(planReadyText(data.draft, voice));
    }
    var b = botBubble(messageId);
    b.wrap._planLoading = true;
    var st = { wrap: b.wrap, card: null, runId: runId, draft: data.draft, draftVersion: data.draftVersion, status: "preview", note: note || "", busy: false };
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
      b.wrap._planLoading = false;
      if(b.typing.parentNode){ b.typing.remove(); }
      var card = document.createElement("div");
      card.className = "draft-card"; card.style.marginTop = "8px";
      b.wrap.appendChild(card); st.card = card;
      st.status = planViewStatus(data.run && data.run.status);
      if(st.status === "saved" && data.run.taskId){ st.note = "已建成任务（"+data.run.taskId+"）"; }
      renderPlanCard(st); if(document.documentElement.classList.contains("lite")){ b.txt.textContent = "我先列成要办的事，你看对不对："; } /* 傻瓜版：不把「清单/第1项/依据」原样念给他 */
      attachFeedback(b.wrap, "chat_reply");
      if(S.activeConv === convId){
        persistConv(convById(convId)); save();
        setStatus(STATUS_IDLE); setAvatarState("idle"); scrollDrawer();
      }
      return planReadyText(st.draft, voice);
    });
  }
  function planViewStatus(status){
    if(status === "succeeded"){ return "saved"; }
    if(status === "cancelled"){ return "rejected"; }
    return status === "previewing" || status === "awaiting_confirm" ? "preview" : "failed";
  }
  function restorePlanCard(wrap, runId){
    var card = $(".draft-card", wrap);
    if(!card){ card = document.createElement("div"); card.className = "draft-card"; wrap.appendChild(card); }
    if(card._planBound){ return; }
    card._planBound = true; card.textContent = "正在打开…";
    apiSend("GET", "/api/tomorrow/runs/" + encodeURIComponent(runId)).then(function(result){
      var d = result.data;
      if(!result.ok || !d || !d.run || !d.draft){ card._planBound = false; card.textContent = "草案暂时无法读取，请刷新重试"; return; }
      renderPlanCard({wrap:wrap,card:card,runId:runId,draft:d.draft,draftVersion:d.draftVersion,
        status:planViewStatus(d.run.status),note:d.run.taskId ? "已建成任务，在任务页能看到" : "" /* 12-10：不给用户看内部编号 */,busy:false});
    });
  }
  function renderPlanCard(st){
    st.card._planBound = true; if(st.runId){ st.card.dataset.runId = st.runId; }
    var d = st.draft || { items: [] }, items = d.items || [];
    var STATUS_T = { preview:"等你点一下确认，才会建成任务", saved:"已建成任务，在任务页能看到", rejected:"已取消，没有建任务", failed:"没成功" };
    var html = '<p class="t">' + esc(d.title || "行动清单") + ' <span class="draft-ver">草稿</span></p>' +
      (d.modeLabel ? '<p class="small">我先按最简单的理解列出来，你看对不对；不对就点「不用了」。</p>' : '') + '<ol style="margin:8px 0 0 18px;display:flex;flex-direction:column;gap:6px">';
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
          st.note = (r.data && r.data.siblingTaskIds && r.data.siblingTaskIds.length && st.draft && st.draft.items) ? "按时间拆成 " + st.draft.items.length + " 条任务：" + st.draft.items.map(function(x){ return "「" + x.what + "」"; }).join("、") + "，在任务页能看到，到点各提醒各的" : "已建成任务「" + ((st.draft && st.draft.title) || "") + "」，在任务页能看到"; /* cc 12-06：一件事一条任务 */
          logActivity("任务 · 新建「" + ((st.draft && st.draft.title) || "") + "」");
          showToast("任务已建，在任务页能看到"); /* 链路审计 cc 12-06：没订阅推送时到点提醒到不了手机，当场说清楚而不是静默 */ (navigator.serviceWorker && window.PushManager ? navigator.serviceWorker.getRegistration().then(function(g){ return g && g.pushManager.getSubscription(); }) : Promise.resolve(null)).then(function(sub){ if(!sub && st.status === "saved" && document.documentElement.classList.contains("lite") && window.__v4PushGuide){ window.__v4PushGuide(); return; } if(!sub && st.status === "saved"){ st.note += "。要到点收到通知，去「我的」打开「订阅推送」" + (/iP(hone|ad)/.test(navigator.userAgent) && !navigator.standalone ? "（iPhone 需先在 Safari 里「添加到主屏幕」，再从主屏打开）" : ""); renderPlanCard(st); } }).catch(function(){});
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
  /* 旧版无会话草案只在主聊恢复。新草案按 conversationId 从服务端历史读回。 */
  function recoverOpenRun(){
    if(S.activeConv !== "main"){ return; }
    apiSend("GET", "/api/tomorrow/runs?limit=5").then(function(r){
      if(S.activeConv !== "main" || !r.ok || !Array.isArray(r.data.items)){ return; }
      var open = r.data.items.find(function(x){
        return !/^plan-[a-f0-9]{64}$/.test(x.operationId) && ["previewing","awaiting_confirm"].includes(x.status)
          && x.draftVersion > 0 && (Date.now() - Date.parse(x.createdAt)) < 864e5;
      });
      if(!open){ return; } if(S.recoveredRun === open.id){ /* 旧快照里的草案卡没有 runId：把仍在的预览卡按这条 open run 重新绑定，别让按钮继续假死 */ $$(".draft-card", chatBody).forEach(function(c){ if(c._planBound || !c.querySelector(".plan-yes")){ return; } var host = c.closest ? c.closest(".msg") : null; if(host){ restorePlanCard(host, open.id); } }); return; }
      return apiSend("GET", "/api/tomorrow/runs/" + encodeURIComponent(open.id)).then(function(rb){
        if(S.activeConv !== "main" || !rb.ok || !rb.data.draft){ return; }
        S.recoveredRun = open.id; save();
        showPlan(rb.data, "上次整理的草案还没确认，读回来了：确认就建任务，不用就点「不用了」。");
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
    /* 写成功后广播一次：实时组件据此立刻重拉计数（不然要等下一次 60 秒轮询） */
    try { document.dispatchEvent(new Event("tomorrow:data-changed")); } catch(e){}
    refreshMain(pages || ["page-today","page-tasks"]); return true;
  }
  function remoteCardAct(c, act){
    if(act === "reply" || act === "open"){ return performCardAction(c,act); }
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
  /* 处置四选一（前端「这条要怎么给我」）→ 映射到后端已有的写口，不新增接口：
     现在给我 = 当日唤醒（feed/wake）；说短点 = 同类降为简报形态（not_interested 反馈）；
     晚点再说 = 任务延后（tasks 动作 defer）；不要了 = 这张不给、只留痕（dismiss 反馈）。 */
  function remoteCardDisposition(c, want){
    var uid = c.taskId || c.id;
    var id = encodeURIComponent(uid);
    if(want === "now"){
      return apiSend("POST", "/api/tomorrow/feed/wake", { taskId: uid }).then(function(r){
        if(afterWrite(r, DISPO_DONE.now)){ return true; }
        return false;
      });
    }
    if(want === "reform"){
      /* P0 修复（GAP 实测）：说短点≠不感兴趣。之前发 not_interested 会把卡片收走（用户以为按钮坏了）。
         正确语义：① 记下「这类说短点」的偏好（简报简洁）② 本卡当场变简短形态、留在原地。 */
      return apiSend("POST", "/api/tomorrow/preferences", Object.assign({ text: PREF_TEXT.brief3 }, prefsCasFields())).then(function(r){
        c.decision = "reform";
        c.timeLabel = "以后这类我说短点";
        save();
        afterWrite(r, DISPO_DONE.reform || "好，这类以后说短点", ["page-today"]);
        if(r && r.ok){ syncPrefsFromServer(); }
        return true;
      }).catch(function(){
        /* 偏好没写上也要让卡片变短（本机生效），并如实告知没存上 */
        c.decision = "reform"; c.timeLabel = "这次说短点 · 偏好没存上";
        save(); renderToday();
        showToast("这条说短点了，但「以后都短」没存上，稍后再点一次");
        return true;
      });
    }
    if(want === "later"){
      return apiSend("POST", "/api/tomorrow/tasks/" + id, { action:"defer" }).then(function(r){
        if(afterWrite(r, DISPO_DONE.later)){ return true; }
        return false;
      });
    }
    if(want === "drop"){
      return apiSend("POST", "/api/tomorrow/feedback", { taskId: uid, kind:"dismiss" }).then(function(r){
        if(afterWrite(r, DISPO_DONE.drop, ["page-today"])){ return true; }
        return false;
      });
    }
    return Promise.resolve(false);
  }
  /* 本地模式（没连后端）下四选一：只动本机卡片，行为与后端语义一致 */
  function localCardDisposition(c, want){
    if(want === "now"){ c.decision = "now"; c.timeLabel = "刚刚提前给你"; }
    else if(want === "reform"){ c.decision = "reform"; c.timeLabel = ""; }
    else if(want === "later"){ c.decision = "later"; c.timeLabel = "已保存，晚点再给"; }
    else if(want === "drop"){ c.decision = "drop"; c.timeLabel = "已收起，只留记录"; }
    save(); renderToday();
    showToast(DISPO_DONE[want] || "已按你说的调整");
    return true;
  }
  function remoteCardFeedback(c, v, reasonCode){
    var kind = v === "不感兴趣" ? "not_interested" : "dismiss";
    var rec = (c.feedbackItems || []).find(function(f){ return f.kind === kind; });
    if(rec){
      return withdrawFeedback(rec.id).then(function(r){ if(afterWrite(r, "已撤回反馈", ["page-today"])){ delete S.feedback[c.id]; } });
    }
    return apiSend("POST", "/api/tomorrow/feedback", { taskId: c.taskId || c.id, kind: kind, reasonCode: reasonCode }).then(function(r){
      afterWrite(r, "已记下你的反馈：" + v + (kind === "not_interested" ? "（同主题会降为简洁形态，可撤回）" : "（这张降为不给，可撤回）"), ["page-today"]);
    });
  }
  function remoteTaskAct(task, a){
    var map = { done:"complete", later:"defer", restore:"restore", cancel:"cancel" };
    if(!map[a]){ return Promise.resolve(false); }
    return apiSend("POST", "/api/tomorrow/tasks/" + encodeURIComponent(task.id), { action: map[a] }).then(function(r){
      var msg = a === "done" ? "已标记完成" : a === "later" ? "已延后——存着，不丢" : a === "cancel" ? "已取消任务" : "已恢复到待处置";
      if(afterWrite(r, msg) && currentDetail?.id === task.id){ closeDetail(); }
      return r.ok;
    });
  }
  /* ③ 任务页「删除」：DELETE 最小接口；删完重拉任务列表 */
  function remoteTaskDelete(task){
    return apiSend("DELETE", "/api/tomorrow/tasks/" + encodeURIComponent(task.id)).then(function(r){
      if(afterWrite(r, "已删除任务", ["page-tasks"]) && currentDetail?.id === task.id){ closeDetail(); }
      return r.ok;
    });
  }
  /* ③ 任务页「改时间」：dueAt 更新带 expectedVersion（版本 CAS），409 = 别处变过，刷新后重试 */
  function remoteTaskReschedule(task, dueMs){
    return apiSend("POST", "/api/tomorrow/tasks/" + encodeURIComponent(task.id), { action:"reschedule", dueAt: dueMs, expectedVersion: task.version }).then(function(r){
      if(r.status === 409){ showToast(apiErr(r) + "——已刷新任务，请再试一次"); refreshMain(["page-tasks"]); return false; }
      if(afterWrite(r, dueMs ? "已改时间" : "已清掉到期时间", ["page-tasks"]) && currentDetail?.id === task.id){ closeDetail(); }
      return r.ok;
    });
  }
  function remoteAddFact(text, source){
    return apiSend("POST", "/api/tomorrow/memory", { text: text, scope:"global", source: source }).then(function(r){
      var dup = !!(r && r.data && r.data.duplicate);
      if(afterWrite(r, dup ? "这条已经记过了，没有重复添加" : "已记进事实记忆，标了来源和版本", ["page-memory"]) && !dup){ logActivity("记忆 · 记下一条事实"); }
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
        if(!t.ok){
          refreshMain(["page-memory","page-today"]);
          showToast("记忆状态已更新，但提醒屏蔽未保存：" + apiErr(t) + "。可在对话中再说一次「别再提」设置屏蔽。");
          return;
        }
        afterWrite(t, "已移入禁忌：不再提醒，但没有删除", ["page-memory","page-today"]);
      });
    });
  }
  function remoteRestoreTaboo(id){
    var tb = S.taboos.filter(function(x){ return x.id === id; })[0];
    return apiSend("DELETE", "/api/tomorrow/taboos?id=" + encodeURIComponent(id)).then(function(r){
      if(!r.ok){ afterWrite(r); return; }
      var pages = ["page-memory","page-today","page-tasks"];
      var fact = tb && (S.tabooFacts || []).filter(function(x){ return x.text === tb.text; })[0];
      if(!fact){ afterWrite(r, "已撤回提醒屏蔽", pages); return; }
      return apiSend("PATCH", "/api/tomorrow/memory/" + encodeURIComponent(fact.id), { text: fact.text, scope: fact.scope || "global", version: fact.version, type:"fact", source: fact.source || null }).then(function(saved){
        if(saved.ok){ afterWrite(saved, "已撤回屏蔽并恢复事实记忆", pages); return; }
        refreshMain(pages);
        showToast("已撤回提醒屏蔽，但事实记忆未恢复：" + apiErr(saved));
      });
    });
  }
  /* PF-01/PF-06（呈现→反馈审计 2026-12-08）：页面可见时轻量轮询 + 窗口聚焦/回前台立即重拉——外部设备改了任务/卡片，
     当前页不用手动刷新也能跟上；只拉当前页对应主链端点，隐藏态一律不发。 */
  var mainPollPage = function(){ var t = document.documentElement.getAttribute("data-tab"); return t === "today" ? "page-today" : (t === "tasks" ? "page-tasks" : (t === "memory" ? "page-memory" : null)); };
  function mainPollTick(){ if(document.visibilityState === "hidden" || !apiOn()){ return; } var p = mainPollPage(); if(p && typeof fetchMainChain === "function"){ fetchMainChain([p]); } }
  setInterval(mainPollTick, 30000);
  document.addEventListener("visibilitychange", function(){ if(document.visibilityState !== "hidden"){ mainPollTick(); } });
  window.addEventListener("focus", mainPollTick);
  /* 偏好：四个开关 ↔ 后端显式偏好（文本）。规则版 feed 目前只用到含「简洁」的那条，其余如实说明 */
  var PREF_TEXT = { quietNight:"晚上 10 点后不推新卡（急事除外）", defer9:"明天的事明天 9 点再推", brief3:"简报简洁：不超过 3 句", askFirst:"没把握的事先问我再发" };
  /* task-115/120：偏好写口在 MANAGE_BYPASS=1 时全部走管理 CAS；关态下旧表来源忽略这些字段，但合并列表里来自管理权威的
     条目（如 manage-text）在关态旧改/旧删同样消费这些快照元数据做同源 CAS（未带时服务端以当前快照为基线）。 */
  var prefSnapshot = null;
  function prefsCasFields(){
    if(prefSnapshot && Number.isSafeInteger(prefSnapshot.version) && typeof prefSnapshot.contentHash === "string"){
      return { operationId: "pref-toggle-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10), expectedVersion: prefSnapshot.version, expectedHash: prefSnapshot.contentHash };
    }
    return {};
  }
  function syncPrefsFromServer(force){
    if(force){ try { TomorrowAPI.invalidate(); } catch(e){} }
    return apiSend("GET", "/api/tomorrow/preferences").then(function(r){
      if(!r.ok || !Array.isArray(r.data.items)){ return; }
      prefSnapshot = (Number.isSafeInteger(r.data.version) && typeof r.data.contentHash === "string") ? { version: r.data.version, contentHash: r.data.contentHash } : null;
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
    function send(attempt){
      var cas = prefsCasFields();
      var req = on ? apiSend("POST", "/api/tomorrow/preferences", Object.assign({ text: PREF_TEXT[d.key] }, cas))
        : (S.prefIds[d.key] ? apiSend("DELETE", "/api/tomorrow/preferences/" + encodeURIComponent(S.prefIds[d.key]), cas) : Promise.resolve({ ok:true, status:200, data:{} }));
      req.then(function(r){
        if(!r.ok){
          /* 并发改偏好（多端/连续快速点击）：读回最新快照后按用户本次意图只重试一次；仍失败则读回真实状态并明确提示 */
          if(attempt === 0 && r.status === 409 && r.data && r.data.code === "version_conflict"){
            return syncPrefsFromServer(true).then(function(){ send(1); });
          }
          showToast("没存上：" + apiErr(r) + "（开关没变）");
          syncPrefsFromServer(true);
          return;
        }
        S.prefs[d.key] = on;
        if(on && r.data.preference){ S.prefIds[d.key] = r.data.preference.id; } else if(!on){ delete S.prefIds[d.key]; }
        if(Number.isSafeInteger(r.data.version) && typeof r.data.contentHash === "string"){ prefSnapshot = { version: r.data.version, contentHash: r.data.contentHash }; }
        save(); renderPrefs(); renderToday();
        showToast("「" + d.label + "」已" + (on ? "打开" : "关闭") + (d.key === "brief3" ? "，今日页的判断跟着变了" : "，已存到你的偏好"));
        refreshMain(["page-today"]);
        syncPrefsFromServer();
      });
    }
    send(0);
  }
  function relKind(role, fallback){
    var m = { "事实":"fact", "意图":"intent", "动态":"dynamic", fact:"fact", intent:"intent", dynamic:"dynamic" };
    return m[role] || fallback;
  }
  function remoteRelEdit(p, nm, role, tier, label, sec){
    /* 身份键是 from/to/kind/depth。只改叫法/强度时 POST 更新同一条边，绝不能再 DELETE，
       否则删掉的正是刚保存的新边；身份键变了才在新边保存成功后删旧边。 */
    var old = p.edge || { from: "我", to: p.name, kind: "fact", depth: TIER_DEPTH[tier] || "core" };
    var next = { from: old.from, to: nm, kind: relKind(role, old.kind), depth: TIER_DEPTH[tier] || old.depth, strength: old.strength || 1, label: label || "" };
    var sameEdge = next.from === old.from && next.to === old.to && next.kind === old.kind && next.depth === old.depth;
    if(sameEdge && (next.label || "") === (old.label || "") && next.strength === (old.strength || 1)){ showToast("没有改动"); return; }
    return apiSend("POST", "/api/tomorrow/relations", next).then(function(r){
      if(!r.ok){ afterWrite(r); return; }
      if(sameEdge){
        if(afterWrite(r, "已保存，关系同步到后端了", ["page-relations"]) && sec){ sec.hidden = true; }
        return;
      }
      return apiSend("DELETE", "/api/tomorrow/relations", { from: old.from, to: old.to, kind: old.kind, depth: old.depth }).then(function(d){
        if(!d.ok){
          refreshMain(["page-relations"]);
          showToast("新关系已保存，但旧关系没删掉：" + apiErr(d) + "。编辑区先留着，你可以再保存一次。");
          return;
        }
        if(afterWrite(d, "已保存，关系同步到后端了", ["page-relations"]) && sec){ sec.hidden = true; }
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
    var gen = 0, startPending = null;
    return {
      start: function(){
        if(stopped){ return Promise.reject(new Error("录音已停止")); }
        if(startPending){ return startPending; }
        if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){ return Promise.reject(new Error("这台设备的浏览器不支持录音")); }
        var myGen = ++gen;
        startPending = navigator.mediaDevices.getUserMedia({ audio:{ channelCount:1, echoCancellation:true, noiseSuppression:true } }).then(function(s){
          if(stopped || myGen !== gen){ s.getTracks().forEach(function(t){ t.stop(); }); return; }
          stream = s;
          var AC = window.AudioContext || window.webkitAudioContext;
          try {
            ctx = new AC(); rate = ctx.sampleRate;
            src = ctx.createMediaStreamSource(s); proc = ctx.createScriptProcessor(4096, 1, 1);
          } catch(e) {
            s.getTracks().forEach(function(t){ t.stop(); });
            stream = null; ctx = null; src = null; proc = null;
            throw e;
          }
          startedAt = Date.now();
          proc.onaudioprocess = function(e){
            if(stopped || myGen !== gen || stream !== s){ return; }
            var d = e.inputBuffer.getChannelData(0); chunks.push(new Float32Array(d));
            var sum = 0, n = 0; for(var i = 0; i < d.length; i += 4){ sum += d[i] * d[i]; n++; }
            var rms = Math.sqrt(sum / n), ms = d.length / rate * 1000;
            if(rms > 0.02){ heard = true; silentMs = 0; } else if(heard){ silentMs += ms; }
            if(opts.onAuto && ((heard && silentMs >= (opts.silenceMs || 650)) || Date.now() - startedAt >= 29000)){ var f = opts.onAuto; opts.onAuto = null; setTimeout(f, 0); }
          };
          src.connect(proc); proc.connect(ctx.destination);
        }).catch(function(err){
          if(myGen === gen){ startPending = null; }
          throw err;
        });
        return startPending;
      },
      stop: function(){
        stopped = true; gen++; startPending = null;
        try { if(proc){ proc.onaudioprocess = null; proc.disconnect(); } if(src){ src.disconnect(); } } catch(e){}
        if(stream){ stream.getTracks().forEach(function(t){ t.stop(); }); stream = null; }
        var p = ctx ? ctx.close().catch(function(){}) : Promise.resolve();
        ctx = null; src = null; proc = null;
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
  function asrSend(buf, signal){
    if(!buf || buf.byteLength < 3200){ return Promise.resolve({ ok:false, status:0, message:"录音太短，没听到内容" }); }
    return apiSessionToken().then(function(tk){
      var h = { "Content-Type":"audio/pcm", "X-Requested-With":"fetch" }; if(tk){ h["x-p5-session"] = tk; }
      return fetch(TomorrowAPI.base() + "/api/tomorrow/voice/asr", { method:"POST", headers: h, body: buf, signal:signal });
    }).then(function(r){
      return r.json().catch(function(){ return {}; }).then(function(j){
        if(r.ok && j.ok && j.text){ return { ok:true, text: j.text }; }
        return { ok:false, status: r.status, code: j.code || "", message: j.message || ("识别失败（" + r.status + "）") };
      });
    }).catch(function(){ return { ok:false, status:0, message:"网络不通" }; });
  }
  var ttsAudio = null, ttsWarned = false;
  /* iOS 音频解锁（参考 XAgent VoiceSession.open 的同样做法）：Safari 只允许在用户手势调用栈内
     启动音频；所以任何语音入口被点击时，立刻 resume 共享 AudioContext 并播一帧静音"解锁"，
     之后网络返回的 TTS 音频帧再播就不会被 Safari 拦截（否则就是"只回文字不出声"）。 */
  var sharedAC = null, audioUnlocked = false;
  function ensureAudioUnlocked(){
    try{
      var AC = window.AudioContext || window.webkitAudioContext;
      if(!AC){ return; }
      if(!sharedAC){ sharedAC = new AC(); }
      if(sharedAC.state === "suspended"){
        var p = sharedAC.resume();
        if(p && p.catch){ p.catch(function(){}); }
      }
      var s = sharedAC.createBufferSource();
      s.buffer = sharedAC.createBuffer(1, 1, sharedAC.sampleRate);
      s.connect(sharedAC.destination);
      s.start(0);
      audioUnlocked = true;
    }catch(e){}
  }
  function speakText(text){
    if(!apiOn() || !text){ return Promise.resolve(false); }
    ensureAudioUnlocked();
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
          function fallbackA(){
            var url = URL.createObjectURL(bl), a = new Audio(url); ttsAudio = a;
            a.onended = a.onerror = a.onpause = function(){ URL.revokeObjectURL(url); if(ttsAudio === a){ ttsAudio = null; } res(true); };
            a.play().catch(function(){ res(false); });
          }
          /* 优先走已解锁的共享 AudioContext（iOS 可用）；失败退回 <audio> 元素 */
          if(sharedAC && audioUnlocked && bl.arrayBuffer){
            bl.arrayBuffer().then(function(buf){
              sharedAC.decodeAudioData(buf, function(ab){
                var s = sharedAC.createBufferSource();
                s.buffer = ab; s.connect(sharedAC.destination);
                ttsAudio = s;
                s.onended = function(){ if(ttsAudio === s){ ttsAudio = null; } res(true); };
                s.start(0);
              }, fallbackA);
            }).catch(fallbackA);
          } else { fallbackA(); }
        });
      });
    }).catch(function(){ return false; });
  }
  /* ================= /C1 ================= */

  save();
  renderAll();
  flushFeedback(); /* 打开页面先补发一次队列里积压的反馈（没填接口地址时自动跳过） */
  if(apiOn()){ syncPrefsFromServer(); setTimeout(recoverOpenRun, 800); x9Fetch(); brief3Fetch(); }
  var fromTaskLink = openTaskLink();
  var returnParams = new URLSearchParams(window.location.search);
  var returnTab = returnParams.get("tab");
  /* ?notif= / ?date= / ?routineId= 通知深链同样不叠首屏引导（由 tomorrow-notifications.js 定位通知/页面/日期）。 */
  var fromNotifLink = !!(returnParams.get("notif") || /^\d{4}-\d{2}-\d{2}$/.test(returnParams.get("date") || "") || returnParams.get("routineId"));
  if(fromTaskLink || !["today", "tasks", "memory", "mine"].includes(returnTab)){ returnTab = null; }
  function openReturnTab(){
    if(!returnTab){ return; }
    goTab(returnTab);
    returnTab = null;
  }
  /* ================= task-130：引导启动门 =================
     本机标记（S.onboarded / tm-onboarded.<owner>）优先；本地未完成且在线时，才先隐藏引导并读账号级
     onboardingDone（复用 /api/tomorrow/settings）：true → 补写 tm-onboarded/tm-perm-seen + S.onboarded 并跳过
     完整/权限引导；false/null/读取失败 → 回退原本地逻辑。深链（任务/通知）与离线不请求、不延迟，避免误弹/闪烁。
     每次启动只会进入 full / permOnly / skipped 中至多一个分支，不会重复 obStart。 */
  function obBootGate(opts){
    opts = opts || {};
    var localDone = !!opts.localDone, permSeen = !!opts.permSeen;
    function localDecision(){
      if(opts.deepLink){ opts.skipped(); return { mode:"deep-link" }; }
      if(!localDone){ opts.full(); return { mode:"full" }; }
      if(!permSeen){ opts.permOnly(); return { mode:"perm-only" }; }
      opts.skipped(); return { mode:"skip" };
    }
    if(opts.deepLink || localDone || !opts.online){ return Promise.resolve(localDecision()); }
    /* 本地未完成且在线：先隐藏引导，避免已引导账号在请求返回前看到一闪的引导。 */
    try { opts.hide(); } catch(e){}
    var check;
    try { check = opts.loadServer(); } catch(e){ check = Promise.reject(e); }
    /* 交接 20261218 §2.3：GET 慢时，用户可能已经点了「重看引导」（引导在显示）或已完成/跳过（obDone 等已置位）。
       这时旧请求返回的结果不能再套用：不再弹完整引导（否则完成回调因 obDone 已为 true 直接 return，引导关不掉），
       也不替用户关掉正在看的重播。服务端说已完成时仍把本地标记补上（幂等）。 */
    function superseded(){ try { return !!(opts.superseded && opts.superseded()); } catch(e){ return false; } }
    return Promise.resolve(check).then(function(serverDone){
      if(serverDone === true){
        var gone = superseded(); /* 先判（applyServerDone 会置 S.onboarded，不能拿它当「用户已手动完成」） */
        try { opts.applyServerDone(); } catch(e){}
        if(gone){ return { mode:"superseded", server:true }; }
        opts.skipped();
        return { mode:"server-done", server:true };
      }
      if(superseded()){ return { mode:"superseded" }; }
      return localDecision();
    }, function(){ return superseded() ? { mode:"superseded" } : localDecision(); });
  }
  /* task-130 boot gate BEGIN */
  var __obDone = S.onboarded || (function(){ try { return localStorage.getItem('tm-onboarded.' + (typeof TM_OWNER !== 'undefined' && TM_OWNER ? TM_OWNER : '_')) === '1'; } catch(e){ return false; } })();
  var __permSeen = obPermSeen();
  var __obOnline = apiOn() && (typeof navigator === "undefined" || navigator.onLine !== false);
  function __obShowFull(){
    /* 新用户：完整三步；若首屏授权已看过（如中途刷新），obStart 会直接跳到「认识一下」不重复弹 */
    onboarding.hidden = false;
    setAvatarState("idle");
    obStart();
  }
  function __obShowPermOnly(){
    /* 老用户首次进入新版本：只补看一次首屏授权（不重走认识/盯什么、不往聊天里塞引导话）；
       看过后写 tm-perm-seen / permissionsSeenAt，之后永远不再自动出现。 */
    obPermOnly = true;
    obDone = false;
    onboarding.hidden = false;
    setAvatarState("idle");
    obStart(true);
  }
  function __obSkipAll(){
    onboarding.hidden = true;
    openReturnTab();
    obDone = true;
    setAvatarState("idle"); setStatus(STATUS_IDLE);
  }
  obBootGate({
    localDone: !!__obDone,
    permSeen: !!__permSeen,
    deepLink: !!(fromTaskLink || fromNotifLink),
    online: !!__obOnline,
    hide: function(){ onboarding.hidden = true; },
    loadServer: function(){
      return apiSend("GET", "/api/tomorrow/settings").then(function(r){
        return !!(r && r.ok && r.data && r.data.onboardingDone === true);
      }, function(){ return false; });
    },
    applyServerDone: obApplyServerDone,
    /* 启动门在等 settings 期间，用户手动重看/完成/跳过了引导 → 旧结果作废（见 obBootGate） */
    superseded: function(){
      if(obDone === true || S.onboarded === true || onboarding.hidden === false){ return true; }
      try { return localStorage.getItem('tm-onboarded.' + (typeof TM_OWNER !== 'undefined' && TM_OWNER ? TM_OWNER : '_')) === '1'; } catch(e){ return false; }
    },
    full: __obShowFull,
    permOnly: __obShowPermOnly,
    skipped: __obSkipAll
  });
  /* task-130 boot gate END */

/* ===== 以下为原第二个内联脚本（N6 批2 画像页 + 批3 八模块界面），逐字保留 ===== */
/* ============ N6：批2 画像页 + 批3 八模块界面（移植自旧 UI B2F/B3，数据走 TomorrowAPI） ============ */
(function () {
  'use strict';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]; }); };
  var MISS = '网络不太顺 · 先给你看本机数据';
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
    /* 结构同 calendar / review：backbar 固定在顶部，内容放进 .sp-body 滚动容器（#page-profile 是 fixed 全屏层，自身不滚）。 */
    sec.innerHTML = '<div class="backbar"><button class="back-btn" type="button" data-subclose="profile" aria-label="返回">‹</button><span class="title">我的画像</span></div>' +
      '<div class="sp-body">' +
      '<div class="card"><p style="margin:0;font-size:15px;line-height:1.6">画像只从你确认过的事和真实记录里来。称呼、身份、维度、记忆攒起来之后，这里会一层层长出来；拿不准的会标出来，不对就点「改」。</p></div>' +
      '<div id="profileList"></div>' +
      '<h3 class="tier-lab">不同场合的我</h3><div class="card"><div id="fourSelfList"></div></div>' +
      '<h3 class="tier-lab">我的处境</h3><div class="card"><div id="powerGrid"></div><p class="small" id="powerNote" style="margin-top:10px">点一个格子，看它是什么意思。</p></div>' +
      '</div>';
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
    if (window.showToast) showToast('这块暂时改不了，先保持原样。');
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
            var srcTag = v.source || (v.inferred ? '我估的' : '');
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
  var BRIEF = null;
  function briefLenKey() {
    var owner = '';
    try { owner = document.documentElement.dataset.authOwner || (typeof TM_OWNER !== 'undefined' ? TM_OWNER : '') || localStorage.getItem('tm-owner') || 'local'; } catch (e) { owner = 'local'; }
    return 'tm-brief-len.' + owner;
  }
  function renderBrief() {
    var text = document.getElementById('briefText');
    if (!text) return;
    apiGet('/api/tomorrow/brief-ladder').then(function (d) {
      if (!d || !d.muse || typeof d.muse.grades !== 'object') { text.innerHTML = '<span style="color:var(--color-ink-3);font-size:13px">' + MISS + '</span>'; return; }
      BRIEF = d.muse;
      var grade = (function () { try { return localStorage.getItem(briefLenKey()) || null; } catch (e) { return null; } })() || BRIEF.grade || 'm';
      text.textContent = BRIEF.grades[grade] || BRIEF.text || '';
      text.classList.toggle('brief-expanded', grade === 'l');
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
              if (window.showToast) showToast(out.changed ? '已更新' : '还是对的（这次只核对，没有变化）');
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
    var existingBrief = document.querySelector('#page-today .brief-card');
    if (existingBrief && !document.getElementById('briefLenChips')) {
      existingBrief.id = 'briefCard';
      var lengthControl = document.createElement('div');
      lengthControl.className = 'av-chips';
      lengthControl.id = 'briefLenChips';
      lengthControl.setAttribute('role', 'group');
      lengthControl.setAttribute('aria-label', '简报长度');
      lengthControl.innerHTML = '<button class="av-chip" type="button" data-brief-len="s">一句话</button><button class="av-chip on" type="button" data-brief-len="m">三句</button><button class="av-chip" type="button" data-brief-len="l">展开</button>';
      existingBrief.querySelector('.jcard').insertBefore(lengthControl, document.getElementById('briefText'));
    }
    if (!document.getElementById('growthText')) {
      var g = document.createElement('div');
      g.innerHTML = '<h3 style="font-size:var(--text-base);margin:18px 0 8px">成长</h3><div class="card"><p id="growthText" style="margin:0;font-size:15px;line-height:1.6"></p><div id="growthList" style="margin-top:6px"></div></div>';
      var iAnchor = document.getElementById('insightList');
      if (iAnchor) { var ic = iAnchor.closest('.card') || iAnchor; ic.parentNode.appendChild(g.firstChild); ic.parentNode.appendChild(g.lastChild); }
    }
    ensureProfilePage();
    /* 我的页入口：我的画像 */
    if (!document.querySelector('[data-sub="profile"]')) {
      var mineEntry = document.createElement('button');
      mineEntry.type = 'button';
      mineEntry.className = 'mine-row';
      mineEntry.setAttribute('data-sub', 'profile');
      mineEntry.innerHTML = '<span class="t"><b>我的画像</b><span class="sub">从你确认过的事和日常记录里长出来，标着的可改</span></span><svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>';
      var entryAnchor = document.querySelector('.mine-row[data-sub]');
      if (entryAnchor && entryAnchor.parentNode) entryAnchor.parentNode.insertBefore(mineEntry, entryAnchor);
    }
    renderSignals(); renderBrief(); renderFourSelf(); renderPower(); renderGrowth(); renderProfile();
    setTimeout(attachRefreshButtons, 800); /* 主 IIFE 启动渲染已就绪的事实行直接补按钮 */
  }
  function openProfile() {
    ensureProfilePage();
    PROFILE_SECTION.hidden = false;
    renderProfile(); renderFourSelf(); renderPower();
    var body = PROFILE_SECTION.querySelector('.sp-body');
    if (body) body.scrollTop = 0;
    PROFILE_SECTION.scrollTop = 0;
    PROFILE_SECTION.querySelector('.back-btn').focus({preventScroll:true});
  }
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    if (t.closest('[data-sub="profile"]')) { openProfile(); return; }
    if (t.getAttribute && t.getAttribute('data-subclose') === 'profile') { returnFromSub(); return; }
    var bp = t.closest ? t.closest('#briefLenChips [data-brief-len]') : null;
    if (bp && BRIEF) {
      var g = bp.getAttribute('data-brief-len');
      try { localStorage.setItem(briefLenKey(), g); } catch (e2) {}
      var tx = document.getElementById('briefText');
      if (tx) { tx.textContent = BRIEF.grades[g] || ''; tx.classList.toggle('brief-expanded', g === 'l'); }
      var chips = document.getElementById('briefLenChips');
      if (chips) { var all = chips.querySelectorAll('.av-chip'); for (var i = 0; i < all.length; i++) all[i].classList.toggle('on', all[i] === bp); }
    }
  });
  mountAll();
})();
