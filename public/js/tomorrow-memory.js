/* ============================================================================
   Tomorrow H5 · tomorrow-memory —— 记忆与设置渲染：事实/禁忌/偏好/通知/日程/认识我/资料/早报简报
   由 public/tomorrow.html 的原内联主脚本按顶层语句边界切出（源行 2948-3696，行序与词法保持原样）。
   依赖 core；部分写回函数在 chat 文件（拆分后仍按原顺序调用）。
   ============================================================================ */
"use strict";
  /* ================= 渲染层（全部从 S 渲染，改完 save() 后重渲染，两处永远一致） ================= */
  var DEC_TAG = { now:{cls:"tag-now", label:"● 现在就给你"}, reform:{cls:"tag-reform", label:"● 说短点给你"}, later:{cls:"tag-later", label:"● 晚点再给你"}, drop:{cls:"tag-skip", label:"● 这次不给你"} };
  function renderCounts(){
    var f = S.facts.length, p = PREF_DEFS.filter(function(d){ return S.prefs[d.key]; }).length, t = S.taboos.length;
    [["stripFacts"],["stripPrefs"],["stripTaboos"],["memFactsN"],["memPrefsN"],["tabooCount"]].forEach(function(pair){});
    var set = function(id, v){ var el = document.getElementById(id); if(el){ el.textContent = v; } };
    set("stripFacts", f + " 条"); set("stripPrefs", p + " 条"); set("stripTaboos", t + " 条");
    set("memFactsN", f + " 条"); set("memPrefsN", p + " 条"); set("tabooCount", t + " 条");
  }
  /* ---------- 事实记忆 ---------- */
  /* 记忆按来源看（原版 C1 的「全部/对话/语音/文档/关于我」语义；关于我在画像页，这里提示过去） */
  var memSourceFilter = "全部";
  /* Today 化（2026-12-14）：常用来源留在卡片网格上方；关于我/最近变了/已过时/不再提是次级筛选，
     容器在页尾「更多」里（tomorrow-v4.js 搬移），不占首屏，但能力与原来完全一致。 */
  var MEM_SOURCES = ["全部", "对话", "语音", "文档"];
  var MEM_SECONDARY = ["关于我", "最近变了", "已过时", "不再提"];
  /* 记忆页【关于我】= 它替你办成的事（GET /api/tomorrow/memory/about-me）＋ 画像入口。
     2026-12-13 交叉验证：这个 Tab 之前只写“去画像页看”，后端 about-me 读口没有前端入口。
     只读当前账号的成功回执与产物登记，不向记忆写入。 */
  var ABOUT_ME_LOADING = false;
  /* TomorrowAPI.get 失败/未连接时 resolve null（不 reject）：读口必须把 null/形状不对当失败，
     不能冒充「还没有」。失败态统一给第二人称说明 + 重试按钮。 */
  function memLoadError(box, filterName, message, retry){
    if(memSourceFilter !== filterName){ return; }
    box.innerHTML = "";
    var note = document.createElement("p");
    note.className = "empty-note"; note.setAttribute("role", "status");
    note.textContent = message;
    var btn = document.createElement("button");
    btn.type = "button"; btn.className = "btn btn-ghost mem-retry"; btn.textContent = "再试一次";
    btn.addEventListener("click", retry);
    box.appendChild(note); box.appendChild(btn);
  }
  function memItemsOrNull(d){ return d && Array.isArray(d.items) ? d.items : null; }
  var ABOUT_ME_KIND = { task_done: "任务完成", file_created: "文件生成", reminder_delivered: "提醒送达" };
  function renderAboutMe(force){
    var box = document.getElementById("aboutMeList"); if(!box){ return; }
    var paint = function(items){
      if(memSourceFilter !== "关于我"){ return; }
      box = document.getElementById("aboutMeList"); if(!box) return;
      if(!items || !items.length){
        box.innerHTML = '<p class="empty-note">最近还没有带成功回执的任务或已登记的文件。</p>';
        return;
      }
      box.innerHTML = items.map(function(it){
        var kind = ABOUT_ME_KIND[it && it.kind] || "";
        var at = it && it.at ? (typeof relLastText === "function" ? relLastText(it.at) : String(it.at).slice(0, 10)) : "";
        return '<div class="mem-item"><p class="txt">' + esc(youText(it && it.text || "")) + '</p>' +
          '<p class="src">' + (kind ? esc(kind) + ' · ' : '') + esc(at) + '</p></div>';
      }).join("");
    };
    if(ABOUT_ME_LOADING){ return; }
    ABOUT_ME_LOADING = true;
    box.innerHTML = '<p class="empty-note">正在读…</p>';
    if(!window.TomorrowAPI || !TomorrowAPI.get){
      ABOUT_ME_LOADING = false;
      memLoadError(box, "关于我", "我替你办成的事暂时读不到，不代表还没有。", function(){ renderAboutMe(true); });
      return;
    }
    TomorrowAPI.get('/api/tomorrow/memory/about-me').then(function(d){
      ABOUT_ME_LOADING = false;
      var items = memItemsOrNull(d);
      if(!items){
        /* 失败不写缓存：下次进来/点重试会重新读，不会终身停在假空状态 */
        memLoadError(box, "关于我", "我替你办成的事暂时读不到，不代表还没有。", function(){ renderAboutMe(true); });
        return;
      }
      paint(items);
    }, function(){
      ABOUT_ME_LOADING = false;
      memLoadError(box, "关于我", "我替你办成的事暂时读不到，不代表还没有。", function(){ renderAboutMe(true); });
    });
  }
  function memSourceOf(f){
    var s = String((f && f.source) || "");
    if(/语音/.test(s)) return "语音";
    if(/文档/.test(s) || /^\s*文件\s*(·|:|：|-)/.test(s)) return "文档"; /* 后端文件记忆 source 前缀是「文件 · 」 */
    return "对话";
  }
  /* ---------- P0：记忆「最近变了 / 已过时」（后端 memory/changelog 与 memory/stale 的入口） ---------- */
  var CHANGELOG_KIND = { create: "新记", update: "改了", nightly: "夜间整理", superseded: "过时", merged: "合并", task_done: "任务带走", restored: "恢复", topic: "归类", deleted: "删除" };
  function memToast(t){ if(window.showToast){ try{ showToast(t, 2000); }catch(_){} } }
  function renderChangeLog(list){
    list.innerHTML = '<p class="empty-note">正在读这次对话记忆的变动…</p>';
    TomorrowAPI.get("/api/tomorrow/memory/changelog?limit=50").then(function(d){
      if(memSourceFilter !== "最近变了"){ return; }
      var raw = memItemsOrNull(d);
      if(!raw){
        memLoadError(list, "最近变了", "你记忆的变更记录暂时读不到，不代表没有变动。", function(){ renderChangeLog(list); });
        return;
      }
      /* 2026-12-14 回归修复：删掉的记忆在变更记录里只剩「（已删除）删除」，一屏全是废行；
         这里只保留"还活着"的变动（新建/更正/取代/合并/归类/任务带走/恢复），删除类不入展示。 */
      var items = raw.filter(function(it){ return it && it.kind !== "deleted" && it.text; });
      list.innerHTML = "";
      if(!items.length){
        list.innerHTML = '<p class="empty-note">还没有变更记录。记忆新建、更正、被后来的说法取代时都会记在这里。</p>';
        return;
      }
      var head = document.createElement("p");
      head.className = "small"; head.style.margin = "0 0 10px";
      head.textContent = "最近 " + items.length + " 条变动（最新在上）。原文和当前说法不同时，说明它已经被后来的说法取代。";
      list.appendChild(head);
      items.forEach(function(it){
        var kind = CHANGELOG_KIND[it.kind] || it.kind || "变动";
        var replaced = it.current && it.text && it.current !== it.text;
        var row = document.createElement("div"); row.className = "mem-item";
        row.innerHTML = '<p class="txt">' + esc(youText(it.text || "（已删除）")) + '<span class="tag">' + esc(kind) + '</span></p>' +
          '<p class="cap">' + esc(String(it.at || "").slice(0, 16).replace("T", " ")) + (it.why ? ' · ' + esc(youText(it.why)) : '') + '</p>' +
          (replaced ? '<p class="src">现在是：' + esc(youText(it.current)) + '</p>' : '');
        list.appendChild(row);
      });
    }).catch(function(){ memLoadError(list, "最近变了", "你记忆的变更记录暂时读不到，不代表没有变动。", function(){ renderChangeLog(list); }); });
  }
  var STALE_REASON = {
    date_passed: "你说的日子已经过了",
    old_plan: "你之前说的计划，可能已经变了"
  };
  function staleReasonText(s){
    var reason = String((s && s.reason) || "");
    if(STALE_REASON[reason]){
      return STALE_REASON[reason] + (s && s.weeks ? "（" + s.weeks + " 周前说的）" : "");
    }
    if(reason && !/^[a-z][a-z0-9_]*$/i.test(reason)){ return youText(reason); }
    if(s && s.mark){ return youText(String(s.mark).replace(/^[（(]|[）)]$/g, "")); }
    return "这条放了一段时间，可能已经变了";
  }
  function renderStaleList(list){
    list.innerHTML = '<p class="empty-note">正在看有没有说过太久的事…</p>';
    TomorrowAPI.get("/api/tomorrow/memory/stale").then(function(d){
      if(memSourceFilter !== "已过时"){ return; }
      var items = memItemsOrNull(d);
      if(!items){
        memLoadError(list, "已过时", "可能过时的记忆暂时读不到，不代表没有。", function(){ renderStaleList(list); });
        return;
      }
      list.innerHTML = "";
      if(!items.length){
        list.innerHTML = '<p class="empty-note">没有已经过时的记忆。说过的事放太久、或者日子已经过了，会在这里问你一句。</p>';
        return;
      }
      items.forEach(function(s){
        var row = document.createElement("div"); row.className = "mem-item";
        row.innerHTML = '<p class="txt">' + esc(youText(s.text || "")) + '<span class="tag tag-brief">' + esc(s.mark || "可能过时") + '</span></p>' +
          '<p class="cap">' + esc(staleReasonText(s)) + '</p>' +
          '<div class="row"><button class="btn btn-quiet" type="button" data-still>还在</button>' +
          '<button class="btn btn-ghost" type="button" data-notdo>不做了</button></div>';
        $("[data-still]", row).addEventListener("click", function(){ answerStale(s.factId, true, row); });
        $("[data-notdo]", row).addEventListener("click", function(){ answerStale(s.factId, false, row); });
        list.appendChild(row);
      });
    }).catch(function(){ memLoadError(list, "已过时", "可能过时的记忆暂时读不到，不代表没有。", function(){ renderStaleList(list); }); });
  }
  function answerStale(factId, still, row){
    TomorrowAPI.post("/api/tomorrow/memory/stale", { factId: factId, still: still }).then(function(d){
      if(d && d.ok){
        if(row && row.parentNode){ row.parentNode.removeChild(row); }
        memToast(still ? "好，这事还记着" : "好，这条标成已经过去了");
        var list = $("#factList");
        if(list && !list.children.length){ renderStaleList(list); }
      } else {
        memToast("没记上，稍后再试");
      }
    }).catch(function(){ memToast("没记上，稍后再试"); });
  }

  /* P0：「不再提 / 延后」的恢复入口——任务页提示"在记忆页「不再提」里能恢复"，此前记忆页没有这块。
     读 task-states（muted/deferred）+ tasks 列表补任务名；恢复走 POST /tasks/:id/state {state:'pending'}。 */
  function renderMutedTasks(list){
    list.innerHTML = '<p class="empty-note">正在读你让我别再提的事…</p>';
    Promise.all([
      TomorrowAPI.get("/api/tomorrow/task-states"),
      TomorrowAPI.get("/api/tomorrow/tasks")
    ]).then(function(res){
      if(memSourceFilter !== "不再提"){ return; }
      var stateItems = memItemsOrNull(res[0]), tasks = memItemsOrNull(res[1]);
      if(!stateItems || !tasks){
        memLoadError(list, "不再提", "你让我别再提的事暂时读不到，不代表没有。", function(){ renderMutedTasks(list); });
        return;
      }
      var st = { items: stateItems };
      var nameOf = {};
      tasks.forEach(function(t){ if(t && t.id){ nameOf[t.id] = t.name; } });
      var rows = (st.items || []).filter(function(x){ return x && (x.state === "muted" || x.state === "deferred"); });
      list.innerHTML = "";
      if(!rows.length){
        list.innerHTML = '<p class="empty-note">没有你让我别再提的任务。任务卡的「不再提 / 延后」在这里可以恢复。</p>';
        return;
      }
      rows.forEach(function(x){
        var label = x.state === "muted" ? "不再提" : ("延后" + (x.deferredUntil ? "到 " + String(x.deferredUntil).slice(0, 10) : ""));
        var row = document.createElement("div"); row.className = "mem-item";
        row.innerHTML = '<p class="txt">' + esc(nameOf[x.taskId] || ("任务 " + String(x.taskId || "").slice(0, 12))) +
          '<span class="tag">' + esc(label) + '</span></p>' +
          '<div class="row"><button class="btn btn-quiet" type="button" data-restore>恢复提醒</button></div>';
        $("[data-restore]", row).addEventListener("click", function(){ restoreTaskState(x.taskId, row); });
        list.appendChild(row);
      });
    }).catch(function(){ memLoadError(list, "不再提", "你让我别再提的事暂时读不到，不代表没有。", function(){ renderMutedTasks(list); }); });
  }
  function restoreTaskState(taskId, row){
    TomorrowAPI.post("/api/tomorrow/tasks/" + encodeURIComponent(taskId) + "/state", { state: "pending" }).then(function(d){
      if(d && d.state){
        if(row && row.parentNode){ row.parentNode.removeChild(row); }
        memToast("已恢复提醒");
        var list = $("#factList");
        if(list && !list.children.length){ renderMutedTasks(list); }
      } else {
        memToast("没恢复成，稍后再试");
      }
    }).catch(function(){ memToast("没恢复成，稍后再试"); });
  }

  function renderMemSourceTabs(){
    var groups = [["#memSourceTabs", MEM_SOURCES], ["#memSecondaryTabs", MEM_SECONDARY]];
    groups.forEach(function(g){
      var box = $(g[0]); if(!box){ return; }
      if(box.children.length !== g[1].length){
        box.innerHTML = "";
        g[1].forEach(function(name){
          var b = document.createElement("button");
          b.type = "button"; b.className = "av-chip"; b.textContent = name;
          b.setAttribute("data-mem-src", name);
          b.addEventListener("click", function(){
            if(name !== "语音"){ voiceNoteCancelRecording(); }
            memSourceFilter = name; renderFacts();
            /* 次级筛选在页尾「更多」里，点完把结果区带回眼前，不用自己往上翻 */
            if(MEM_SECONDARY.indexOf(name) >= 0){
              var card = $("#memFactsCard");
              if(card && card.scrollIntoView){ card.scrollIntoView({ behavior:"smooth", block:"start" }); }
            }
          });
          box.appendChild(b);
        });
      }
    });
    $$("#page-memory [data-mem-src]").forEach(function(b){
      var on = b.getAttribute("data-mem-src") === memSourceFilter;
      b.classList.toggle("active", on);
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    /* 正在看次级筛选时，网格上方留一行说明 + 回到全部的入口（「更多」收起后也不迷路） */
    var note = $("#memFilterNote");
    if(note){
      var secondary = MEM_SECONDARY.indexOf(memSourceFilter) >= 0;
      note.hidden = !secondary;
      if(secondary){
        note.innerHTML = "";
        note.appendChild(document.createTextNode("正在看「" + memSourceFilter + "」"));
        var back = document.createElement("button");
        back.type = "button"; back.className = "mem-filter-back"; back.textContent = "回到全部记忆";
        back.addEventListener("click", function(){ memSourceFilter = "全部"; renderFacts(); });
        note.appendChild(back);
      }
    }
  }
  /* ---------- B2 语音笔记：录音 → 服务端 ASR → 转写预览 → 确认保存 → 语音 Tab 读回 ----------
     边界（与 Codex 对齐）：笔记独立存储，不进 memory 全局事实/不参与每轮注入；
     取消或转写失败不调用保存 → 零写入；重复确认同一 operationId 只保存一条。 */
  var vnRec = null, vnAsrAbort = null, vnCycle = 0;
  window.addEventListener("pagehide", voiceNoteCancelRecording);
  function renderVoiceNoteSection(container){
    var box = document.createElement("div");
    box.className = "mem-voice-wrap";
    box.innerHTML = '<div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">'
      + '<button class="btn btn-primary" type="button" id="vnRecBtn">录一条语音笔记</button>'
      + '<span id="vnStatus" style="font-size:12px;color:var(--color-ink-3)"></span></div>'
      + '<div id="vnList"></div>';
    container.appendChild(box);
    var btn = $("#vnRecBtn", box);
    btn.addEventListener("click", voiceNoteToggle);
    paintVoiceNoteRecorder();
    loadVoiceNotesInto($("#vnList", box));
  }
  function loadVoiceNotesInto(el){
    if(!el){ return; }
    if(!apiOn()){ el.innerHTML = '<p class="empty-note">语音笔记需要连上服务端才能读回。</p>'; return; }
    TomorrowAPI.get("/api/tomorrow/voice/notes").then(function(d){
      if(!d || !Array.isArray(d.items)){ el.innerHTML = '<p class="empty-note">语音笔记暂时读不到，稍后刷新。</p>'; return; }
      var items = Array.isArray(d.items) ? d.items : [];
      if(!items.length){ el.innerHTML = '<p class="empty-note">还没有语音笔记。点上面「录一条语音笔记」，确认后保存的转写会留在这里。</p>'; return; }
      el.innerHTML = "";
      items.forEach(function(n){
        var card = document.createElement("div");
        card.className = "mem-item";
        card.innerHTML = '<p class="txt"></p><p class="src"></p>';
        $(".txt", card).textContent = n.text || "";
        $(".src", card).textContent = (n.source || "语音 · 转写") + " · " + relTime(n.at || 0);
        el.appendChild(card);
      });
    });
  }
  function paintVoiceNoteRecorder(){
    var btn = $("#vnRecBtn"), st = $("#vnStatus");
    if(btn){
      btn.classList.toggle("listening", !!vnRec);
      btn.disabled = !!vnAsrAbort;
      btn.textContent = vnRec ? "停止并转写" : "录一条语音笔记";
    }
    if(st){ st.textContent = vnRec ? "正在录音，说完停顿或点停止" : vnAsrAbort ? "正在转写…" : ""; }
  }
  function voiceNoteCancelRecording(){
    vnCycle = (vnCycle || 0) + 1;
    if(vnRec){ vnRec.stop().catch(function(){}); vnRec = null; }
    if(vnAsrAbort){ vnAsrAbort.abort(); vnAsrAbort = null; }
    paintVoiceNoteRecorder();
  }
  function voiceNoteToggle(){
    if(!apiOn()){ showToast("语音笔记需要连上服务端"); return; }
    if(vnAsrAbort){ return; }
    if(!vnRec){
      var recording = pcmRecorder({ silenceMs:900, onAuto:function(){ if(vnRec === recording){ voiceNoteToggle(); } } });
      vnRec = recording;
      paintVoiceNoteRecorder();
      recording.start().catch(function(e){
        if(vnRec !== recording){ return; }
        voiceNoteCancelRecording();
        showToast("录不了音：" + ((e && e.message) || "设备不支持"));
      });
      return;
    }
    var rec = vnRec, cycle = vnCycle;
    vnRec = null;
    var controller = new AbortController();
    vnAsrAbort = controller;
    paintVoiceNoteRecorder();
    rec.stop().then(function(buf){
      return controller.signal.aborted ? null : asrSend(buf, controller.signal);
    }).then(function(r){
      if(cycle !== vnCycle){ return; }
      if(r && r.ok){ voiceNotePreview(r.text); }
      else { showToast("转写没成功：" + ((r && r.message) || "识别失败") + "，没有保存任何内容"); }
    }).catch(function(){
      if(cycle === vnCycle){ showToast("转写出错，没有保存任何内容"); }
    }).finally(function(){
      if(vnAsrAbort === controller){ vnAsrAbort = null; paintVoiceNoteRecorder(); }
    });
  }
  function voiceNotePreview(text){
    var mask = document.createElement("div");
    mask.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px";
    var modal = document.createElement("div");
    modal.className = "card";
    modal.style.cssText = "width:100%;max-width:420px;background:#fff;padding:18px";
    modal.innerHTML = '<h3 style="margin:0 0 6px;font-size:17px">转写预览</h3>'
      + '<p style="font-size:13px;color:#666;margin:0 0 10px">确认没问题再保存；不保存就点取消，什么都不会写入。</p>';
    var ta = document.createElement("textarea");
    ta.value = String(text || ""); ta.rows = 4;
    ta.style.cssText = "width:100%;box-sizing:border-box;font-size:14px;line-height:1.6;padding:10px;border:1px solid #d9d9e0;border-radius:10px;resize:vertical";
    modal.appendChild(ta);
    var row = document.createElement("div");
    row.style.cssText = "display:flex;gap:10px;margin-top:14px";
    var cancel = document.createElement("button");
    cancel.type = "button"; cancel.className = "btn btn-quiet"; cancel.textContent = "取消"; cancel.style.flex = "1";
    var save = document.createElement("button");
    save.type = "button"; save.className = "btn btn-primary"; save.textContent = "确认保存"; save.style.flex = "1";
    var opId = "vn-" + uuid(), submitted = null;
    cancel.addEventListener("click", function(){ if(!save.disabled){ mask.remove(); } });
    save.addEventListener("click", function(){
      var v = (ta.value || "").trim();
      if(!v){ showToast("内容是空的，没保存"); return; }
      if(v.length > 2000){ showToast("转写超过 2000 字，请缩短后保存"); return; }
      if(submitted !== null && submitted !== v){ opId = "vn-" + uuid(); }
      submitted = v;
      save.disabled = true;
      ta.readOnly = true;
      apiSend("POST", "/api/tomorrow/voice/notes", { text:v, operationId:opId }).then(function(r){
        if(r.ok && r.data && r.data.ok){
          mask.remove();
          showToast(r.data.created === false ? "这条已保存" : "已保存到语音笔记");
          renderFacts();
        } else {
          showToast("保存尚未确认：" + apiErr(r) + "，可重试");
          ta.readOnly = r.status === 0 || r.status >= 500;
        }
      }).finally(function(){ save.disabled = false; });
    });
    row.appendChild(cancel); row.appendChild(save);
    modal.appendChild(row);
    mask.appendChild(modal);
    mask.addEventListener("click", function(e){ if(e.target === mask && !save.disabled){ mask.remove(); } });
    document.body.appendChild(mask);
  }
  function youText(t){ return String(t == null ? "" : t).replace(/用户的/g, "你的").replace(/用户/g, "你").replace(/（(?:下|这|本|上)?周[一二三四五六日天]）/g, ""); } /* 傻瓜版：存的是「用户…」，显示成「你…」（只改显示） */
  function remoteTogglePin(f){
    if(!window.TomorrowAPI || !f || !f.id){ return; }
    var next = !f.pinned;
    TomorrowAPI.patch('/api/tomorrow/memory/' + encodeURIComponent(f.id), { version: f.version, mode: 'pin', pinned: next }).then(function(r){
      if(!r || r.ok === false){ if(window.showToast) showToast("置顶没改成（版本可能已变化），稍后重试"); return; }
      if(window.showToast) showToast(next ? "已置顶：这条会一直在记忆最前面" : "已取消置顶");
      /* 服务端 version +1，本地从后端重读一遍保持 CAS 同步 */
      if(window.TomorrowLocal && TomorrowLocal.refresh){ TomorrowLocal.refresh(["page-memory"]); }
      else { renderFacts(); }
    });
  }
  function renderFacts(){
    var list = $("#factList"); if(!list){ return; }
    list.innerHTML = "";
    /* 卡片网格只用于事实卡；次级视图（关于我/最近变了/已过时/不再提）是整行列表，表单与按钮不被挤窄 */
    list.classList.toggle("mem-grid", MEM_SECONDARY.indexOf(memSourceFilter) < 0);
    var countEl = $("#memGridCount");
    if(countEl){ countEl.textContent = MEM_SECONDARY.indexOf(memSourceFilter) >= 0 ? memSourceFilter : ""; }
    renderMemSourceTabs();
    if(memSourceFilter === "关于我"){
      list.innerHTML = '<div class="card" style="padding:12px;margin-bottom:12px"><p class="small" style="margin:0 0 8px">称呼和画像在「我的画像」里；下面汇总最近 200 个任务的成功回执和最近 50 个文件登记，不含未经确认的提醒送达。</p>' +
        '<button class="btn btn-ghost" type="button" data-sub="profile">打开我的画像</button></div>' +
        '<h3 style="font-size:var(--text-base);margin:4px 0 8px">我替你办成的事</h3><div id="aboutMeList"></div>';
      renderAboutMe();
      return;
    }
    /* P0（2026-12-13）：记忆的「最近变了」与「已过时」——后端 changelog / stale 读口此前没有前端入口 */
    if(memSourceFilter === "最近变了"){ renderChangeLog(list); return; }
    if(memSourceFilter === "已过时"){ renderStaleList(list); return; }
    if(memSourceFilter === "不再提"){ renderMutedTasks(list); return; }
    var shown = memSourceFilter === "全部" ? S.facts : S.facts.filter(function(f){ return memSourceOf(f) === memSourceFilter; });
    /* 目标/置顶优先展示：反复回来的目标与用户标记的重要记忆排最前（事实里已有 goal/pinned/topic，不额外请求） */
    shown = shown.slice().sort(function(a, b){ return (b.goal ? 1 : 0) - (a.goal ? 1 : 0) || (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0); });
    if(memSourceFilter === "语音"){
      /* B2：语音笔记（服务端显式保存的转写；独立域，不进每轮对话注入） */
      renderVoiceNoteSection(list);
    }
    if(countEl){ countEl.textContent = shown.length + " 条"; countEl.setAttribute("data-base-count", String(shown.length)); }
    if(!shown.length && memSourceFilter !== "语音"){
      list.innerHTML = '<p class="empty-note">' + (memSourceFilter === "全部" ? '还没有。平时随口说说你的事，或者说“记住：……”，我就记在这里。' : ('还没有从「' + memSourceFilter + '」来源记下的记忆。')) + '</p>';
    }
    shown.forEach(function(f){
      var item = document.createElement("div");
      item.className = "mem-item"; if(f.remote){ item.setAttribute("data-fact-id", f.id); }
      item.innerHTML = '<p class="txt">' + esc(youText(f.text)) +
        (f.pinned ? '<span class="tag tag-brief">置顶</span>' : '') +
        (f.goal ? '<span class="tag tag-ok">目标</span>' : '') +
        (f.topic ? '<span class="tag tag-topic">' + esc(f.topic) + '</span>' : '') +
        (f.declared ? '<span class="decl">你说的 · 未核实</span>' : '') + '<span class="mem-chev" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg></span></p>' +
        '<p class="src">来源：' + esc(f.source) + '</p>' +
        '<p class="cap">版本 v' + f.version + (f.updated ? ' · 上次更正：' + esc(f.updated) : ' · 尚未更正过') + '</p>' +
        '<div class="row"><button class="btn btn-quiet" type="button" data-pin>' + (f.pinned ? '取消置顶' : '置顶') + '</button>' +
        '<button class="btn btn-ghost" type="button" data-fix>更正</button>' +
        '<button class="btn btn-quiet" type="button" data-move>移入禁忌</button></div>' +
        '<form class="inline-form" hidden><input class="mini-input" type="text" value="' + esc(f.text) + '" aria-label="更正内容">' +
        '<span style="display:flex;gap:8px"><button class="btn btn-primary" type="submit" style="flex:1">保存更正（版本 +1）</button>' +
        '<button class="btn btn-ghost" type="button" data-cancel>取消</button></span></form>';
      $("[data-fix]", item).addEventListener("click", function(){ $("form", item).hidden = false; $("input", item).focus(); });
      $("[data-pin]", item).addEventListener("click", function(){ if(f.remote){ remoteTogglePin(f); } else { f.pinned = !f.pinned; save(); renderFacts(); } });
      $("[data-cancel]", item).addEventListener("click", function(){ $("form", item).hidden = true; });
      $("form", item).addEventListener("submit", function(e){
        e.preventDefault();
        var v = $("input", item).value.trim();
        if(!v){ return; }
        if(f.remote){ remoteFixFact(f, v); return; }
        f.text = v; f.version += 1; f.updated = "刚刚"; f.source = "对话 · 更正";
        save(); renderFacts(); renderCounts();
        showToast("已更正，现在是 v" + f.version);
      });
      $("[data-move]", item).addEventListener("click", function(){
        if(f.remote){ remoteFactToTaboo(f); return; }
        S.facts = S.facts.filter(function(x){ return x.id !== f.id; });
        S.taboos.push({ id:"tb" + Date.now(), text:f.text, source:"你从事实记忆移入", at:"刚刚" });
        save(); renderFacts(); renderTaboos(); renderCounts();
        showToast("已移入禁忌：不再提醒，但没有删除");
      });
      item.setAttribute("role", "button"); item.setAttribute("tabindex", "0");
      item.setAttribute("aria-expanded", "false");
      item.setAttribute("aria-label", youText(f.text) + "，点开可以更正、置顶或删除");
      var toggleOpen = function(){
        var open = item.classList.toggle("open");
        item.setAttribute("aria-expanded", open ? "true" : "false");
      };
      item.addEventListener("click", function(e){ if(e.target.closest("button,form,input,textarea,label")){ return; } toggleOpen(); });
      item.addEventListener("keydown", function(e){ if((e.key === "Enter" || e.key === " ") && e.target === item){ e.preventDefault(); toggleOpen(); } });
      list.appendChild(item);
    });
  }
  /* ---------- 版本冲突 ---------- */
  function renderConflicts(){
    var box = $("#conflictBox"); if(!box){ return; }
    box.innerHTML = "";
    S.conflicts.forEach(function(cf){
      var el = document.createElement("div");
      el.className = "banner banner-warn"; el.setAttribute("role","status");
      el.innerHTML = '<span class="tx"><b>这条在两台设备上都改过：</b>「' + esc(cf.topic) + '」。' + esc(cf.source) + '。选一份保留，另一份会留进历史版本，不会直接删掉。</span>';
      var wrap = document.createElement("div");
      wrap.className = "card"; wrap.style.marginTop = "-4px";
      wrap.innerHTML = '<p style="font-size:var(--text-md);color:var(--color-ink-2);line-height:1.5;margin-bottom:10px">本机：' + esc(cf.localText) + '<br>另一台：' + esc(cf.remoteText) + '</p>' +
        '<div style="display:flex;flex-direction:column;gap:8px">' +
        '<button class="btn btn-ghost" type="button" data-keep="local" style="width:100%">保留本机版本</button>' +
        '<button class="btn btn-ghost" type="button" data-keep="remote" style="width:100%">保留另一台版本</button></div>';
      $$("[data-keep]", wrap).forEach(function(b){
        b.addEventListener("click", function(){
          var keep = b.getAttribute("data-keep") === "local" ? cf.localText : cf.remoteText;
          S.facts.push({ id:"f" + Date.now(), text:cf.topic + "：" + keep.replace(/（.*?）/g, ""), source:"冲突处理 · 你选的版本", version:3, declared:false, updated:"刚刚" });
          S.conflicts = S.conflicts.filter(function(x){ return x.id !== cf.id; });
          save(); renderConflicts(); renderFacts(); renderCounts();
          showToast("冲突已处理，保留了你选的版本");
        });
      });
      box.appendChild(el); box.appendChild(wrap);
    });
  }
  /* ---------- 禁忌区（记忆页 + 我的页同一份数据） ---------- */
  /* 服务端给的一些来源/标签文案带内部叫法，展示前统一换成人话（不改数据，只改显示） */
  function userFacing(s){
    return String(s || "")
      .replace(/屏蔽链/g, "不再提")
      .replace(/规则版/g, "")
      .replace(/规则拟合/g, "")
      .replace(/推断/g, "我估的")
      .replace(/处置\s*·\s*/g, "")
      .replace(/执行\s*·\s*/g, "")
      .replace(/\s*·\s*·\s*/g, " · ")
      .trim();
  }
  function renderTaboos(){
    var list = $("#tabooList"), empty = $("#tabooEmpty");
    if(list){
      list.innerHTML = "";
      S.taboos.forEach(function(tb){
        var el = document.createElement("div");
        el.className = "taboo-item";
        el.innerHTML = '<p style="font-size:var(--text-sm)">' + esc(youText(tb.text)) + '</p>' +
          '<p style="font-size:var(--text-xs);color:var(--color-ink-4);margin-top:2px">来源：' + esc(userFacing(tb.source)) + ' · ' + esc(tb.at) + '</p>' +
          '<div style="display:flex;gap:8px;margin-top:8px"><button class="btn btn-ghost" type="button">恢复提醒</button></div>';
        $("button", el).addEventListener("click", function(){ restoreTaboo(tb.id); });
        list.appendChild(el);
      });
      if(empty){ empty.hidden = S.taboos.length > 0; }
    }
    var ml = $("#mineTabooList"), me = $("#mineTabooEmpty");
    if(ml){
      ml.innerHTML = "";
      S.taboos.forEach(function(tb){
        var el = document.createElement("div");
        el.className = "taboo-item"; el.style.marginTop = "0 0 10px";
        el.innerHTML = '<p style="font-size:var(--text-sm)">' + esc(youText(tb.text)) + '</p>' +
          '<p style="font-size:var(--text-xs);color:var(--color-ink-4);margin-top:2px">' + esc(userFacing(tb.source)) + ' · ' + esc(tb.at) + '</p>' +
          '<div style="display:flex;gap:8px;margin-top:8px"><button class="btn btn-ghost" type="button">恢复提醒</button></div>';
        $("button", el).addEventListener("click", function(){ restoreTaboo(tb.id); });
        ml.appendChild(el);
      });
      if(me){ me.hidden = S.taboos.length > 0; }
    }
    if(typeof renderSysTaboos === "function"){ renderSysTaboos(); }
    renderCounts();
  }
  function restoreTaboo(id){
    if(apiOn() && !/^tb\d/.test(String(id))){ remoteRestoreTaboo(id); return; }
    S.taboos = S.taboos.filter(function(x){ return x.id !== id; });
    save(); renderTaboos();
    showToast("已恢复提醒");
  }
  function refreshTaboo(){ renderTaboos(); }
  /* ---------- 偏好（真的影响判断：渲染到记忆页与我的页两处容器） ---------- */
  function renderPrefs(){
    $$("[data-prefs]").forEach(function(box){
      box.innerHTML = "";
      PREF_DEFS.forEach(function(d){
        var row = document.createElement("div");
        row.className = "pref-row";
        /* quietNight 的延后时间不是写死的「明早」：随 defer9 偏好实时算（明天 9:00 / 1 小时后） */
        var desc = d.key === "quietNight" ? ("急事除外。打开后，夜间新卡一律延后到" + deferLabel() + "。") : d.desc;
        row.innerHTML = '<span class="tx"><b>' + d.label + '</b><span>' + desc + '</span></span>';
        var sw = document.createElement("button");
        sw.className = "switch"; sw.type = "button"; sw.setAttribute("role","switch");
        sw.setAttribute("aria-checked", S.prefs[d.key] ? "true" : "false");
        sw.setAttribute("aria-label", d.label);
        sw.addEventListener("click", function(){
          if(apiOn()){ remoteTogglePref(d); return; }
          S.prefs[d.key] = !S.prefs[d.key];
          save(); renderPrefs(); renderToday();
          showToast("「" + d.label + "」已" + (S.prefs[d.key] ? "打开" : "关闭") + "，判断已跟着变");
        });
        row.appendChild(sw);
        box.appendChild(row);
      });
    });
    renderCounts();
  }
  /* ---------- N5 通知与提醒（本地四开关 + 安静/汇总回执 + 推送订阅状态行） ---------- */
  var NOTIFY_DEFS = [
    { key:"pushNow", label:"判断结果到了就推", short:"判断结果", desc:"现在给、改形态的卡片有新消息就推给你。" },
    { key:"pushBrief", label:"早报按时推（暂未接入）", short:"早报（未接入）", desc:"早报目前只在今日页/我的页生成；系统推送暂未接入，这个开关先保留偏好，接入后按它生效。" },
    { key:"pushRemind", label:"日程与任务到点提醒", short:"到点提醒", desc:"日程提醒、任务到期和定时例程到点时推你一下；铃铛里的站内提醒始终保留。" }
  ];
  var notifySub = { status:"idle" }; /* idle/checking/local/noconfig/unsupported/denied/ready/subscribing/subscribed */
  function renderNotify(){
    var master = $("#notifyMaster"), group = $("#notifyPushGroup");
    if(!master){ return; }
    master.setAttribute("aria-checked", S.notify.enabled ? "true" : "false");
    group.setAttribute("aria-disabled", S.notify.enabled ? "false" : "true");
    group.style.opacity = S.notify.enabled ? "" : ".45";
    NOTIFY_DEFS.forEach(function(d){
      var sw = $("[data-notify=" + d.key + "]");
      if(!sw){ return; }
      sw.disabled = !S.notify.enabled;
      sw.setAttribute("aria-checked", S.notify[d.key] ? "true" : "false");
    });
    var quiet = $("#notifyQuietReceipt"), sum = $("#notifySummary");
    if(quiet){
      if(S.prefs.quietNight){
        quiet.textContent = "夜间不推：已开，延后到" + deferLabel() + "。";
      } else {
        quiet.innerHTML = "夜间推不推还没定——在<a href=\"#\" id=\"notifyPrefLink\" style=\"color:var(--color-brand)\">偏好</a>里打开「晚上 10 点后不推新卡」，这里会跟着显示。";
        var pl = $("#notifyPrefLink");
        if(pl){ pl.addEventListener("click", function(e){ e.preventDefault(); var b = document.querySelector("[data-prefs]"); if(b && b.closest(".card")){ b.closest(".card").scrollIntoView({behavior:"smooth"}); } }); }
      }
    }
    if(sum){
      if(!S.notify.enabled){
        sum.textContent = "推送现在是关着的，什么都不会推；打开上面的总开关后，这里会告诉你正在推什么。";
      } else {
        var names = NOTIFY_DEFS.filter(function(d){ return S.notify[d.key]; }).map(function(d){ return d.short; });
        sum.textContent = names.length ? ("正在推：" + names.join("、") + "。") : "总开关开了，但还没选推什么——上面三项至少打开一项，才会有推送。";
      }
    }
    renderNotifySub();
  }
  function renderNotifySub(){
    var row = $("#notifySubText"), btn = $("#notifySubBtn");
    if(!row){ return; }
    var texts = {
      idle: "推送通道状态：检查中…",
      local: "未填接口地址：订阅暂不可用，开关先存本地（只定意图，不承诺送达）。",
      checking: "正在检查推送通道…",
      noconfig: "推送通道未配置（后端 vapid 未设置）——订阅暂不可用。",
      unsupported: (/iP(hone|od|ad)/.test(navigator.userAgent || "") && !navigator.standalone) ? "iPhone/iPad 的浏览器标签页收不到推送：点 Safari 分享按钮 →「添加到主屏幕」，再从主屏打开这里订阅；现在开关只记录意图。" : "内测阶段暂未接入推送通道（需要浏览器推送服务）；开关只记录你的意图，打开后我会按意图推送。",
      denied: "浏览器已拒绝通知权限——去浏览器设置里允许通知后重试。", needperm: "浏览器还没允许通知——点右侧「开启通知」，允许后就能订阅推送。",
      ready: "推送通道就绪：点右侧按钮订阅，之后按上面开关推送。", requesting: "正在请求浏览器通知权限…",
      subscribing: "正在订阅…",
      subscribed: "已订阅：按上面开关推送；取消订阅会停止到达。",
      fail: "订阅失败：请确认浏览器允许通知，或稍后重试（开关不受影响）。"
    };
    row.textContent = texts[notifySub.status] || texts.idle;
    if(!btn){ return; }
    if(notifySub.status === "ready"){ btn.disabled = false; btn.textContent = "订阅"; }
    else if(notifySub.status === "subscribed"){ btn.disabled = false; btn.textContent = "取消订阅"; }
    else if(notifySub.status === "needperm" || notifySub.status === "requesting"){ btn.disabled = notifySub.status === "requesting"; btn.textContent = notifySub.status === "requesting" ? "请求中…" : "开启通知"; }
    else { btn.disabled = true; btn.textContent = notifySub.status === "subscribing" ? "订阅中…" : "订阅"; }
  }
  function checkPushChannel(){
    var base = TomorrowAPI.base();
    if(base === null){ notifySub.status = "local"; renderNotifySub(); return; }
    if(!notifyConsentBusy){
      var revision = ++notifyConsentRevision, owner = notifyPageOwner();
      TomorrowAPI.get(TomorrowAPI.endpoints.pushSubscribe + "?view=consent").then(function(saved){
        if(notifyConsentBusy || revision !== notifyConsentRevision || base !== TomorrowAPI.base() || owner !== notifyPageOwner() ||
           !saved || saved.object !== "push-consent" || (owner && saved.ownerId !== owner)){ return; }
        if(saved.explicit || saved.subscribed){
          ["enabled","pushNow","pushBrief","pushRemind"].forEach(function(key){ S.notify[key] = saved[key]; });
          save(); renderNotify();
        }
      });
    }
    notifySub.status = "checking"; renderNotifySub();
    TomorrowAPI.get(TomorrowAPI.endpoints.pushVapid).then(function(res){
      if(!res || typeof res.publicKey !== "string" || !res.publicKey){
        notifySub.status = "noconfig"; renderNotifySub(); return;
      }
      if(typeof window === "undefined" || !("PushManager" in window) || !("serviceWorker" in navigator)){
        notifySub.status = "unsupported"; renderNotifySub(); return;
      }
      notifySub.publicKey = res.publicKey;
      if(!("Notification" in window) || typeof Notification.requestPermission !== "function"){ notifySub.status = "unsupported"; renderNotifySub(); return; }
      if(Notification.permission !== "granted"){
        notifySub.status = Notification.permission === "denied" ? "denied" : "needperm"; renderNotifySub(); return;
      }
      notifySub.status = "ready"; renderNotifySub();
    }, function(){ notifySub.status = "noconfig"; renderNotifySub(); });
  }
  function subscribePush(){
    if(notifySub.status !== "ready"){ return; }
    notifySub.status = "subscribing"; renderNotifySub();
    navigator.serviceWorker.register("/sw.js").then(function(){
      return navigator.serviceWorker.ready;
    }).then(function(reg){
      return reg.pushManager.getSubscription().then(function(existing){
        return existing || reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey: urlBase64ToUint8Array(notifySub.publicKey) });
      })
        .then(function(sub){
          var json = sub.toJSON ? sub.toJSON() : null;
          var body = json ? { endpoint: json.endpoint, keys: json.keys, consent: Object.assign({}, S.notify) } : null;
          if(!body){ throw new Error("subscription shape"); }
          return TomorrowAPI.post(TomorrowAPI.endpoints.pushSubscribe, body).then(function(ok){
            if(ok){ notifySub.status = "subscribed"; showToast("已订阅推送"); }
            else { notifySub.status = "ready"; showToast("订阅没保存到后端，稍后重试"); }
            renderNotifySub();
          });
        });
    }).catch(function(){
      notifySub.status = "fail"; renderNotifySub(); showToast("订阅失败：允许通知后再试");
    });
  }
  function unsubscribePush(){
    if(notifySub.status !== "subscribed"){ return; }
    navigator.serviceWorker.ready.then(function(reg){
      return reg.pushManager.getSubscription();
    }).then(function(sub){
      var q = sub && sub.endpoint ? ("?endpoint=" + encodeURIComponent(sub.endpoint)) : "";
      return TomorrowAPI.del(TomorrowAPI.endpoints.pushUnsubscribe + q);
    }).then(function(ok){
      notifySub.status = "ready";
      renderNotifySub();
      showToast(ok ? "已取消订阅" : "取消订阅没到达后端，稍后重试");
    }).catch(function(){
      notifySub.status = "ready";
      renderNotifySub();
      showToast("取消订阅没到达后端，稍后重试");
    });
  }
  function urlBase64ToUint8Array(base64String){
    var padding = "=".repeat((4 - base64String.length % 4) % 4);
    var base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    var raw = atob(base64);
    var arr = new Uint8Array(raw.length);
    for(var i = 0; i < raw.length; i++){ arr[i] = raw.charCodeAt(i); }
    return arr;
  }
  var notifyMasterBtn = $("#notifyMaster"), notifySubBtn = $("#notifySubBtn");
  var notifyConsentBusy = false, notifyConsentRevision = 0;
  function notifyPageOwner(){
    if(typeof document === "undefined"){ return ""; }
    var page = document.documentElement;
    if(page.style.visibility === "hidden"){ return null; } /* 账号切换中，丢弃旧请求回包 */
    return page.dataset.authOwner || "";
  }
  function toggleNotify(key, label){
    if(notifyConsentBusy || notifyPageOwner() === null){ return; }
    var next = Object.assign({}, S.notify);
    next[key] = !next[key];
    function apply(){
      S.notify = next; save(); renderNotify();
      showToast("「" + label + "」已" + (next[key] ? "打开" : "关闭"));
    }
    if(TomorrowAPI.base() === null){ apply(); return; }
    notifyConsentBusy = true;
    notifyConsentRevision += 1;
    var owner = notifyPageOwner(), base = TomorrowAPI.base();
    TomorrowAPI.post(TomorrowAPI.endpoints.pushSubscribe, Object.assign({action:"consent"}, next)).then(function(result){
      notifyConsentBusy = false;
      if(owner !== notifyPageOwner() || base !== TomorrowAPI.base()){ return; }
      if(result === true || (result && result.object === "push-consent" && result.ok && (!owner || result.ownerId === owner) &&
          ["enabled","pushNow","pushBrief","pushRemind"].every(function(flag){ return result[flag] === next[flag]; }))){ apply(); }
      else { showToast("推送设置未确认，请重试"); if(typeof checkPushChannel === "function"){ checkPushChannel(); } }
    }, function(){ notifyConsentBusy = false; showToast("推送设置未确认，请重试"); });
  }
  if(notifyMasterBtn){
    notifyMasterBtn.addEventListener("click", function(){
      toggleNotify("enabled", "允许推送");
    });
  }
  NOTIFY_DEFS.forEach(function(d){
    var sw = $("[data-notify=" + d.key + "]");
    if(sw){ sw.addEventListener("click", function(){
      if(!S.notify.enabled){ return; }
      toggleNotify(d.key, d.label);
    }); }
  });
  if(notifySubBtn){ notifySubBtn.addEventListener("click", function(){
    if(notifySub.status === "ready"){ subscribePush(); }
    else if(notifySub.status === "subscribed"){ unsubscribePush(); }
    else if(notifySub.status === "needperm"){
      notifySub.status = "requesting"; renderNotifySub(); Notification.requestPermission().then(function(perm){ notifySub.status = perm === "granted" ? "ready" : (perm === "denied" ? "denied" : "needperm"); renderNotifySub(); showToast(perm === "granted" ? "通知已开启——现在可以订阅推送了" : (perm === "denied" ? "没开通知权限：订阅推送需要它，可在浏览器设置里允许后重试" : "还没选择授权，可以再点一次「开启通知」")); }, function(){ notifySub.status = "needperm"; renderNotifySub(); showToast("通知授权没成功，稍后再试"); });
    }
  }); }
  var calViewAllBtn = $("#calViewAll");
  if(calViewAllBtn){ calViewAllBtn.addEventListener("click", function(){
    var brief = (S.vizPages || []).filter(function(p){ return p.kind === "brief"; })[0];
    if(brief){ openViz(brief.id); }
    else { showToast("还没有简报可视化页——去对话里说「生成简报」"); }
  }); }
  /* ---------- N5 今天的日程（对接 /api/tomorrow/calendar 今天桶；task-125 起后端该读口统一为 SQLite 正式日程 + 旧 calendar.json 兼容条目；冲突只用后端 conflicts，不猜时长） ---------- */
  var calData = { items: [], source: "local" };
  function fmtCalTime(iso){
    try {
      var d = new Date(iso);
      if(!Number.isFinite(d.getTime())){ return ""; }
      return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") + (d.getSeconds() ? ":" + String(d.getSeconds()).padStart(2, "0") : "");
    } catch(e){ return ""; }
  }
  /* 批次3 ③：日历条目映射——inferred/derivedFrom 原样带上（推断条目要显示「推断，待确认」并保留来源） */
  function mapCalItem(it){
    return { id: it.id, title: it.title, startAt: it.startAt || it.when, endAt: it.endAt || null,
      expired: !!it.expired,
      inferred: it.inferred === true,
      derivedFrom: Array.isArray(it.derivedFrom) ? it.derivedFrom.slice(0, 5) : [],
      conflicts: Array.isArray(it.conflicts) ? it.conflicts : [] };
  }
  function renderCalCard(){
    var head = $("#calHead"), list = $("#calList"), empty = $("#calEmpty"), count = $("#calCount");
    if(!list){ return; }
    var items = (Array.isArray(calData.items) ? calData.items : []).slice().sort(function(a, b){
      var ta = a.startAt ? new Date(a.startAt).getTime() : 0, tb = b.startAt ? new Date(b.startAt).getTime() : 0;
      if(!Number.isFinite(ta)){ ta = 0; } if(!Number.isFinite(tb)){ tb = 0; }
      return ta - tb;
    });
    if(count){ count.textContent = "今天 · " + items.length + " 个日程"; }
    /* R10.4：这个 N5「今天的日程」和下面的「日历」是两套数据——它空的时候日历里可能已有今天日程，
       再显示「今天还没有记下的日程」就是自相矛盾。空则整块收起（标题+卡都藏），真正日历在顶部；有内容才显示。 */
    var calBox = list.closest ? list.closest('.card') : null;
    var calHeadTitle = calBox && calBox.previousElementSibling && calBox.previousElementSibling.classList && calBox.previousElementSibling.classList.contains('sec-title') ? calBox.previousElementSibling : null;
    if(!items.length){
      if(head){ head.hidden = true; }
      list.innerHTML = "";
      if(empty){ empty.hidden = false; }
      if(calBox){ calBox.hidden = true; }
      if(calHeadTitle){ calHeadTitle.hidden = true; }
      return;
    }
    if(calBox){ calBox.hidden = false; }
    if(calHeadTitle){ calHeadTitle.hidden = false; }
    if(head){ head.hidden = false; }
    if(empty){ empty.hidden = true; }
    list.innerHTML = "";
    var nowMs = Date.now();
    var nextTagged = false;
    items.forEach(function(it){
      var ev = document.createElement("div");
      ev.className = "cal-ev";
      if(it.inferred && it.derivedFrom && it.derivedFrom.length){ ev.setAttribute("data-derived-from", it.derivedFrom.join(",")); }
      var t = fmtCalTime(it.startAt || it.when);
      var stMs = it.startAt ? new Date(it.startAt).getTime() : 0;
      var upcoming = Number.isFinite(stMs) && stMs > nowMs && !nextTagged;
      if(upcoming){ nextTagged = true; }
      var html = '<div class="viz-tl-row"><span class="viz-tl-t">' + esc(t || "--:--") + '</span>' +
        '<span class="viz-tl-n">' + esc(it.title || "") + '</span>' +
        (it.inferred ? '<span class="tag tag-later" title="按你聊到的时间整理，等你确认">待你确认</span>' : "") +
        (it.expired ? '<span class="tag tag-later">已过期</span>' : "") +
        (upcoming ? '<span class="tag tag-next">接下来</span>' : "") +
        '</div>';
      (Array.isArray(it.conflicts) ? it.conflicts : []).forEach(function(cf){
        html += '<p class="cal-conflict"><span class="cal-dot" aria-hidden="true"></span>和「' + esc(cf.title || "") + '」重叠了</p>';
      });
      ev.innerHTML = html;
      list.appendChild(ev);
    });
  }
  function fetchCalendar(){
    var base = TomorrowAPI.base();
    if(base === null){
      calData = { items: [], source: "local" };
      renderCalCard();
      return;
    }
    TomorrowAPI.get(TomorrowAPI.endpoints.calendar).then(function(res){
      if(res && res.object === "calendar" && Array.isArray(res.buckets)){
        var today = null;
        res.buckets.forEach(function(b){ if(b.bucket === "today"){ today = b; } });
        calData = {
          source: "remote",
          items: (today && Array.isArray(today.items)) ? today.items.map(mapCalItem) : []
        };
      } else if(res && Array.isArray(res.items)){
        /* 合同兼容：也接受顶层扁平 items（按 bucket 取今天；没有 bucket 字段就全取） */
        calData = {
          source: "remote",
          items: res.items.filter(function(it){ return !it.bucket || it.bucket === "today"; }).map(mapCalItem)
        };
      } else {
        calData = { items: [], source: "remote-empty" };
      }
      renderCalCard();
    }, function(){ calData = { items: [], source: "remote-fail" }; renderCalCard(); });
  }
  var calDeriveBtn = $("#calDeriveBtn");
  if(calDeriveBtn){
    calDeriveBtn.addEventListener("click", function(){
      calDeriveBtn.disabled = true;
      apiSend("GET", TomorrowAPI.endpoints.calendar + "?view=derive-sources").then(function(r){
        if(!r.ok){ throw new Error(apiErr(r)); }
        var items = r.data.items || [];
        if(!items.length){ showToast("还没有带明确时间的事件，先在对话中记下一个安排。"); return; }
        var previous = $("#calDerivePicker"); if(previous){ previous.remove(); }
        var panel = document.createElement("div"); panel.id = "calDerivePicker";
        var label = document.createElement("label"); label.textContent = "选择要加入日历的事件"; label.htmlFor = "calDeriveSource";
        var select = document.createElement("select"); select.id = "calDeriveSource"; select.style.cssText = "display:block;width:100%;margin:8px 0";
        items.forEach(function(item){ var option = document.createElement("option"); option.value = item.eventId; option.textContent = item.title; select.appendChild(option); });
        var confirm = document.createElement("button"); confirm.className = "btn btn-primary"; confirm.textContent = "加入日历"; confirm.type = "button";
        var cancel = document.createElement("button"); cancel.className = "btn btn-quiet"; cancel.textContent = "取消"; cancel.type = "button"; cancel.onclick = function(){ panel.remove(); };
        confirm.onclick = function(){
          confirm.disabled = true;
          apiSend("POST", TomorrowAPI.endpoints.calendar, { action:"derive", eventId:select.value }).then(function(result){
            if(!result.ok){ throw new Error(apiErr(result)); }
            showToast(result.data.created === false ? "这条日程已在日历中" : "已加进日历，时间是从聊天里整理的");
            panel.remove(); fetchCalendar();
          }).catch(function(error){ showToast("没整理成：" + error.message); }).finally(function(){ confirm.disabled = false; });
        };
        panel.appendChild(label); panel.appendChild(select); panel.appendChild(confirm); panel.appendChild(cancel); calDeriveBtn.parentNode.after(panel);
      }).catch(function(error){ showToast("没读取到事件：" + error.message); }).finally(function(){ calDeriveBtn.disabled = false; });
    });
  }
  /* 语音偏好开关（我的页静态三枚，按标签映射到偏好键） */
  var VOICE_PREF_MAP = { "语音朗读回复":"voiceRead", "语音显示字幕":"voiceCaps", "打字回复朗读":"typeRead" };
  $$(".switch[data-pref]").forEach(function(sw){
    var key = VOICE_PREF_MAP[sw.getAttribute("data-pref")];
    if(!key){ return; }
    sw.setAttribute("aria-checked", S.prefs[key] ? "true" : "false");
    sw.addEventListener("click", function(){
      S.prefs[key] = !S.prefs[key];
      sw.setAttribute("aria-checked", S.prefs[key] ? "true" : "false");
      save();
      /* task-115：asr=语音显示字幕 / tts=打字回复朗读 / read=语音朗读回复；本机立即生效，账号同步带快照 CAS，失败明确提示不静默。 */
      TomorrowAPI.syncSettings({ voice: { asr: !!S.prefs.voiceCaps, tts: !!S.prefs.typeRead, read: !!S.prefs.voiceRead } }).then(function(r){
        if(!r || !r.ok){
          var d = (r && r.data) || {};
          showToast("语音设置已在本机生效，但没同步到账号：" + (d.message || d.code || ("HTTP " + (r ? r.status : "?"))));
        }
      });
      if(key === "voiceCaps"){ vsTranscript.hidden = !S.prefs.voiceCaps; vsCaps.setAttribute("aria-pressed", S.prefs.voiceCaps ? "true" : "false"); }
      showToast("「" + sw.getAttribute("data-pref") + "」已" + (S.prefs[key] ? "打开" : "关闭"));
    });
  });
  /* ---------- 认识我 · 6 维 ---------- */
  window.__tmProfileApply = function(f){ /* 12-10 P1：服务端资料为准，写回本机显示 */ if(!f){ return; } var ch = false; [["userName","name"],["identity","identity"],["focus","focus"]].forEach(function(kv){ if(typeof f[kv[0]] === "string" && f[kv[0]] && f[kv[0]] !== S[kv[1]]){ S[kv[1]] = f[kv[0]]; ch = true; } }); var DM = { rhythm:"rhythm", energy:"energy", focus:"focusTime", scene:"lifeScene", stage:"stage", cogneed:"cogneed" }; S.dims.forEach(function(dm){ var v = f[DM[dm.key]]; if(typeof v === "string" && v && v !== dm.value){ dm.value = v; dm.source = "你改的"; ch = true; } }); if(ch){ save(); renderToday(); renderDims(); } return { name: S.name, identity: S.identity, focus: S.focus, dims: S.dims.map(function(d){ return { key: d.key, value: d.value, source: d.source }; }) }; };
  function renderDims(){
    var box = $("#dimList"); if(!box){ return; }
    box.innerHTML = "";
    S.dims.forEach(function(dm){
      var def = null;
      DIM_DEFS.forEach(function(x){ if(x.key === dm.key){ def = x; } });
      if(!def){ return; }
      var row = document.createElement("div");
      row.className = "dim-row";
      var infer = dm.source.indexOf("推断") === 0;
      row.innerHTML = '<span class="tx"><b>' + def.label + (dm.source ? '<span class="dim-src' + (infer ? " infer" : "") + '">' + esc(dm.source) + '</span>' : '') + '</b>' +
        '<span class="val">' + (dm.value ? esc(dm.value) : "未设置") + '</span><span class="dim-opts" hidden></span></span>';
      var btn = document.createElement("button");
      btn.className = "dim-edit"; btn.type = "button"; btn.textContent = "改"; btn.setAttribute("aria-label", "修改" + def.label);
      btn.addEventListener("click", function(){
        var opts = $(".dim-opts", row);
        var open = opts.hidden;
        opts.hidden = !open;
        if(open && !opts.children.length){
          def.options.forEach(function(op){
            var c = document.createElement("button");
            c.className = "chip-btn" + (op === dm.value ? " on" : ""); c.type = "button"; c.textContent = op;
            c.addEventListener("click", function(){
              dm.value = op; dm.source = "你改的"; if(window.__v4SaveDim){ window.__v4SaveDim(dm.key, op); } /* 12-10 P1：认识我存服务端，与「我的画像」同一份 */
              save(); renderDims();
              showToast(def.label + "已按你改的为准");
            });
            opts.appendChild(c);
          });
        }
      });
      row.appendChild(btn);
      box.appendChild(row);
    });
  }
  /* ---------- 我的资料 ---------- */
  var profileOpen = $("#profileOpen"), profilePanel = $("#profilePanel");
  if(profileOpen && profilePanel){
    profileOpen.addEventListener("click", function(){
      profilePanel.hidden = !profilePanel.hidden;
      if(!profilePanel.hidden){
        $("#profileName").value = S.name || "";
        $("#profileIdentity").value = S.identity || "";
        $("#profileFocus").value = S.focus || "";
      }
    });
    $("#profileForm").addEventListener("submit", function(e){
      e.preventDefault();
      S.name = $("#profileName").value.trim();
      S.identity = $("#profileIdentity").value.trim();
      S.focus = $("#profileFocus").value.trim();
      save(); renderToday();
      profilePanel.hidden = true;
      if(window.__v4SaveProfile){ window.__v4SaveProfile({ userName: S.name, identity: S.identity, focus: S.focus }, "资料已保存，明天页的称呼会跟着变"); } else { showToast("资料已保存，明天页的称呼会跟着变"); }
    });
  }
  /* ---------- 生成早报（只按当前真实数据现算，没有数据就如实说没有） ---------- */
  function composeBrief(){
    var parts = [];
    var shown = S.cards.filter(function(c){ return c.decision !== "drop"; });
    if(shown.length){ parts.push("今天有 " + shown.length + " 张卡片等你看，最上面是「" + shown[0].title + "」。"); }
    var undone = S.tasks.filter(function(t){ return t.disp.key === "pending"; }).length;
    if(undone){ parts.push("任务页还有 " + undone + " 件待处置，点开任务能看结果和过程。"); }
    if(S.ref.schedule.length){ parts.push("今天 " + S.ref.schedule.length + " 个日程：" + S.ref.schedule.map(function(x){ return x.t + " " + x.n; }).join("、") + "。"); }
    if(!parts.length){ return "还没有可汇总的事。有新动静我会先记下来，到时候一起告诉你。"; }
    if(S.prefs.brief3){ parts = parts.slice(0, 3); }
    return parts.join("");
  }
  var briefGenBtn = $("#briefGen");
  if(briefGenBtn){ briefGenBtn.addEventListener("click", function(){
    /* A5/G1：不再把生成结果持久化到 S.brief 冒充「今天」（跨日/改任务后会旧）；
       改为清掉旧快照，重新拉服务端同源实时快照（/api/tomorrow/brief）。离线才用本机数据现算。 */
    S.brief = "";
    save();
    if(apiOn()){ renderToday(); showToast("已按当前数据重新生成今日简报"); goTab("today"); return; }
    renderToday();
    showToast("早报已按当前数据生成，去今日页看");
    goTab("today");
  }); }

  /* ---------- 简报三份（后端泳道 C 建 /api/tomorrow/briefs，返回 {morning,evening,health} 三份文本；
     apiOn 时拉取并在今日简报区各显示一小节；后端没数据时 BRIEFS3 为空，本机简报原样不动） ---------- */
  var BRIEFS3 = null, brief3Asked = false;
  function brief3Fetch(){
    if(!apiOn() || brief3Asked){ return; }
    brief3Asked = true;
    TomorrowAPI.get("/api/tomorrow/briefs").then(function(d){
      if(!d || typeof d !== "object"){ return; }
      var secs = [];
      if(d.morning){ secs.push(["早报", d.morning]); }
      if(d.evening){ secs.push(["晚报", d.evening]); }
      if(d.health){ secs.push(["健康", d.health]); }
      BRIEFS3 = secs.length ? secs : null;
      renderBrief3();
    });
  }
  function renderBrief3(){
    var host = $("#brief3Host"); if(!host){ return; }
    host.innerHTML = "";
    if(!BRIEFS3 || !BRIEFS3.length){ host.hidden = true; return; }
    host.hidden = false;
    BRIEFS3.forEach(function(pair){
      var s = document.createElement("div");
      s.className = "brief3-sec";
      var h = document.createElement("h4");
      h.textContent = pair[0];
      var p = document.createElement("p");
      p.textContent = String(pair[1] == null ? "" : pair[1]).trim();
      s.appendChild(h); s.appendChild(p);
      host.appendChild(s);
    });
  }

  /* 首屏授权 · 共用的「开启通知」：只在用户点首屏通知行时调用，绝不自动调用。
     复用既有 VAPID / sw.js / /api/tomorrow/push 订阅与 consent；成功后才显示「已开启」。
     返回 Promise<{ok, reason, message}>；失败/不支持/拒绝都是如实结果，不抛给首屏。 */
  /* 2026-12-15（R8.7）首推钩子：引导选完 / 已导引用户开启通知后，触发第一条信息推送（带钩子文案；每账号只发一次，服务端 dedup 兜底）。
     仅当通知真的已开（enabled+pushNow+浏览器 granted）才调用；失败静默不打扰（不弹错、不阻塞引导）。 */
  window.__tmFirstPushHook = function(opts){
    opts = opts || {};
    function done(o){ return Promise.resolve(o); }
    try {
      var owner = ""; try { owner = localStorage.getItem("tm-owner") || ""; } catch(e){}
      var localKey = "tm-first-push." + (owner || "_");
      try { if(localStorage.getItem(localKey) === "1"){ return done({ ok:true, skipped:"local_done" }); } } catch(e){}
      if(!(S.notify && S.notify.enabled && S.notify.pushNow && ("Notification" in window) && Notification.permission === "granted")){
        return done({ ok:false, reason:"notify_not_enabled" });
      }
      if(typeof TomorrowAPI === "undefined" || TomorrowAPI.base() === null){ return done({ ok:false, reason:"local" }); }
      var payload = { action:"first", name: opts.name || S.name || "", focus: opts.focus || S.focus || "", identity: opts.identity || S.identity || "" };
      return TomorrowAPI.post(TomorrowAPI.endpoints.pushSubscribe, payload).then(function(r){
        if(r && r.ok === true){
          try { localStorage.setItem(localKey, "1"); } catch(e){}
          return r;
        }
        return r || { ok:false, reason:"failed" };
      }).catch(function(){ return { ok:false, reason:"failed" }; });
    } catch(e){ return done({ ok:false, reason:"failed" }); }
  };

  window.__tmEnablePush = function(){
    function done(o){ return Promise.resolve(o); }
    if(typeof TomorrowAPI === "undefined" || TomorrowAPI.base() === null){
      return done({ ok:false, reason:"local", message:"未连上服务，通知先没开成；稍后再试，不耽误用。" });
    }
    var iphoneTab = /iP(hone|od|ad)/.test(navigator.userAgent || "") && !navigator.standalone;
    if(iphoneTab){
      return done({ ok:false, reason:"unsupported", message:"iPhone/iPad 的浏览器标签页收不到推送：先分享 →「添加到主屏幕」，再从主屏打开这里就能开。现在不耽误用。" });
    }
    if(!("Notification" in window) || typeof Notification.requestPermission !== "function" || !("PushManager" in window) || !("serviceWorker" in navigator)){
      return done({ ok:false, reason:"unsupported", message:"这个浏览器收不到推送通知；先在「我的 → 通知与提醒」里看说明，不耽误用。" });
    }
    /* 必须在点击手势的同步栈里发起 requestPermission；下面的异步只处理结果。 */
    var ask = Notification.permission === "granted" ? Promise.resolve("granted") : Notification.requestPermission();
    return ask.then(function(perm){
      if(perm !== "granted"){
        notifySub.status = perm === "denied" ? "denied" : "needperm";
        renderNotifySub();
        return { ok:false, reason:"denied", message:"没开通知也没关系，之后可在浏览器设置里允许；不耽误用。" };
      }
      notifySub.status = "subscribing"; renderNotifySub();
      return TomorrowAPI.get(TomorrowAPI.endpoints.pushVapid).then(function(res){
        if(!res || typeof res.publicKey !== "string" || !res.publicKey) return { fail:"推送通道还没配置好，暂时开不了。" };
        return navigator.serviceWorker.register("/sw.js").then(function(){
          return navigator.serviceWorker.ready;
        }).then(function(reg){
          return reg.pushManager.getSubscription().then(function(existing){
            return existing || reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey: urlBase64ToUint8Array(res.publicKey) });
          });
        }).then(function(sub){
          var json = sub && sub.toJSON ? sub.toJSON() : null;
          if(!json || !json.endpoint || !json.keys) return { fail:"订阅没建成，稍后再试。" };
          /* 只打开用户本次允许的「判断结果到了就推」(pushNow)；pushRemind 已按到点提醒分类生效，pushBrief 早报推送暂未接入；均不改写它们原有的开关。 */
          var next = Object.assign({ enabled:false, pushNow:false, pushBrief:false, pushRemind:false }, S.notify || {});
          next.enabled = true; next.pushNow = true;
          return TomorrowAPI.post(TomorrowAPI.endpoints.pushSubscribe, { endpoint:json.endpoint, keys:json.keys, consent:next }).then(function(ok){
            if(!ok) return { fail:"订阅没保存到后端，稍后再试。" };
            return TomorrowAPI.post(TomorrowAPI.endpoints.pushSubscribe, Object.assign({ action:"consent" }, next)).then(function(result){
              var confirmed = result === true || (result && result.object === "push-consent" && result.ok && result.enabled === true
                && result.pushNow === true);
              if(!confirmed) return { fail:"通知设置没确认，请到「我的 → 通知与提醒」再试一次。" };
              S.notify = next; save(); notifySub.status = "subscribed"; renderNotify();
              try { if(S.onboarded && typeof window.__tmFirstPushHook === "function"){ window.__tmFirstPushHook({}); } } catch(e){}
              return { ok:true, reason:"granted", message:"有新判断结果时会推到你手机。" };
            });
          });
        });
      }).catch(function(){
        return { fail:"通知没开成，稍后再试。" };
      }).then(function(r){
        if(r && r.fail){
          notifySub.status = "fail"; renderNotifySub();
          return { ok:false, reason:"failed", message:r.fail + " 也可以到「我的 → 通知与提醒」里再试。" };
        }
        return r || { ok:false, reason:"failed", message:"通知没开成，稍后再试。" };
      });
    }).catch(function(){
      notifySub.status = "fail"; renderNotifySub();
      return { ok:false, reason:"failed", message:"通知没开成，稍后再试；不耽误用。" };
    });
  };

/* One item at a time, only when requested. No background write or bulk approval. */
(function(){
  var el = function(id){ return document.getElementById(id); };
  var open = el("reviewMemory"), box = el("memoryReview");
  if(!open || !box) return;
  var copy = el("reviewText"), status = el("reviewStatus"), accept = el("reviewSave");
  var next = el("reviewNext"), close = el("reviewClose"), current, rows, index, busy = false;
  function lock(value){
    busy = value;
    close.disabled = accept.disabled = next.disabled = value;
    box.setAttribute("aria-busy", String(value));
  }
  function show(){
    current = rows[index];
    copy.textContent = current ? current.text : "";
    status.textContent = current ? (index+1)+" / "+rows.length : "没有待核对的记忆。";
    next.hidden = rows.length < 2;
    accept.hidden = !current;
  }
  open.onclick = async function(){
    if(busy) return;
    box.showModal();
    copy.textContent = "";
    status.textContent = "正在读取…";
    accept.hidden = next.hidden = true;
    lock(true);
    try {
      var result = await apiSend("GET","/api/tomorrow/extract?limit=100");
      if(!result.ok || !Array.isArray(result.data.items)) throw Error();
      rows = result.data.items.filter(function(row){ return row.requiresConfirmation && !row.nonStatement && row.type !== "taboo"; });
      index = 0;
      show();
    } catch(e){ status.textContent = "读取失败，请关闭后重试。"; }
    finally { lock(false); }
  };
  close.onclick = function(){ box.close(); };
  next.onclick = function(){ index = (index+1)%rows.length; show(); };
  accept.onclick = async function(){
    if(busy || !current) return;
    var item = current;
    lock(true);
    status.textContent = "正在确认…";
    try {
      var path = "/api/tomorrow/extract";
      var reply = await apiSend("PATCH",path,{batch:[{id:item.id,at:item.at,decision:"ack"}]});
      var saved = reply.data && reply.data.results && reply.data.results[0];
      if(!reply.ok || !saved || !saved.ok || saved.status !== "done") throw Error();
      document.dispatchEvent(new Event("tomorrow:data-changed"));
      var check = await apiSend("GET",path+"?limit=100");
      var facts = await apiSend("GET","/api/tomorrow/memory?scope=global");
      if(!check.ok || check.data.items.some(function(r){return r.id === item.id;}) ||
         !facts.ok || !facts.data.items.some(function(r){return r.text === item.text;})) throw Error();
      copy.textContent = "";
      status.textContent = "已保存到记忆。";
      accept.hidden = next.hidden = true;
      window.__tmRefreshMain && window.__tmRefreshMain(["page-memory"]);
    } catch(e){ status.textContent = "未能核实保存结果，请关闭后重新核对。"; }
    finally { lock(false); }
  };
})();
