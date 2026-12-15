/* ============================================================================
   Tomorrow H5 · tomorrow-tasks —— 任务页：任务列表/分组、任务卡、任务详情、卡片动作确认、改期编辑器
   由 public/tomorrow.html 的原内联主脚本按顶层语句边界切出（源行 2425-2947，行序与词法保持原样）。
   依赖 core（S/save/$/$$/showToast/TomorrowAPI）。
   ============================================================================ */
"use strict";
  /* 本文件为独立脚本：任务项目筛选等渲染需要本地 HTML 转义（原先依赖未定义的全局 esc，导致 /api/tomorrow/projects 返回后 renderTaskProjectFilter 抛 ReferenceError）。 */
  function esc(s){
    return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  /* ---------- 任务数据与列表 ---------- */
  var TASKS = S.tasks;
  var taskList = $("#taskList");
  /* P0 任务系统（2026-12-12）：列表/看板切换 + 项目筛选 + 优先级徽标。
     看板数据只读 /api/tomorrow/tasks/board（分列/排序在服务端），拖拽走 PATCH boardStatus；
     列表仍用 S.tasks（任务主链已拉取），项目筛选在前端按 projectId 过滤。 */
  var taskBoardView = $("#taskBoardView");
  var taskProjectFilterEl = $("#taskProjectFilter");
  var TASK_VIEW_KEY = "tm-task-view";
  var taskView = "list";
  var taskProjectFilter = "";
  var TASK_PROJECTS = [];
  var TASK_PRIORITY = {
    high: { key: "high", label: "高", cls: "prio-high" },
    med: { key: "med", label: "中", cls: "prio-med" },
    low: { key: "low", label: "低", cls: "prio-low" }
  };
  var BOARD_COLUMN_TITLE = { todo: "待办", in_progress: "进行中", done: "已完成" };
  function taskPriorityOf(task){
    var key = task && task.priority;
    return (key === "high" || key === "med" || key === "low") ? TASK_PRIORITY[key] : null;
  }
  function taskPriorityBadge(task){
    var p = taskPriorityOf(task);
    return p ? '<span class="tag prio ' + p.cls + '" title="优先级：' + p.label + '">' + p.label + '</span>' : "";
  }
  function copyText(text, done){
    if(navigator.clipboard && navigator.clipboard.writeText){ navigator.clipboard.writeText(text).then(done, done); }
    else { done(); }
  }
  /* 任务卡上的相对时间：有到期时间就说到期（还剩多久 / 已过多久），没有就只说建了多久——不拿创建时间冒充到期时间。 */
  function taskDueRel(task){
    if(!task){ return ""; }
    var due = Number(task.dueAt);
    if(!Number.isFinite(due) || due <= 0){ return task.time ? (task.remote ? "建了 " + task.time : task.time) : ""; }
    var diff = due - Date.now(), abs = Math.abs(diff), m = Math.round(abs / 60000), txt;
    if(m < 1){ txt = "不到 1 分钟"; } else if(m < 60){ txt = m + " 分钟"; }
    else if(m < 1440){ var h = Math.floor(m / 60), mm = m % 60; txt = h + " 小时" + (mm ? " " + mm + " 分" : ""); }
    else { var dd = Math.floor(m / 1440), hh = Math.round((m % 1440) / 60); txt = dd + " 天" + (hh ? " " + hh + " 小时" : ""); }
    return diff >= 0 ? ("还有 " + txt) : ("已过 " + txt);
  }
  /* ---------- R7.1/B2：任务 hygiene UI（重复/截止冲突/测试归档建议）+ 总待处置数 ----------
     数据来自 GET /api/tomorrow/tasks/quality（只报告、不自动合并）；列表/看板都露出提示。
     任务列表默认取 50 条（/tasks 默认 limit 改为 50），避免 33 条任务只画 20 张、待处置 28 说不清。 */
  var TASK_HYGIENE = null, taskHygieneLoading = false, taskHygieneSeq = 0;
  function taskHygieneOf(id){
    var marks = TASK_HYGIENE && TASK_HYGIENE.marks;
    return marks && id ? (marks[id] || null) : null;
  }
  function loadTaskHygiene(){
    if(typeof TomorrowAPI === "undefined" || !TomorrowAPI.get || taskHygieneLoading){ return; }
    taskHygieneLoading = true;
    var seq = ++taskHygieneSeq;
    TomorrowAPI.get("/api/tomorrow/tasks/quality").then(function(d){
      taskHygieneLoading = false;
      if(seq !== taskHygieneSeq || !d || d.object !== "task-quality" || !d.counts){ return; }
      var prev = TASK_HYGIENE ? JSON.stringify({ c: TASK_HYGIENE.counts, g: TASK_HYGIENE.groups, m: TASK_HYGIENE.marks }) : "";
      var next = JSON.stringify({ c: d.counts, g: d.groups, m: d.marks });
      TASK_HYGIENE = d;
      if(prev !== next){
        if(typeof taskView !== "undefined" && taskView === "board"){ if(typeof renderTaskBoard === "function"){ renderTaskBoard(); } }
        else { renderTasks(); }
      }
    }, function(){ taskHygieneLoading = false; });
  }
  function renderTaskHygieneNote(){
    if(typeof document === "undefined" || !document.createElement || !document.getElementById){ return; }
    var list = document.getElementById("taskList"); if(!list || !list.parentNode){ return; }
    var note = document.getElementById("taskHygieneNote");
    if(!note){
      note = document.createElement("div");
      note.id = "taskHygieneNote"; note.className = "task-hygiene-note";
      note.setAttribute("role", "status");
      note.style.cssText = "margin:8px 0;padding:10px 12px;border-radius:12px;background:rgba(255,138,61,.08);border:1px solid rgba(255,138,61,.25);font-size:13px;line-height:1.55";
      var anchor = document.getElementById("taskBoardView") || list;
      anchor.parentNode.insertBefore(note, anchor);
    }
    var h = TASK_HYGIENE;
    note.textContent = "";
    if(!h || !h.counts){ note.hidden = true; return; }
    note.hidden = false;
    var groups = Array.isArray(h.groups) ? h.groups : [];
    var c = h.counts;
    var pending = Number(c.pending || 0), open = Number(c.open || 0), total = Number(c.totalPlan || 0);
    var head = document.createElement("p");
    head.style.cssText = "margin:0 0 4px;font-weight:600";
    /* R10.5：把「待处置 24 / 未结 25」口径写清楚——差额是「延后」的待办，不是重复或漏算。 */
    var parts = ["待处置共 " + pending + " 件"];
    if(open > 0 && open !== pending){ parts.push("另有延后 " + (open - pending) + " 件（未结 " + open + " 件）"); }
    if(total > open){ parts.push("已办/已归档 " + (total - open) + " 件"); }
    var listed = (typeof S !== "undefined" && S && Array.isArray(S.tasks)) ? S.tasks.length : 0;
    if(listed && listed < total){ parts.push("当前列表显示 " + listed + " 条"); }
    head.textContent = parts.join(" · ");
    note.appendChild(head);
    if(groups.length){
      var conflictN = groups.filter(function(g){ return g && g.kind === "conflict"; }).length;
      var dupN = groups.length - conflictN;
      var tip = document.createElement("p");
      tip.style.cssText = "margin:0 0 4px";
      tip.textContent = "发现 " + groups.length + " 组同题任务" + (conflictN ? "（其中 " + conflictN + " 组截止时间不一致）" : "") + (dupN ? "（" + dupN + " 组重复）" : "") + "：建议核对后保留一条，其余取消/忽略；不会自动合并。";
      note.appendChild(tip);
      groups.slice(0, 4).forEach(function(g){
        if(!g){ return; }
        var row = document.createElement("p");
        row.style.cssText = "margin:0 0 2px;opacity:.9";
        row.textContent = "· " + (g.title || "同题任务") + " ×" + Number(g.count || 0) + "：" + (g.kind === "conflict" ? "截止时间不一致" : "同题重复") + (g.allTest ? "（测试任务，建议归档）" : "");
        note.appendChild(row);
      });
      if(groups.length > 4){
        var more = document.createElement("p"); more.style.cssText = "margin:0;opacity:.75";
        more.textContent = "…另有 " + (groups.length - 4) + " 组";
        note.appendChild(more);
      }
    }
  }
  /* 快捷操作按当前处置状态给合法动作（服务端只允许 pending → done/deferred/cancelled、done/deferred → restore）。
     ③ 任务页三操作：取消（pending/deferred）、删除（done/cancelled）、改时间（pending/deferred）。 */
  function taskQuickActions(task){
    if(!task){ return []; }
    if(!task.remote){ return [{ key:"view", label:"查看" }]; }
    var k = task.disp && task.disp.key;
    if(k === "done"){ return [{ key:"restore", label:"恢复" }, { key:"remove", label:"删除" }, { key:"view", label:"查看" }]; }
    if(k === "deferred"){ return [{ key:"restore", label:"恢复" }, { key:"reschedule", label:"改时间" }, { key:"cancel", label:"取消" }, { key:"view", label:"查看" }]; }
    if(k === "cancelled"){ return [{ key:"remove", label:"删除" }, { key:"view", label:"查看" }]; }
    return [{ key:"done", label:"完成" }, { key:"later", label:"延后" }, { key:"reschedule", label:"改时间" }, { key:"cancel", label:"取消" }, { key:"view", label:"查看" }];
  }
  function runTaskQuickAct(task, act, btn){
    if(!task){ return; }
    if(act === "view"){ openDetail(S.tasks.indexOf(task)); return; }
    if(!task.remote){
      if(act === "done"){ setDisp(task, "done"); save(); renderTasks(); showToast("已完成"); }
      else if(act === "later"){ setDisp(task, "deferred"); save(); renderTasks(); showToast("已延后，" + deferLabel() + "再给——存着，不丢"); }
      else if(act === "restore"){ setDisp(task, "pending"); save(); renderTasks(); showToast("已恢复到待处置"); }
      return;
    }
    if(act === "reschedule"){ openDetail(S.tasks.indexOf(task), function(){ showRescheduleEditor(); }); return; }
    if(act === "remove"){ remoteTaskDelete(task); return; }
    if(btn){ btn.disabled = true; }
    var back = function(){ if(btn && btn.isConnected){ btn.disabled = false; } };
    remoteTaskAct(task, act).then(back, back);
  }
  function taskCardEl(task, idx){
    var el = document.createElement("article");
    el.className = "task-card rise";
    el.style.setProperty("--i", idx);
    el.setAttribute("role","button"); el.setAttribute("tabindex","0");
    el.setAttribute("aria-label","查看任务：" + task.title);
    el.setAttribute("data-task-id", task.id);
    var dueView = dueDisplayOf(task);
    var dueAbs = (task.remote || dueView.hasTime) ? ("到期 " + dueView.text) : "";
    var EXEC_CARD_LABEL = { running:"执行中", succeeded:"整理完成", failed:"执行失败", queued:"排队中", needs_reconciliation:"结果待核对" };
    var execCard = EXEC_CARD_LABEL[task.exec && task.exec.key] || (task.exec && task.exec.label) || "";
    var hy = (typeof taskHygieneOf === "function") ? taskHygieneOf(task.id) : null;
    var hyCue = hy ? '<span class="tag tag-later hygiene-cue" title="同题重复或截止时间不一致：建议核对后保留一条（不会自动合并）">' + (hy.conflict ? "截止冲突" : "同题重复") + '</span>' : "";
    var subBits = [];
    if(dueAbs){ subBits.push('<b class="due-abs">' + esc(dueAbs) + '</b>'); }
    if(task.subtitle){ subBits.push(esc(task.subtitle)); }
    var html = '<span class="line1"><span class="title">' + esc(task.title) + '</span>' +
      '<span class="time">' + esc(dueView.hasTime ? dueView.rel : taskDueRel(task)) + '</span>' +
      (task.salience && task.salience.label ? '<span class="sal-label">' + esc(task.salience.label) + '</span>' : "") + '</span>' +
      (subBits.length ? '<span class="sub">' + subBits.join(' · ') + '</span>' : "") +
      '<span class="axes">' + (typeof taskPriorityBadge === "function" ? taskPriorityBadge(task) : "") + hyCue + '<span class="tag ' + task.exec.cls + '" title="执行状态：' + esc(execCard) + '">' + esc(execCard) + '</span>' +
      '<span class="tag ' + task.disp.cls + '" title="处置状态：' + esc(task.disp.label) + '">' + esc(task.disp.label) + '</span>' +
      (task.delivery ? '<span class="tag ' + task.delivery.cls + '">' + task.delivery.label + '</span>' : "") + '</span>';
    if(task.exec.key === "running"){ html += '<span class="run-line" aria-hidden="true"><i></i></span>'; }
    if(task.hint){ html += '<span class="hint">' + esc(task.hint) + '</span>'; }
    var quickActs = taskQuickActions(task);
    if(quickActs.length){
      html += '<span class="task-quick">' + quickActs.map(function(a){
        return '<button class="task-act" type="button" data-task-act="' + a.key + '">' + a.label + '</button>';
      }).join("") + '</span>';
    }
    el.innerHTML = html;
    var quick = el.querySelector(".task-quick");
    if(quick){
      quick.addEventListener("click", function(e){
        var b = e.target && e.target.closest ? e.target.closest("[data-task-act]") : null;
        if(!b){ return; }
        e.preventDefault(); e.stopPropagation();
        runTaskQuickAct(task, b.getAttribute("data-task-act"), b);
      });
    }
    el.addEventListener("click", function(e){
      if(e.target && e.target.closest && e.target.closest(".task-quick")){ return; }
      openDetail(S.tasks.indexOf(task));
    });
    el.addEventListener("keydown", function(e){
      if(e.key !== "Enter" && e.key !== " ") { return; }
      if(e.target !== el){ return; } /* 快捷按钮自己的按键不冒泡成「打开详情」 */
      e.preventDefault(); openDetail(S.tasks.indexOf(task));
    });
    return el;
  }
  /* ⑨ 任务页分组（R10.3 按 Today 梳理）：phase 仍只读接口给的 salience（前端不算显著度），但把原来混在一组的
     「今天 / 逾期还能补」拆开：due+overdue（已过点）→「已逾期 · 还能补」，today（今天尚未到点）→「今天」，
     upcoming/open/routine/snoozed→「接下来」，confirm→「问一句」，review/dormant→折叠组。
     组内统一按到期时间从早到晚（没 dueAt 的排最后，同时间保持原顺序）；不再按来源/插入顺序乱排。 */
  var TASK_GROUP_OF = { today:"today", due:"overdue", overdue:"overdue", upcoming:"next", open:"next", routine:"next", snoozed:"next", confirm:"confirm", review:"fold", dormant:"fold" };
  var TASK_GROUPS = [
    { key:"overdue", title:"已逾期 · 还能补", fold:false },
    { key:"today", title:"今天", fold:false },
    { key:"next", title:"接下来", fold:false },
    { key:"confirm", title:"问一句", fold:false },
    { key:"fold", title:"已过期 / 较早", fold:true }
  ];
  function taskSalienceGroup(task){
    var phase = task && task.salience && typeof task.salience.phase === "string" ? task.salience.phase : "";
    return TASK_GROUP_OF[phase] || "fold";
  }
  function renderTasks(){
    TASKS = S.tasks;
    if(typeof loadTaskHygiene === "function"){ loadTaskHygiene(); }
    /* P0 看板（2026-12-12）：看板模式走独立读口；列表模式保持原有四组 salience 渲染。
       下面两处 typeof 守卫是给既有 vm 测试（只抽取 renderTasks 单函数）留的，不改变浏览器行为。 */
    if(typeof taskView !== "undefined" && taskView === "board"){
      if(typeof renderTaskBoard === "function"){ renderTaskBoard(); return; }
    }
    if(typeof taskBoardView !== "undefined" && taskBoardView){ taskBoardView.hidden = true; }
    if(taskList){ taskList.hidden = false; }
    if(typeof renderTaskProjectFilter === "function"){ renderTaskProjectFilter(); }
    if(!taskList){ return; }
    var sourceTasks = (typeof taskProjectFilter !== "undefined" && taskProjectFilter)
      ? S.tasks.filter(function(task){ return task.projectId === taskProjectFilter; })
      : S.tasks;
    taskList.innerHTML = "";
    var visible = 0;
    TASK_GROUPS.forEach(function(g){
      var bucket = sourceTasks.filter(function(task){ return task.disp.key !== "muted" && taskSalienceGroup(task) === g.key; });
      if(!bucket.length){ return; }
      /* R10.3：组内按到期时间升序（无 dueAt 排最后；同时间/同缺失保持原顺序），别让 12-30 排在 12-16 前面。 */
      bucket = bucket.map(function(task, i){ return { task: task, i: i }; }).sort(function(a, b){
        var av = a.task && a.task.dueAt, bv = b.task && b.task.dueAt;
        var am = typeof av === "number" ? av : Date.parse(String(av == null ? "" : av));
        var bm = typeof bv === "number" ? bv : Date.parse(String(bv == null ? "" : bv));
        if(!isFinite(am)){ am = Infinity; } if(!isFinite(bm)){ bm = Infinity; }
        if(am !== bm){ return am - bm; }
        return a.i - b.i;
      }).map(function(x){ return x.task; });
      var sec = document.createElement("section");
      sec.className = "task-group" + (g.fold ? " task-fold" : "");
      var title = document.createElement(g.fold ? "button" : "h2");
      title.className = "task-group-title";
      if(g.fold){
        title.type = "button";
        title.setAttribute("data-fold", "");
        title.setAttribute("aria-expanded", "false");
        title.textContent = g.title + " · " + bucket.length + " 条";
      } else {
        title.textContent = g.title;
      }
      sec.appendChild(title);
      var body = document.createElement("div");
      body.className = "task-group-body";
      bucket.forEach(function(task){ body.appendChild(taskCardEl(task, visible)); visible++; });
      sec.appendChild(body);
      taskList.appendChild(sec);
    });
    if(!visible){
      taskList.innerHTML = '<p class="empty-note">现在没有待处理的任务。在对话里交代一件事，我会建成任务留在这里。</p>';
    }
    var mn = $("#taskMutedNote");
    if(mn){
      var muted = S.tasks.filter(function(t){ return t.disp.key === "muted"; }).length;
      mn.textContent = muted ? (muted + " 项已不再提，不出现在这里；在记忆页「不再提」里能恢复。") : "";
      if(mn.parentNode){ mn.parentNode.hidden = !muted; } /* 傻瓜版：没有就不说 */
    }
    renderWorkbar();
    if(typeof renderTaskHygieneNote === "function"){ renderTaskHygieneNote(); }
  }

  /* ---------- 任务详情（成果四层 + 证据时间线） ---------- */
  /* ---------- 看板 / 项目筛选（P0，2026-12-12） ---------- */
  function taskProjectById(id){
    if(!id){ return null; }
    for(var i=0;i<TASK_PROJECTS.length;i++){ if(TASK_PROJECTS[i].id === id){ return TASK_PROJECTS[i]; } }
    return null;
  }
  function renderTaskProjectFilter(){
    if(!taskProjectFilterEl){ return; }
    var chips = [{ id: "", name: "全部项目" }].concat(TASK_PROJECTS);
    taskProjectFilterEl.innerHTML = chips.map(function(p){
      var on = taskProjectFilter === p.id;
      return '<button type="button" class="project-chip' + (on ? " on" : "") + '" data-project-id="' + esc(p.id) + '" aria-pressed="' + (on ? "true" : "false") + '">' +
        (p.color ? '<i class="project-dot" style="background:' + esc(p.color) + '" aria-hidden="true"></i>' : "") + esc(p.name) + '</button>';
    }).join("");
    if(typeof renderProjectMaterialsEntry === "function"){ renderProjectMaterialsEntry(); }
  }
  function loadTaskProjects(){
    if(!taskProjectFilterEl){ return; }
    if(!window.TomorrowAPI || !TomorrowAPI.get){ return; }
    TomorrowAPI.get("/api/tomorrow/projects").then(function(d){
      if(!d || !Array.isArray(d.items)){ return; }
      TASK_PROJECTS = d.items.filter(function(p){ return p && p.status !== "archived"; });
      if(taskProjectFilter && !taskProjectById(taskProjectFilter)){ taskProjectFilter = ""; }
      renderTaskProjectFilter();
      if(taskView === "board"){ renderTaskBoard(); }
    }, function(){ /* 项目筛选读不到就保留「全部项目」，不影响任务列表 */ });
  }
  function openBoardTask(task){
    if(!task){ return; }
    for(var i=0;i<S.tasks.length;i++){
      if(S.tasks[i].id === task.id){ openDetail(i); return; }
    }
    if(!window.TomorrowAPI || !TomorrowAPI.get){ return; }
    TomorrowAPI.get("/api/tomorrow/tasks/" + encodeURIComponent(task.id)).then(function(d){
      if(d && d.task){ showTaskDetail(mapTaskItem(d.task)); }
      else { showToast("任务详情暂时读不到"); }
    }, function(){ showToast("任务详情暂时读不到"); });
  }
  function moveBoardTask(taskId, status){
    if(!window.TomorrowAPI || !TomorrowAPI.patch){ showToast("看板还没接上，先在列表里操作"); return; }
    TomorrowAPI.patch("/api/tomorrow/tasks/" + encodeURIComponent(taskId), { boardStatus: status }).then(function(r){
      if(!r || r.object !== "task"){
        showToast("移动失败，请重试");
        renderTaskBoard();
        return;
      }
      showToast("已移到「" + (BOARD_COLUMN_TITLE[status] || status) + "」");
      invalidateWorkCaches(taskId, (S.tasks.filter(function(x){ return x.id === taskId; })[0] || {}).projectId);
      for(var i=0;i<S.tasks.length;i++){
        if(S.tasks[i].id === taskId){
          S.tasks[i].boardStatus = status;
          if(status === "done"){ S.tasks[i].disp = { cls:"tag-ok", label:"已完成", key:"done" }; }
          else if(S.tasks[i].disp && S.tasks[i].disp.key === "done"){ S.tasks[i].disp = { cls:"tag-now", label:"待处置", key:"pending" }; }
        }
      }
      renderTaskBoard();
    }, function(){ showToast("移动失败，请重试"); renderTaskBoard(); });
  }
  function boardCardEl(task, idx, columnKey){
    var el = document.createElement("article");
    el.className = "board-card rise";
    el.style.setProperty("--i", idx);
    el.setAttribute("data-task-id", task.id);
    el.setAttribute("data-board-status", columnKey);
    el.setAttribute("draggable", "true");
    el.setAttribute("role", "listitem");
    el.setAttribute("tabindex", "0");
    el.setAttribute("aria-label", "任务：" + (task.title || task.name || task.id) + "，可拖到其它列，Alt+左右方向键也可移动");
    var project = taskProjectById(task.projectId);
    var tags = Array.isArray(task.tags) ? task.tags.slice(0, 3).map(function(tag){
      return '<span class="tag board-tag">' + esc(tag) + '</span>';
    }).join("") : "";
    var meta = [];
    if(project){
      meta.push('<span class="board-project"><i class="project-dot" style="background:' + esc(project.color) + '" aria-hidden="true"></i>' + esc(project.name) + '</span>');
    }
    if(Number.isFinite(task.dueAt)){ meta.push('<span class="board-due">' + esc(taskDueRel(task)) + '</span>'); }
    el.innerHTML = '<span class="board-card-top"><span class="board-card-title">' + esc(task.title || task.name || task.id) + '</span>' + taskPriorityBadge(task) + '</span>' +
      (tags ? '<span class="board-tags">' + tags + '</span>' : "") +
      (meta.length ? '<span class="board-card-meta">' + meta.join("") + '</span>' : "") +
      (Array.isArray(task.dependsOn) && task.dependsOn.length ? '<span class="board-dep">依赖 ' + task.dependsOn.length + ' 项</span>' : "");
    el.addEventListener("dragstart", function(e){
      if(e.dataTransfer){
        e.dataTransfer.effectAllowed = "move";
        try { e.dataTransfer.setData("text/plain", task.id); } catch(_) { /* 老浏览器忽略 */ }
      }
      el.classList.add("dragging");
    });
    el.addEventListener("dragend", function(){ el.classList.remove("dragging"); });
    el.addEventListener("click", function(){ openBoardTask(task); });
    el.addEventListener("keydown", function(e){
      if(e.key === "Enter" || e.key === " "){
        if(e.target !== el){ return; }
        e.preventDefault();
        openBoardTask(task);
        return;
      }
      if(!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")){ return; }
      e.preventDefault();
      var order = ["todo", "in_progress", "done"];
      var at = order.indexOf(columnKey);
      var next = order[Math.max(0, Math.min(order.length - 1, at + (e.key === "ArrowRight" ? 1 : -1)))];
      if(next !== columnKey){ moveBoardTask(task.id, next); }
    });
    return el;
  }
  function paintTaskBoard(board){
    if(!taskBoardView){ return; }
    taskBoardView.innerHTML = "";
    var wrap = document.createElement("div");
    wrap.className = "task-board";
    (board.columns || []).forEach(function(column){
      var section = document.createElement("section");
      section.className = "board-col";
      section.setAttribute("data-board-status", column.key);
      var head = document.createElement("h2");
      head.className = "board-col-title";
      head.textContent = column.title + " · " + column.items.length;
      var body = document.createElement("div");
      body.className = "board-col-body";
      body.setAttribute("data-drop-status", column.key);
      column.items.forEach(function(task, idx){ body.appendChild(boardCardEl(task, idx, column.key)); });
      if(!column.items.length){
        body.innerHTML = '<p class="board-empty">这一列还没有任务</p>';
      }
      body.addEventListener("dragover", function(e){
        e.preventDefault();
        if(e.dataTransfer){ e.dataTransfer.dropEffect = "move"; }
        body.classList.add("drop-target");
      });
      body.addEventListener("dragleave", function(){ body.classList.remove("drop-target"); });
      body.addEventListener("drop", function(e){
        e.preventDefault();
        body.classList.remove("drop-target");
        var id = "";
        try { id = e.dataTransfer ? e.dataTransfer.getData("text/plain") : ""; } catch(_) { id = ""; }
        if(!id){ return; }
        var from = null;
        (board.columns || []).forEach(function(c){
          if(c.items.some(function(item){ return item.id === id; })){ from = c.key; }
        });
        if(from === column.key){ return; }
        moveBoardTask(id, column.key);
      });
      section.appendChild(head);
      section.appendChild(body);
      wrap.appendChild(section);
    });
    if(!(board.columns || []).length){
      taskBoardView.innerHTML = '<p class="empty-note">看板还没有列数据。</p>';
      return;
    }
    taskBoardView.appendChild(wrap);
  }
  var TASK_BOARD_SEQ = 0;
  function renderTaskBoard(){
    if(!taskBoardView){ return; }
    taskBoardView.hidden = false;
    if(typeof loadTaskHygiene === "function"){ loadTaskHygiene(); }
    if(typeof renderTaskHygieneNote === "function"){ renderTaskHygieneNote(); }
    if(taskList){ taskList.hidden = true; }
    var mutedNote = $("#taskMutedNote");
    if(mutedNote && mutedNote.parentNode){ mutedNote.parentNode.hidden = true; }
    renderTaskProjectFilter();
    if(!window.TomorrowAPI || !TomorrowAPI.get){
      taskBoardView.innerHTML = '<p class="empty-note">看板还没接上，你的任务在列表里都能看。</p>';
      return;
    }
    var seq = ++TASK_BOARD_SEQ;
    taskBoardView.innerHTML = '<p class="empty-note">正在读看板…</p>';
    var query = taskProjectFilter ? ("?projectId=" + encodeURIComponent(taskProjectFilter)) : "";
    TomorrowAPI.get("/api/tomorrow/tasks/board" + query).then(function(board){
      if(seq !== TASK_BOARD_SEQ){ return; }
      if(!board || board.object !== "board"){
        taskBoardView.innerHTML = '<p class="empty-note">看板暂时读不到，你的任务在列表里都能看，稍后再试。</p>';
        return;
      }
      paintTaskBoard(board);
    }, function(){
      if(seq !== TASK_BOARD_SEQ){ return; }
      taskBoardView.innerHTML = '<p class="empty-note">看板读取失败，请稍后重试。</p>';
    });
  }
  function setTaskView(next){
    taskView = next === "board" ? "board" : "list";
    try { localStorage.setItem(TASK_VIEW_KEY, taskView); } catch(e) { /* 隐私模式忽略 */ }
    $$(".task-view-toggle [data-task-view]").forEach(function(btn){
      var on = btn.getAttribute("data-task-view") === taskView;
      btn.setAttribute("aria-selected", on ? "true" : "false");
      if(on){ btn.classList.add("on"); } else { btn.classList.remove("on"); }
    });
    if(taskView === "board"){ renderTaskBoard(); }
    else {
      if(taskBoardView){ taskBoardView.hidden = true; }
      renderTasks();
    }
  }
  (function initTaskBoardUi(){
    try { if(localStorage.getItem(TASK_VIEW_KEY) === "board"){ taskView = "board"; } } catch(e) { /* 隐私模式忽略 */ }
    var toggle = $(".task-view-toggle");
    if(toggle){
      toggle.addEventListener("click", function(e){
        var btn = e.target && e.target.closest ? e.target.closest("[data-task-view]") : null;
        if(!btn){ return; }
        setTaskView(btn.getAttribute("data-task-view"));
      });
    }
    $$(".task-view-toggle [data-task-view]").forEach(function(btn){
      var on = btn.getAttribute("data-task-view") === taskView;
      btn.setAttribute("aria-selected", on ? "true" : "false");
      if(on){ btn.classList.add("on"); }
    });
    if(taskProjectFilterEl){
      taskProjectFilterEl.addEventListener("click", function(e){
        var btn = e.target && e.target.closest ? e.target.closest("[data-project-id]") : null;
        if(!btn){ return; }
        var next = btn.getAttribute("data-project-id") || "";
        if(next === taskProjectFilter){ return; }
        taskProjectFilter = next;
        renderTaskProjectFilter();
        if(taskView === "board"){ renderTaskBoard(); } else { renderTasks(); }
      });
    }
    loadTaskProjects();
  })();

  var listView = $("#taskListView"), detailView = $("#taskDetailView"), detailBody = $("#detailBody");
  var currentDetail = null;
  var BACKEND9 = ["推送","不投递","延后至免打扰结束","抑制合并","待定","隔离复核","取消","未运行","未知"];
  var taskDetailReadRevision=0;
  function openDetail(idx, after){
    var task=S.tasks[idx], revision=++taskDetailReadRevision;
    if(!task){ return; }
    if(!task.remote){ showTaskDetail(task); if(after){ after(task); } return; }
    return apiSend("GET","/api/tomorrow/tasks/"+encodeURIComponent(task.id)).then(function(r){
      if(revision !== taskDetailReadRevision || document.documentElement.getAttribute("data-tab") !== "tasks"){ return; }
      if(!r.ok || !r.data || !r.data.task){ showToast("任务详情读取失败："+apiErr(r)); return; }
      showTaskDetail(mapTaskItem(r.data.task));
      if(after){ after(currentDetail); }
    });
  }
  /* 任务详情补充块：来源 / 创建时间 / 相关记忆 / 处置记录。
     只用服务端真实存在的字段：创建时间、到期、完成处置时间、执行状态、推送状态、result.memoryRefs；
     服务端还没开放逐条处置历史的读取，就如实写「只列此刻能核对到的」，不补写假记录。 */
  function fmtFullTime(ms){ if(!Number.isFinite(ms)){ return ""; } var d = new Date(ms); return (d.getMonth() + 1) + "月" + d.getDate() + "日 " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); }
  function taskDispositionLog(task){
    var rows = [];
    var cms = task.remote && task.createdAt ? Date.parse(task.createdAt) : NaN;
    if(Number.isFinite(cms)){ rows.push({ t: "创建任务", d: fmtFullTime(cms) + "（" + relTime(cms) + "）" }); }
    var execText = (task.exec && task.exec.label) || "执行状态未知";
    rows.push({ t: "整理执行", d: execText + (Number.isFinite(task.progress) ? " · 进度 " + task.progress + "%" : "") });
    if(task.hint){ rows.push({ t: "失败原因", d: task.hint }); }
    if(Number.isFinite(Number(task.completedAt)) && task.completedAt){
      rows.push({ t: "处置：已完成", d: fmtFullTime(Number(task.completedAt)) + "（" + relTime(Number(task.completedAt)) + "）" });
    } else {
      rows.push({ t: "当前处置", d: (task.disp && task.disp.label) || "待处置" });
    }
    if(task.delivery){ rows.push({ t: "推送状态", d: task.delivery.label }); }
    return rows;
  }
  function fillTaskRelatedMemory(task){
    var box = document.getElementById("taskRelatedMem");
    if(!box){ return; }
    var refs = Array.isArray(task.memoryRefs) ? task.memoryRefs : [];
    /* lead 真机修复（工作记忆一致性，2026-12-15）：P1-D 写入的是 task.result.memoryRefs，旧「相关记忆」卡只读 task.memoryRefs，
       于是真机出现「这次任务没有引用记忆」与下面 W6 工作记忆/接口 taskWork.memoryRefs=4 打架。旧字段空时读一次
       /tasks/:id/work 的 memoryRefs（canonical、与 W6 同源）渲染，保持上方旧卡与下方工作记忆一致。 */
    if(!refs.length && task && task.remote && task.id && apiOn()){
      TomorrowAPI.get("/api/tomorrow/tasks/" + encodeURIComponent(task.id) + "/work").then(function(w){
        var alive = document.getElementById("taskRelatedMem");
        if(!alive){ return; }
        var wrefs = w && Array.isArray(w.memoryRefs) ? w.memoryRefs : [];
        if(!wrefs.length){
          alive.innerHTML = '<p class="small" style="margin:0">这次任务没有引用记忆：判断只用到了你这次说的话。</p>';
          return;
        }
        alive.innerHTML = wrefs.map(function(r){
          var ok = r && r.available !== false && r.text;
          var text = ok ? String(r.text) : "这条记忆现在读不到（可能已更正或移进禁忌）";
          var meta = "工作记忆 · 关联记忆" + (r && r.topic ? (" · 主题：" + String(r.topic)) : "");
          return '<div class="mem-item"><p class="txt">' + esc(text) + '</p><p class="src">' + esc(meta) + '</p></div>';
        }).join("");
      }, function(){
        var alive = document.getElementById("taskRelatedMem");
        if(alive){ alive.innerHTML = '<p class="small" style="margin:0">引用的记忆暂时读不到，稍后重试。</p>'; }
      });
      return;
    }
    if(!refs.length){
      box.innerHTML = '<p class="small" style="margin:0">这次任务没有引用记忆：判断只用到了你这次说的话。</p>';
      return;
    }
    if(!apiOn()){
      box.innerHTML = '<p class="small" style="margin:0">引用了 ' + refs.length + ' 条记忆；本机模式读不到内容。</p>';
      return;
    }
    TomorrowAPI.get("/api/tomorrow/memory?scope=global").then(function(d){
      var alive = document.getElementById("taskRelatedMem");
      if(!alive){ return; }
      var items = d && Array.isArray(d.items) ? d.items : null;
      if(!items){
        alive.innerHTML = '<p class="small" style="margin:0">引用的记忆暂时读不到，稍后重试。</p>';
        return;
      }
      var byId = {};
      items.forEach(function(it){ if(it && it.factId){ byId[it.factId] = it; } });
      alive.innerHTML = refs.map(function(r){
        var it = byId[r.factId];
        var text = it ? it.text : "这条记忆现在读不到（可能已更正或移进禁忌）";
        var meta = "引用版本 v" + (Number(r.version) || 1) + (it ? (" · 来源：" + String(it.source || "未记录")) : "");
        return '<div class="mem-item"><p class="txt">' + esc(text) + '</p><p class="src">' + esc(meta) + '</p></div>';
      }).join("");
    }, function(){
      var alive = document.getElementById("taskRelatedMem");
      if(alive){ alive.innerHTML = '<p class="small" style="margin:0">引用的记忆暂时读不到，稍后重试。</p>'; }
    });
  }
  function cardActionButtons(c, attribute){
    var contract = c && c.cardContract, elements = contract && contract.elements;
    if(!elements || !Array.isArray(elements.actions)){ return ""; }
    return elements.actions.filter(function(a){ return a.enabled && (a.id === "reply" || a.id === "open"); }).map(function(a){
      return '<button class="btn btn-ghost" type="button" '+attribute+'="'+a.id+'">'+esc(a.label)+'</button>';
    }).join("");
  }
  function cardDetailElements(task){
    var e=task.cardContract && task.cardContract.elements;
    if(!e){ return ""; }
    var src=e.sources || {}, uncertainty=e.uncertainty || {};
    var times=e.timing || {};
    /* 任务核对的「时间」同样按 dueTime 精度显示（day=全天/slot=时段/…），不把内部默认到点当承诺时间；卡片自带 label 优先。 */
    var dv = typeof dueDisplayOf === "function" ? dueDisplayOf(task) : null;
    var timing=times.label || (dv && dv.hasTime ? dv.text : (times.dueAt ? fmtWhen(new Date(times.dueAt).toISOString()) : (dv ? dv.text : "未指定到期时间")));
    return '<div class="card" data-card-contract="1"><h3>任务核对</h3>'+
      '<p><b>结论：</b>'+esc(e.conclusion || "未记录")+'</p>'+
      '<p><b>依据：</b>'+esc((e.basis || []).join("；") || "未记录")+'</p>'+
      '<p><b>还没把握的：</b>'+esc(uncertainty.recorded ? ((uncertainty.items || []).join("；") || "当前未记录不确定项") : "尚未记录，不能据此认为没有不确定性")+'</p>'+
      '<p><b>出处：</b>'+esc(src.text || "未记录原文")+'</p>'+
      '<p class="small">任务 '+esc(src.taskId || task.id)+' · '+esc(src.runId ? ("整理批次 "+src.runId) : "未记录整理批次")+'</p>'+
      '<p><b>时间：</b>'+esc(timing)+'</p>'+
      '<div class="card-actions">'+cardActionButtons(task,'data-task-card-action')+'</div></div>';
  }
  // Prepared is not executed. Acknowledgement records a browser report, never page-load success.
  // A3（6ccce36）消费面：L3（web.open 等）服务端先只登记待确认意图（confirmationRequired，无回执）。
  // 旧前端 fail-closed 报「动作未准备完成」；现在把待确认状态交给调用方渲染「确认打开链接」，
  // 确认（confirmCardAction → stage:'confirm' consent:true）拿到 prepared 回执后才执行。
  async function executeCardReceipt(c, receipt, popup){
    var taskId=c.taskId || c.id;
    var outcome=null;
    if(receipt.type === "web.open"){
      if(!popup){ popup=window.open("about:blank","_blank"); if(popup){ popup.opener=null; } }
      if(popup && !popup.closed){
        var address=new URL(receipt.url,window.location.href);
        if(address.protocol !== "http:" && address.protocol !== "https:"){ throw Error("链接不可打开"); }
        popup.location.href=address.href; outcome="opened";
      } else { outcome="blocked"; }
    } else if(receipt.type === "chat.composer.fill"){
      var context=receipt.replyContext || {};
      if(context.conversationId && convById(context.conversationId)){ switchConv(context.conversationId,false); }
      else { closeSubs(); goTab("chat"); closeDrawer(); }
      if(!composerInput){ throw Error("输入框尚未就绪"); }
      if(composerInput.value.trim()){ throw Error("输入框已有草稿，请先发送或保存，再回应任务"); }
      composerInput.value="关于「"+(context.title || c.title || "这件事")+"」（任务 "+taskId+"）：";
      autoGrow(); composerInput.focus(); outcome="filled";
    } else { throw Error("未知卡片动作"); }
    var ack=await apiSend("POST","/api/tomorrow/tasks/"+encodeURIComponent(taskId)+"/actions",{stage:"ack",receiptId:receipt.id,outcome:outcome});
    if(!ack.ok){ showToast("操作已尝试，但回执未保存，请刷新核对"); return { ok:false, acked:false }; }
    showToast(outcome === "blocked" ? "浏览器拦截了新窗口，请允许弹窗后重试" : (outcome === "filled" ? "已放入输入框，补充后再发送" : "已请求打开来源；页面是否加载成功请在新窗口核对"));
    return { ok:outcome !== "blocked", acked:true };
  }
  async function performCardAction(c,action,onPending,opts){
    if(c.cardActionBusy){ return false; }
    if(action === "reply" && composerInput && composerInput.value.trim()){ showToast("输入框已有草稿，请先发送或保存，再回应任务"); return false; }
    c.cardActionBusy=true;
    var popup=null, receipt=null;
    try {
      /* deferPopup：确认流（五层卡 web.open 必经 L3 confirm）不先开空窗口——确认点击时才开，
         避免每次点「打开来源」都闪一下 about:blank。旧直接路径保持先开窗（冻结测试契约）。 */
      if(action === "open" && !(opts && opts.deferPopup === true)){ popup=window.open("about:blank","_blank"); if(popup){ popup.opener=null; } }
      var taskId=c.taskId || c.id;
      var requestId="card-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2);
      var result=await apiSend("POST","/api/tomorrow/tasks/"+encodeURIComponent(taskId)+"/actions",{action:action,requestId:requestId});
      if(!result.ok || !result.data){
        /* A3：403（tier_denied）等会带服务端文案——如实透出；其余保持冻结的失败文案 */
        var deniedMsg = result && result.data && result.data.message ? result.data.message : "";
        throw Error(deniedMsg ? ("动作未准备完成：" + deniedMsg) : "动作未准备完成，请刷新后重试");
      }
      if(result.data.confirmationRequired === true){
        /* A3：服务端只登记了待确认意图（pending_confirmation，没有可执行回执）。
           绝不未确认执行：关掉预开的空窗口，把确认状态交给调用方渲染。 */
        if(popup && !popup.closed){ try { popup.close(); } catch(ignore){} }
        var pending={ pendingConfirmation:true, taskId:taskId, action:action, requestId:requestId,
          tier:result.data.tier || null, policy:result.data.policy || null, taskVersion:result.data.taskVersion };
        if(typeof onPending === "function"){ try { onPending(pending); } catch(ignore){} }
        return pending;
      }
      if(!result.data.receipt){ throw Error("动作未准备完成，请刷新后重试"); }
      receipt=result.data.receipt;
      var executed=await executeCardReceipt(c, receipt, popup);
      return executed.ok;
    } catch(error){
      if(popup){ try { popup.close(); } catch(ignore){} }
      showToast(error && error.message || "操作未完成，请重试"); return false;
    } finally { c.cardActionBusy=false; }
  }
  /* A3 确认回执命令：pending（prepare 拿到的待确认意图）→ POST {action,requestId,stage:'confirm',consent:true}
     → 服务端复验 owner/revision/有效期后把意图翻转为 prepared 回执 → 执行 + ack 回执。
     返回 acked（浏览器报告回执已记录）供调用方决定是否移除确认集群。 */
  async function confirmCardAction(pending){
    var popup=null;
    try {
      if(!pending || pending.pendingConfirmation !== true || typeof pending.requestId !== "string"){ throw Error("确认状态无效，请重新发起动作"); }
      var taskId=pending.taskId;
      if(pending.action === "open"){ popup=window.open("about:blank","_blank"); if(popup){ popup.opener=null; } }
      var result=await apiSend("POST","/api/tomorrow/tasks/"+encodeURIComponent(taskId)+"/actions",{action:pending.action,requestId:pending.requestId,stage:"confirm",consent:true});
      if(!result.ok || !result.data || !result.data.receipt){ throw Error("确认未生效：" + apiErr(result)); }
      var executed=await executeCardReceipt({taskId:taskId,id:taskId}, result.data.receipt, popup);
      return executed.acked;
    } catch(error){
      if(popup){ try { popup.close(); } catch(ignore){} }
      showToast(error && error.message || "操作未完成，请重试"); return false;
    }
  }
  /* A3：把待确认状态渲染进卡片动作区——调渲染器 renderActionConfirmation 把被点按钮原位换成
     「确认打开链接」+ 链接预览；渲染器缺位时退化为轻提示（fail-closed，绝不直接执行）。 */
  function mountCardConfirm(pending, button, url, label){
    if(window.CardV2Renderer && typeof window.CardV2Renderer.renderActionConfirmation === "function"){
      return window.CardV2Renderer.renderActionConfirmation(button, {
        actionId: (pending && pending.action ? pending.action : "action") + ":" + (pending && pending.taskId),
        action: pending && pending.action === "open" ? "web.open" : "chat.composer.fill",
        label: label || "确认打开链接",
        url: url || "",
        note: url ? "" : "确认后执行这条任务动作",
        onConfirm: function(cluster){
          return confirmCardAction(pending).then(function(acked){
            if(acked && cluster && cluster.parentNode){ cluster.parentNode.removeChild(cluster); }
            return acked;
          });
        }
      });
    }
    showToast("这条动作需要你确认；卡片渲染器未就绪，请刷新后重试");
    return null;
  }
  /* ---------- ③ 任务页「改时间」编辑器（仅远程 + 未办完任务） ---------- */
  function toLocalInputValue(ms){
    if(!Number.isFinite(ms) || !ms){ return ""; }
    var d = new Date(ms), p = function(n){ return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function rescheduleEditorHtml(task){
    return '<div class="card" id="reschedBox" hidden>' +
      '<h3 style="font-size:var(--text-base);margin-bottom:6px">改时间</h3>' +
      '<p class="small" style="margin:0 0 8px">选新的到期时间，保存会按任务当前版本核对（任务在别处变过会提示刷新重试）。</p>' +
      '<input type="datetime-local" id="reschedInput" class="mini-input" style="width:100%" value="' + esc(toLocalInputValue(task.dueAt)) + '">' +
      '<div style="display:flex;gap:8px;margin-top:8px">' +
        '<button class="btn btn-primary" type="button" id="reschedSave" style="flex:1">保存</button>' +
        '<button class="btn btn-ghost" type="button" id="reschedCancel" style="flex:1">取消</button>' +
      '</div></div>';
  }
  function showRescheduleEditor(){
    var box = document.getElementById("reschedBox");
    if(!box){ return; }
    box.hidden = false;
    var inp = document.getElementById("reschedInput");
    if(inp){ inp.focus(); }
  }
  function hideRescheduleEditor(){
    var box = document.getElementById("reschedBox");
    if(box){ box.hidden = true; }
  }
  function bindRescheduleEditor(){
    var save = document.getElementById("reschedSave"), cancel = document.getElementById("reschedCancel"), inp = document.getElementById("reschedInput");
    if(!save || !cancel || !inp){ return; }
    save.addEventListener("click", function(){
      var task = currentDetail;
      if(!task){ return; }
      var v = inp.value, dueMs = v ? new Date(v).getTime() : null;
      if(v && !Number.isFinite(dueMs)){ showToast("时间格式不对，请重新选"); return; }
      save.disabled = true;
      remoteTaskReschedule(task, dueMs).then(function(ok){
        if(save.isConnected){ save.disabled = false; }
        if(ok){ hideRescheduleEditor(); }
      });
    });
    cancel.addEventListener("click", hideRescheduleEditor);
  }
  /* ⑪ 兄弟任务一句话标注（cc ⑪ 拆出来的）：labels 含 'plan-item'、主任务 id 在 labels[1] 的任务，
     详情里加一行「和「<主任务名>」是同一句话里说的」；不做合并显示，各自完成/延后。 */
  function taskPlanItemNote(task){
    var labels = Array.isArray(task.labels) ? task.labels : [];
    if(labels.indexOf("plan-item") === -1 || !labels[1]){ return ""; }
    var main = TASKS.find(function(x){ return x.id === labels[1]; });
    var name = main ? (main.title || main.id) : labels[1];
    return '<p class="ax-note" style="margin-top:6px">和「' + esc(name) + '」是同一句话里说的</p>';
  }
  /* ---------- 任务材料（工作闭环 1.3：GET/POST /api/tomorrow/artifacts） ---------- */
  /* R7 P1-A（A3 活材料）：模板降级为显式可选脚手架——
     · 主入口「生成合适材料」→ 走对话默认模型路径（AI 按任务内容选形态 + 真实任务/记忆/日程/已有材料现写，不再被固定模板抢走）；
     · 推荐形态随任务内容走（照护清单/行程时间线/进展汇报/提案/复盘…）；
     · 固定模板收进「更多形态（可选模板脚手架）」，显式选才走模板管线（保留 9 个模板，不再默认摆 5 个按钮抢主位）；
     · 版本更新：不再按天写死 requestKey——来源没变 → duplicate 同一份；任务/记忆/日程变了 → 新 requestKey → 新版本。 */
  var MAT_TEMPLATES = [
    { kind: "document", template: "proposal", label: "提案" },
    { kind: "document", template: "weekly", label: "周报" },
    { kind: "document", template: "review", label: "评审" },
    { kind: "document", template: "plan", label: "方案" },
    { kind: "visual", template: "timeline", label: "时间线" },
    { kind: "visual", template: "project-status", label: "进展看板" },
    { kind: "visual", template: "data-report", label: "数据报告" },
    { kind: "visual", template: "retro", label: "复盘" },
    { kind: "visual", template: "compare", label: "对比" }
  ];
  var MAT_TEMPLATE_LABEL = { proposal: "提案", weekly: "周报", review: "评审", plan: "方案", "project-status": "进展看板", timeline: "时间线", compare: "对比", "data-report": "数据报告", retro: "复盘" };
  var MAT_DOC_TEMPLATES = { proposal: 1, weekly: 1, review: 1, plan: 1 };
  /* 推荐（只给建议文案/推荐模板，不替用户截胡）：跟任务标题/提示词走，返回 {form, reason, template?, templateLabel?} */
  function matRecommend(task){
    var text = String((task && (task.title || task.name)) || "") + " " + String((task && task.hint) || "");
    if(/照护|照顾|看护|宠物|狗|猫|豆包|洗澡|疫苗|复诊|体检|带娃|宝宝|孩子|家人|出行|旅行|搬家|装修|入住|看病|住院|打针/.test(text)){
      return { form: "照护清单 / 行程时间线", reason: "偏生活安排：按时间顺序列清要带什么、什么时候做，给家人看也方便" };
    }
    if(/客户|提案|报价|合同|签约|投标|商务|甲方/.test(text)){
      return { form: "客户提案 / 会前清单", reason: "对外沟通：先讲方案思路，再列需要确认的报价/案例/交付", template: "proposal", templateLabel: "提案" };
    }
    if(/周报|月报|周总结|汇报|进展|总结|复盘|项目/.test(text)){
      return { form: "进展汇报 / 周报 / 复盘", reason: "周期性汇报：先给结果和数字，再列卡点与下一步（没有卡点就不硬写）", template: "weekly", templateLabel: "周报" };
    }
    if(/评审|方案|计划|规划|设计|调研|研究|策划|安排/.test(text)){
      return { form: "方案 / 评审", reason: "需要对齐方案：背景、要点、待确认项；数据少先写短材料", template: "plan", templateLabel: "方案" };
    }
    return { form: "进展汇报 / 清单 / 时间线", reason: "按任务内容与已有记录选形态；数据少先写短材料", template: "plan", templateLabel: "方案" };
  }
  var matCache = {}; /* key: task:<id> / project:<id> → items 数组；生成成功后失效重拉 */
  var matInflight = {};
  var matGenerating = false;
  function matKey(scope, id){ return scope + ":" + id; }
  function matTimeText(v){
    var ms = typeof v === "number" ? v : Date.parse(v || "");
    return Number.isFinite(ms) ? fmtFullTime(ms) : "";
  }
  function matItemHtml(it){
    var gaps = Array.isArray(it.gaps) ? it.gaps.length : 0;
    /* R7 P1-A：模板为 null 的是默认模型「AI 现写」材料（不再冒充模板）；版本号/来源数照样显示。 */
    var formLabel = it.template ? (MAT_TEMPLATE_LABEL[it.template] || it.template) : "AI 现写";
    var meta = [formLabel, matTimeText(it.createdAt),
      "依据 " + (Number(it.sourcesCount) || 0) + " 条来源",
      gaps ? ("需确认 " + gaps + " 处") : "无待补",
      it.docVersion ? ("第 " + it.docVersion + " 版") : ""].filter(Boolean).join(" · ");
    var isVisual = it.kind === "visual";
    var url = isVisual ? (it.previewUrl || it.downloadUrl) : (it.downloadUrl || it.previewUrl);
    var name = it.filename || it.title || "材料";
    var act = url
      ? '<a class="btn btn-ghost mat-act" href="' + esc(url) + '"' + (isVisual ? ' target="_blank" rel="noopener noreferrer"' : ' download="' + esc(name) + '"') + '>' + (isVisual ? "打开" : "下载") + '</a>'
      : "";
    return '<div class="mat-item"><div class="mat-main"><p class="mat-name">' + esc(name) + '</p>' +
      '<p class="small" style="margin:2px 0 0">' + esc(meta) + '</p></div>' + act + '</div>';
  }
  function matListHtml(items){
    if(!items.length){ return '<p class="small" style="margin:0">还没有材料，点下面的「生成合适材料」让 AI 按这件事现写第一份；也可以展开「更多形态」显式选模板。</p>'; }
    return items.map(matItemHtml).join("");
  }
  /* 只在内容变化时写 DOM，避免观察容器自激（纪律：写前比对） */
  function matSetHtml(el, html){ if(el && el.__matHtml !== html){ el.__matHtml = html; el.innerHTML = html; } }
  function matFetch(scope, id, force){
    var key = matKey(scope, id);
    if(!force && matCache[key]){ return Promise.resolve({ ok: true, items: matCache[key] }); }
    if(matInflight[key]){ return matInflight[key]; }
    var q = scope === "task" ? ("taskId=" + encodeURIComponent(id)) : ("projectId=" + encodeURIComponent(id));
    var p;
    if(typeof apiSend === "function"){
      p = apiSend("GET", "/api/tomorrow/artifacts?" + q).then(function(r){
        if(r.ok && r.data && Array.isArray(r.data.items)){ matCache[key] = r.data.items; return { ok: true, items: r.data.items }; }
        return { ok: false, status: r.status, data: r.data };
      });
    } else if(window.TomorrowAPI && TomorrowAPI.get){
      p = TomorrowAPI.get("/api/tomorrow/artifacts?" + q).then(function(d){
        if(d && Array.isArray(d.items)){ matCache[key] = d.items; return { ok: true, items: d.items }; }
        return { ok: false, status: 0, data: {} };
      });
    } else {
      return Promise.resolve({ ok: false, status: 0, data: { message: "还没有连接服务" } });
    }
    matInflight[key] = p.then(function(res){ delete matInflight[key]; return res; }, function(){ delete matInflight[key]; return { ok: false, status: 0, data: {} }; });
    return matInflight[key];
  }
  function matErrorText(r){
    var d = (r && r.data) || {};
    if(r && r.status === 422 || d.code === "artifact.no_source"){ return "没有可用来源，先补任务/日程/记忆，再生成。"; }
    if(r && (r.status === 404 || r.status === 403)){ return "这个任务/项目不存在，或你没有权限。"; }
    if(r && r.status === 400){ return "生成不了：" + (d.message || "参数不对"); }
    return "没生成成功：" + (d.message || ("请求失败（" + ((r && r.status) || "网络") + "）")) + "，可以再试一次。";
  }
  function taskMaterialsHtml(task){
    if(!task.remote){
      return '<div class="card"><h3 style="font-size:var(--text-base);margin-bottom:6px">材料</h3>' +
        '<p class="small" style="margin:0">这是本机任务，还没有材料；同步到服务后就能在这里生成。</p></div>';
    }
    var rec = matRecommend(task);
    var tplBtns = MAT_TEMPLATES.map(function(t){
      return '<button class="btn btn-ghost mat-tpl" type="button" data-mat-template="' + t.template + '" data-mat-kind="' + t.kind + '" data-mat-label="' + t.label + '">' + t.label + '</button>';
    }).join("");
    var recBtn = rec.template
      ? '<button class="btn btn-ghost mat-tpl" type="button" data-mat-template="' + rec.template + '" data-mat-kind="' + (MAT_DOC_TEMPLATES[rec.template] ? "document" : "visual") + '" data-mat-label="' + esc(rec.templateLabel || "推荐") + '">按推荐模板：' + esc(rec.templateLabel || "推荐") + '</button>'
      : "";
    return '<div class="card" id="taskMaterials"><h3 style="font-size:var(--text-base);margin-bottom:6px">材料</h3>' +
      '<div id="taskMatList"><p class="small" style="margin:0">正在读这个任务的材料…</p></div>' +
      '<p class="small" style="margin:10px 0 6px">推荐形态：<b>' + esc(rec.form) + '</b> —— ' + esc(rec.reason) + '</p>' +
      '<div class="mat-tpls">' +
        '<button class="btn btn-primary mat-auto" type="button" id="taskMatAuto" data-mat-auto="1">生成合适材料</button>' + recBtn +
      '</div>' +
      '<p class="small" style="margin:8px 0 0">「生成合适材料」让 AI 按这件事的内容和真实记录现写（任务/相关记忆/日程/已有材料，缺的集中在最后列出），不套固定模板。</p>' +
      '<details style="margin-top:8px"><summary class="small" style="cursor:pointer">更多形态（可选模板脚手架）</summary>' +
        '<p class="small" style="margin:6px 0">显式选一个模板生成——同任务同日也能更新出新版本：任务/记忆/日程/相关材料变了再点就是新版本；没变会复用下面同一份。</p>' +
        '<div class="mat-tpls">' + tplBtns + '</div></details>' +
      '<p class="small" id="taskMatMsg" style="margin:8px 0 0" role="status"></p></div>';
  }
  function fillTaskMaterials(task){
    var box = document.getElementById("taskMatList");
    if(!box || !task.remote){ return; }
    matFetch("task", task.id).then(function(res){
      var alive = document.getElementById("taskMatList");
      if(!alive || !currentDetail || currentDetail.id !== task.id){ return; }
      if(res.ok){ matSetHtml(alive, matListHtml(res.items)); }
      else {
        matSetHtml(alive, '<p class="small" style="margin:0">材料暂时读不到。</p>' +
          '<button class="btn btn-ghost mat-act" type="button" id="taskMatRetry" style="margin-top:8px">重试</button>');
        var retry = document.getElementById("taskMatRetry");
        if(retry){ retry.addEventListener("click", function(){ delete matCache[matKey("task", task.id)]; fillTaskMaterials(task); }); }
      }
    });
  }
  function generateTaskMaterial(task, tpl){
    if(matGenerating){ return; }
    var msg = document.getElementById("taskMatMsg");
    var btns = $$("[data-mat-template], [data-mat-auto]", detailBody);
    if(typeof apiSend !== "function"){
      if(msg){ msg.textContent = "还没有连接服务，生成不了材料。"; }
      return;
    }
    matGenerating = true;
    btns.forEach(function(b){ b.disabled = true; });
    if(msg){ msg.textContent = "正在按模板生成「" + tpl.label + "」，依据这个任务的真实记录，稍等一下…"; }
    /* R7 P1-A：不再按天写死 requestKey（同任务同日不再只能一份）。
       默认 auto requestKey = 来源指纹 + 模板 + 标题：来源没变 → duplicate 同一份；任务/记忆/日程/相关材料变了 → 新版本。 */
    var body = {
      kind: tpl.kind, template: tpl.template,
      title: (task.title || "任务") + " · " + tpl.label,
      taskId: task.id
    };
    if(task.projectId){ body.projectId = task.projectId; }
    apiSend("POST", "/api/tomorrow/artifacts", body).then(function(r){
      matGenerating = false;
      btns.forEach(function(b){ if(b.isConnected){ b.disabled = false; } });
      var aliveMsg = document.getElementById("taskMatMsg");
      if(!currentDetail || currentDetail.id !== task.id){ return; }
      if(r.ok && r.data && r.data.hash){
        invalidateWorkCaches(task.id, task.projectId); /* R2/R3:材料+项目工作记忆+任务工作记忆一起失效 */
        var verText = r.data.docVersion ? ("（第 " + r.data.docVersion + " 版）") : "";
        if(aliveMsg){
          aliveMsg.textContent = r.data.duplicate
            ? "来源没变，还是下面同一份；任务或相关记忆/日程有更新后再点，会生成新版本。"
            : ("生成好了" + verText + "，在下面，点开就能看。");
        }
        showToast(r.data.duplicate ? "来源没变，还是这一份" : "材料生成好了");
        /* 成功条目先插顶部，再失效重拉对齐登记表 */
        var box = document.getElementById("taskMatList");
        if(box && !r.data.duplicate){ matSetHtml(box, matItemHtml(r.data) + (box.__matHtml && box.__matHtml.indexOf("还没有材料") === -1 ? box.__matHtml : "")); }
        fillTaskMaterials(task);
      } else if(aliveMsg){
        aliveMsg.textContent = matErrorText(r);
      }
    });
  }
  /* 主按钮「生成合适材料」：走对话默认模型路径（AI 按任务内容/受众/数据选形态 + 真实来源现写）——
     把请求放进输入框并发送；产出的文档/页面会经 R3 登记回到下面的材料列表（任务上下文按标题自动关联）。 */
  function askChatForMaterial(task){
    var msg = document.getElementById("taskMatMsg");
    var rec = matRecommend(task);
    var input = document.getElementById("composerInput");
    var form = document.getElementById("composer");
    var title = String((task && (task.title || task.name)) || "这件事");
    if(!input || typeof goTab !== "function"){
      var fallback = "去对话里说：给任务「" + title + "」生成一份合适的材料（按这件事选形态，只用真实记录和相关记忆）。";
      if(msg){ msg.textContent = "聊天输入框还没准备好。" + fallback; }
      showToast("去对话里说一句就能生成");
      return;
    }
    if(input.value.trim()){
      if(msg){ msg.textContent = "输入框里已有草稿，先发送或清空，再点「生成合适材料」。"; }
      showToast("输入框已有草稿，先发送或清空");
      return;
    }
    input.value = "给任务「" + title + "」生成一份合适的材料：按这件事的目的和数据选合适的形态（比如" + rec.form + "），只用这个任务的真实记录和相关记忆/日程/材料，缺的集中在最后列出来。";
    try { input.dispatchEvent(new Event("input", { bubbles: true })); } catch(_){}
    if(typeof closeSubs === "function"){ closeSubs(); }
    goTab("chat");
    if(typeof closeDrawer === "function"){ closeDrawer(); }
    if(msg){ msg.textContent = "已把材料请求发到对话：AI 会按这件事现写，生成的文件/页面会回到下面的材料列表里。"; }
    showToast("正在让 AI 按这件事生成合适材料…");
    var submit = function(){
      try {
        if(form && typeof form.requestSubmit === "function"){ form.requestSubmit(); }
        else { var b = document.getElementById("sendBtn"); if(b){ b.click(); } }
      } catch(_){}
    };
    setTimeout(submit, 60);
  }
  function bindTaskMaterials(task){
    if(!task.remote){ return; }
    $$("[data-mat-template]", detailBody).forEach(function(b){
      b.addEventListener("click", function(){
        generateTaskMaterial(task, { kind: b.getAttribute("data-mat-kind"), template: b.getAttribute("data-mat-template"), label: b.getAttribute("data-mat-label") });
      });
    });
    var autoBtn = document.getElementById("taskMatAuto");
    if(autoBtn){ autoBtn.addEventListener("click", function(){ askChatForMaterial(task); }); }
    fillTaskMaterials(task);
  }
  /* ---------- 任务工作记忆（W6 P0-1：GET /api/tomorrow/tasks/:id/work，只读） ---------- */
  var TW_AGENT_STATUS = { queued: "排队中", planning: "在想怎么做", running: "进行中", pending_user_answer: "等你回答", succeeded: "已完成", failed: "失败", cancelled: "已停止", canceled: "已停止" };
  var TW_VERDICT = { pass: "检查通过", ok: "检查通过", fail: "检查未通过", warn: "检查有提醒", unknown: "已做质量检查" };
  var twCache = {}; /* taskId → {at, data}，60 秒内复用，详情反复打开不重复请求 */
  var twInflight = {};
  /* 摘要里可能混内部 id 长串（计划运行 <runId> 等）：展示前抹掉，不暴露内部标识 */
  function twScrub(s){
    return String(s == null ? "" : s)
      .replace(/（模板：([a-z-]+)）/g, function(m, t){ return "（" + (MAT_TEMPLATE_LABEL[t] || t) + "）"; })
      .replace(/\b(?:fact|run|task|agent|conv|turn|attempt|event|op|hash)[-_][A-Za-z0-9_-]{4,}\b/g, "")
      .replace(/\b[A-Za-z0-9_-]{20,}\b/g, "")
      .replace(/\s{2,}/g, " ").replace(/\s+：/g, "：").replace(/：\s*：/g, "：").trim();
  }
  function twTimeText(v){
    var ms = typeof v === "number" ? v : Date.parse(v || "");
    return Number.isFinite(ms) ? (fmtFullTime(ms) + "（" + relTime(ms) + "）") : "";
  }
  function taskWorkHtml(task){
    if(!task.remote){
      return '<div class="card"><h3 style="font-size:var(--text-base);margin-bottom:6px">工作记忆</h3>' +
        '<p class="small" style="margin:0">这是本机任务，过程和相关记忆存在本机；同步到服务后，这里会显示它的来龙去脉。</p></div>';
    }
    return '<div class="card" id="taskWork"><h3 style="font-size:var(--text-base);margin-bottom:6px">工作记忆</h3>' +
      '<div id="taskWorkBody"><p class="small" style="margin:0">正在读这个任务的过程和相关记忆…</p></div></div>';
  }
  function twProcessHtml(process, expanded){
    if(!process.length){ return '<p class="small" style="margin:0">还没有过程记录。</p>'; }
    var shown = expanded ? process : process.slice(0, 8);
    var html = '<ol class="tw-timeline">' + shown.map(function(e){
      var when = twTimeText(e && e.at);
      return '<li><span class="tw-dot" aria-hidden="true"></span><span class="tw-main">' +
        '<span class="tw-sum">' + esc(twScrub(e && e.summary) || "有一次更新") + '</span>' +
        (when ? '<span class="tw-when">' + esc(when) + '</span>' : "") + '</span></li>';
    }).join("") + '</ol>';
    if(process.length > 8){
      html += '<button class="btn btn-ghost tw-more" type="button" id="twProcessMore">' +
        (expanded ? "收起" : ("展开全部（共 " + process.length + " 条）")) + '</button>';
    }
    return html;
  }
  function twMemoryHtml(refs){
    if(!refs.length){ return '<p class="small" style="margin:0">还没有和这个任务关联上的记忆。</p>'; }
    return refs.map(function(r){
      if(!r || r.available === false || !r.text){
        return '<div class="tw-mem"><span class="tw-main"><span class="tw-sum">有一条关联记忆已经不在了</span></span></div>';
      }
      var meta = [r.goal ? "目标" : "", r.topic || ""].filter(Boolean).join(" · ");
      return '<div class="tw-mem"><span class="tw-main"><span class="tw-sum">' + esc(r.text) + '</span>' +
        (meta ? '<span class="tw-when">' + esc(meta) + '</span>' : "") + '</span>' +
        (r.factId ? '<button class="btn btn-ghost mat-act" type="button" data-tw-fact="' + esc(r.factId) + '">依据</button>' : "") + '</div>';
    }).join("");
  }
  function twAgentHtml(list){
    return list.map(function(a){
      var meta = [TW_AGENT_STATUS[a && a.status] || (a && a.statusLabel) || "", twTimeText(a && a.updatedAt)].filter(Boolean).join(" · ");
      return '<div class="tw-mem"><span class="tw-main"><span class="tw-sum">' + esc(twScrub(a && a.name) || "后台任务") + '</span>' +
        (meta ? '<span class="tw-when">' + esc(meta) + '</span>' : "") +
        (a && a.resultPreview ? '<span class="tw-when">' + esc(twScrub(a.resultPreview)) + '</span>' : "") + '</span></div>';
    }).join("");
  }
  function twAuditHtml(audit, limitations){
    var rows = audit.map(function(a){
      var title, detail = "";
      if(a && a.kind === "verifier"){
        title = "后台结果抽查" + (a.supported === true ? "：有依据" : (a.supported === false ? "：有说法没找到依据" : ""));
        var parts = [];
        if(Number.isFinite(a.sources)){ parts.push("核对了 " + a.sources + " 条来源"); }
        if(a.note){ parts.push(twScrub(a.note)); }
        if(Array.isArray(a.unsupported) && a.unsupported.length){ parts.push("没找到依据：" + a.unsupported.map(twScrub).filter(Boolean).join("；")); }
        if(a.error){ parts.push("抽查没跑完"); }
        detail = parts.join(" · ");
      } else {
        title = TW_VERDICT[a && a.verdict] || "已做质量检查";
        if(a && Array.isArray(a.fired) && a.fired.length){ detail = "触发了 " + a.fired.length + " 项检查"; }
      }
      var when = twTimeText(a && a.at);
      return '<div class="tw-mem"><span class="tw-main"><span class="tw-sum">' + esc(title) + '</span>' +
        (detail ? '<span class="tw-when">' + esc(detail) + '</span>' : "") +
        (when ? '<span class="tw-when">' + esc(when) + '</span>' : "") + '</span></div>';
    }).join("");
    if(!audit.length){ rows = '<p class="small" style="margin:0">还没有取到审核记录。</p>'; }
    if(limitations && limitations.length){
      rows += '<p class="small tw-limit">部分记录未持久化，上面只显示能确认的部分。</p>';
    }
    return rows;
  }
  function twBodyHtml(data, state){
    var process = Array.isArray(data.process) ? data.process : [];
    var refs = Array.isArray(data.memoryRefs) ? data.memoryRefs : [];
    var agents = Array.isArray(data.agentTasks) ? data.agentTasks : [];
    var audit = Array.isArray(data.audit) ? data.audit : [];
    var limitations = Array.isArray(data.limitations) ? data.limitations : [];
    var html = '<p class="tw-lab">过程</p>' + twProcessHtml(process, state.expanded) +
      '<p class="tw-lab">相关记忆</p>' + twMemoryHtml(refs);
    if(agents.length){ html += '<p class="tw-lab">后台任务</p>' + twAgentHtml(agents); }
    html += '<button class="btn btn-ghost tw-more" type="button" id="twAuditToggle" aria-expanded="' + (state.auditOpen ? "true" : "false") + '">' +
      (state.auditOpen ? "收起审核/追溯" : ("审核/追溯" + (audit.length ? ("（" + audit.length + " 条）") : ""))) + '</button>';
    if(state.auditOpen){
      html += '<div id="twAuditBody">' + twAuditHtml(audit, limitations) +
        '<p class="tw-lab">追溯</p><div id="twTraceBody"><p class="small" style="margin:0">正在读这件事的追溯记录…</p></div></div>';
    }
    else if(limitations.length){ html += '<p class="small tw-limit">部分记录未持久化，展开审核/追溯能看到说明。</p>'; }
    return html;
  }
  function twRender(task, data){
    var box = document.getElementById("taskWorkBody");
    if(!box || !currentDetail || currentDetail.id !== task.id){ return; }
    if(!box.__twState){ box.__twState = { expanded: false, auditOpen: false }; }
    box.__twData = data;
    matSetHtml(box, twBodyHtml(data, box.__twState));
    var more = document.getElementById("twProcessMore");
    if(more){ more.addEventListener("click", function(){ box.__twState.expanded = !box.__twState.expanded; twRender(task, data); }); }
    var toggle = document.getElementById("twAuditToggle");
    if(toggle){ toggle.addEventListener("click", function(){ box.__twState.auditOpen = !box.__twState.auditOpen; twRender(task, data); }); }
    if(box.__twState.auditOpen){ fillTaskTrace(task); }
    $$("[data-tw-fact]", box).forEach(function(b){
      b.addEventListener("click", function(){
        var factId = b.getAttribute("data-tw-fact");
        if(window.__tmOpenAnchors){ window.__tmOpenAnchors(factId); }
        else { showToast("依据面板还没准备好，稍后再试"); }
      });
    });
  }
  function twFetch(task, force){
    var hit = twCache[task.id];
    if(!force && hit && Date.now() - hit.at < 60000){ return Promise.resolve({ ok: true, data: hit.data }); }
    if(twInflight[task.id]){ return twInflight[task.id]; }
    var p;
    if(typeof apiSend === "function"){
      p = apiSend("GET", "/api/tomorrow/tasks/" + encodeURIComponent(task.id) + "/work").then(function(r){
        if(r.ok && r.data && r.data.object === "taskWork"){ twCache[task.id] = { at: Date.now(), data: r.data }; return { ok: true, data: r.data }; }
        return { ok: false, status: r.status };
      });
    } else if(window.TomorrowAPI && TomorrowAPI.get){
      p = TomorrowAPI.get("/api/tomorrow/tasks/" + encodeURIComponent(task.id) + "/work").then(function(d){
        if(d && d.object === "taskWork"){ twCache[task.id] = { at: Date.now(), data: d }; return { ok: true, data: d }; }
        return { ok: false, status: 0 };
      });
    } else {
      return Promise.resolve({ ok: false, status: 0 });
    }
    twInflight[task.id] = p.then(function(res){ delete twInflight[task.id]; return res; },
      function(){ delete twInflight[task.id]; return { ok: false, status: 0 }; });
    return twInflight[task.id];
  }
  function fillTaskWork(task, force){
    var box = document.getElementById("taskWorkBody");
    if(!box || !task.remote){ return; }
    twFetch(task, force).then(function(res){
      var alive = document.getElementById("taskWorkBody");
      if(!alive || !currentDetail || currentDetail.id !== task.id){ return; }
      if(res.ok){ twRender(task, res.data); return; }
      matSetHtml(alive, '<p class="small" style="margin:0">' +
        (res.status === 404 ? "这个任务的工作记忆读不到，可能已经不在了。" : "工作记忆暂时读不到，不影响你操作这个任务。") + '</p>' +
        '<button class="btn btn-ghost mat-act" type="button" id="taskWorkRetry" style="margin-top:8px">重试</button>');
      var retry = document.getElementById("taskWorkRetry");
      if(retry){ retry.addEventListener("click", function(){ fillTaskWork(task, true); }); }
    });
  }
  /* ---------- 审核追溯(P1-B:GET /api/tomorrow/work/trace,只读,展开时懒加载) ---------- */
  var TW_SOURCE_LABEL = { memory: "记忆", task: "任务", project: "项目", event: "日程", metric: "数据", artifact: "材料" };
  function twTraceRow(title, detail){
    return '<div class="tw-mem"><span class="tw-main"><span class="tw-sum">' + esc(title) + '</span>' +
      (detail ? '<span class="tw-when">' + esc(detail) + '</span>' : "") + '</span></div>';
  }
  function twTraceHtml(d){
    var html = "";
    var actions = Array.isArray(d.taskActions) ? d.taskActions : [];
    actions.forEach(function(a){
      var parts = [];
      var att = Array.isArray(a.attempts) ? a.attempts.length : 0;
      var evs = Array.isArray(a.events) ? a.events : [];
      var rec = Array.isArray(a.receipts) ? a.receipts.length : 0;
      var rns = Array.isArray(a.runs) ? a.runs.length : 0;
      if(att){ parts.push("执行 " + att + " 次"); }
      if(evs.length){ parts.push("事件 " + evs.length); }
      if(rec){ parts.push("回执 " + rec); }
      if(rns){ parts.push("运行 " + rns); }
      html += twTraceRow("任务动作" + (parts.length ? "：" + parts.join(" · ") : "：还没有执行记录"),
        evs.slice(0, 5).map(function(e){ return twScrub(e && (e.title || e.detail)); }).filter(Boolean).join("；"));
    });
    var runs = Array.isArray(d.runs) ? d.runs : [];
    if(runs.length){
      html += '<p class="tw-lab">运行</p>' + runs.slice(0, 8).map(function(r){
        var bits = [];
        if(Number.isFinite(r.ok) || Number.isFinite(r.fail)){ bits.push("成 " + (r.ok || 0) + " · 败 " + (r.fail || 0)); }
        if(Number.isFinite(r.ms) && r.ms > 0){ bits.push("用了约 " + Math.max(1, Math.round(r.ms / 1000)) + " 秒"); }
        if(Number.isFinite(r.costYuan) && r.costYuan > 0){ bits.push("用量约 ¥" + r.costYuan.toFixed(2)); }
        var when = twTimeText(r.startedAt || r.updatedAt);
        if(when){ bits.push(when); }
        return twTraceRow("一次运行", bits.join(" · "));
      }).join("");
    }
    var agents = Array.isArray(d.agentTasks) ? d.agentTasks : [];
    if(agents.length){ html += '<p class="tw-lab">后台任务</p>' + twAgentHtml(agents); }
    var arts = Array.isArray(d.artifacts) ? d.artifacts : [];
    if(arts.length){
      html += '<p class="tw-lab">产物</p>' + arts.slice(0, 8).map(function(a){
        var bits = [MAT_TEMPLATE_LABEL[a.template] || a.template || ""];
        var doc = a.document;
        if(doc && doc.available){
          bits.push("文档第 " + (doc.currentVersion || a.docVersion || 1) + " 版" +
            (Array.isArray(doc.versions) && doc.versions.length > 1 ? "（共 " + doc.versions.length + " 版）" : ""));
        } else if(doc && doc.available === false){ bits.push("文档实体已不可用"); }
        else if(a.docVersion){ bits.push("第 " + a.docVersion + " 版"); }
        var srcItems = a.sources && Array.isArray(a.sources.items) ? a.sources.items : [];
        if(srcItems.length){
          var avail = srcItems.filter(function(x){ return x && x.available !== false; }).length;
          bits.push("来源 " + avail + "/" + srcItems.length + " 还在");
        } else if(Number(a.sourcesCount) > 0){ bits.push("依据 " + a.sourcesCount + " 条来源"); }
        var when = twTimeText(a.createdAt);
        if(when){ bits.push(when); }
        return twTraceRow(twScrub(a.filename || a.title) || "一份材料", bits.filter(Boolean).join(" · "));
      }).join("");
    }
    var sources = Array.isArray(d.sources) ? d.sources : [];
    if(sources.length){
      html += '<p class="tw-lab">来源</p>' + sources.slice(0, 10).map(function(x){
        var label = (TW_SOURCE_LABEL[x.type] || "来源") + "：" + (twScrub(x.label) || "（未命名）");
        var detail = x.available === false ? "来源已不可用" : twScrub(x.excerpt);
        return twTraceRow(label, detail);
      }).join("");
    }
    var audit = Array.isArray(d.audit) ? d.audit : [];
    if(audit.length){ html += '<p class="tw-lab">审核记录</p>' + twAuditHtml(audit, []); }
    if(!html){ html = '<p class="small" style="margin:0">这件事还没有可追溯的记录。</p>'; }
    var limits = Array.isArray(d.limitations) ? d.limitations : [];
    if(limits.length){
      html += '<details class="tw-trace-limits"><summary>数据说明</summary>' +
        '<p class="small tw-limit">有些记录没有持久化，上面只列能核对到的，不补写。</p></details>';
    }
    return html;
  }
  function twTraceFetch(task, force){
    var hit = traceCache[task.id];
    if(!force && hit && Date.now() - hit.at < 60000){ return Promise.resolve({ ok: true, data: hit.data }); }
    if(traceInflight[task.id]){ return traceInflight[task.id]; }
    var path = "/api/tomorrow/work/trace?taskId=" + encodeURIComponent(task.id) + "&limit=50";
    var p;
    if(typeof apiSend === "function"){
      p = apiSend("GET", path).then(function(r){
        if(r.ok && r.data && r.data.object === "workTrace"){ traceCache[task.id] = { at: Date.now(), data: r.data }; return { ok: true, data: r.data }; }
        return { ok: false, status: r.status };
      });
    } else if(window.TomorrowAPI && TomorrowAPI.get){
      p = TomorrowAPI.get(path).then(function(d){
        if(d && d.object === "workTrace"){ traceCache[task.id] = { at: Date.now(), data: d }; return { ok: true, data: d }; }
        return { ok: false, status: 0 };
      });
    } else {
      return Promise.resolve({ ok: false, status: 0 });
    }
    traceInflight[task.id] = p.then(function(res){ delete traceInflight[task.id]; return res; },
      function(){ delete traceInflight[task.id]; return { ok: false, status: 0 }; });
    return traceInflight[task.id];
  }
  function fillTaskTrace(task, force){
    var box = document.getElementById("twTraceBody");
    if(!box || !task.remote){ return; }
    twTraceFetch(task, force).then(function(res){
      var alive = document.getElementById("twTraceBody");
      if(!alive || !currentDetail || currentDetail.id !== task.id){ return; }
      if(res.ok){ matSetHtml(alive, twTraceHtml(res.data)); return; }
      matSetHtml(alive, '<p class="small" style="margin:0">' +
        (res.status === 404 ? "这件事的追溯记录读不到，可能已经不在了。" : "追溯记录暂时读不到，不影响你操作这个任务。") + '</p>' +
        '<button class="btn btn-ghost mat-act" type="button" id="twTraceRetry" style="margin-top:8px">重试</button>');
      var retry = document.getElementById("twTraceRetry");
      if(retry){ retry.addEventListener("click", function(){ fillTaskTrace(task, true); }); }
    });
  }
  /* 项目材料入口：选中项目时在筛选条下给入口，点开列该项目材料（不改造看板结构） */
  /* 项目工作记忆（W6 P0-2）：选中项目时在筛选条下展示面板，点开拉
     GET /api/tomorrow/projects/:id/work（只读）。在 W5「查看材料」入口上升级：
     材料区沿用 matItemHtml/下载拦截；work 读不到时回落旧材料列表，不丢能力。 */
  var matProjectPanel = null, matProjectOpenFor = "";
  var pwCache = {}; /* projectId → {at, data}；30 秒 TTL + 动作成功失效（R3） */
  var pwInflight = {};
  /* ---------- 缓存失效(R2/R3):聊天生成产物/任务操作/生成材料后,材料与工作记忆不能停在旧快照 ---------- */
  var traceCache = {}; /* taskId → {at, data} 审核追溯(P1-B) */
  var traceInflight = {};
  function invalidateWorkCaches(taskId, projectId){
    if(!taskId && !projectId){ matCache = {}; pwCache = {}; twCache = {}; traceCache = {}; return; }
    if(taskId){ delete matCache[matKey("task", taskId)]; delete twCache[taskId]; delete traceCache[taskId]; }
    if(projectId){ delete matCache[matKey("project", projectId)]; delete pwCache[projectId]; }
  }
  /* 聊天 artifact.created 侧调用:清对应缓存;正在看的详情/项目面板顺手重拉 */
  window.__tmInvalidateMaterials = function(taskId, projectId){
    invalidateWorkCaches(taskId || null, projectId || null);
    if(currentDetail && (!taskId || currentDetail.id === taskId) && document.getElementById("taskMatList")){
      fillTaskMaterials(currentDetail); fillTaskWork(currentDetail);
    }
    var pwList = document.getElementById("projectWorkList");
    if(pwList && !pwList.hidden && taskProjectFilter && (!projectId || taskProjectFilter === projectId)){
      pwFill(taskProjectFilter);
    }
  };
  /* 任务完成/取消/延后/改期/删除等写操作成功后 afterWrite 会广播 data-changed:工作记忆缓存全清,下次打开重拉 */
  if(typeof document !== "undefined" && document.addEventListener){ document.addEventListener("tomorrow:data-changed", function(){ pwCache = {}; twCache = {}; traceCache = {}; }); }
  var PW_TASK_STATE = { done: "已完成", in_progress: "进行中", cancelled: "已取消", todo: "待办" };
  function pwFetch(pid, force){
    var pwHit = pwCache[pid];
    if(!force && pwHit && Date.now() - pwHit.at < 30000){ return Promise.resolve({ ok: true, data: pwHit.data }); }
    if(pwInflight[pid]){ return pwInflight[pid]; }
    var path = "/api/tomorrow/projects/" + encodeURIComponent(pid) + "/work";
    var p;
    if(typeof apiSend === "function"){
      p = apiSend("GET", path).then(function(r){
        if(r.ok && r.data && r.data.object === "projectWork"){ pwCache[pid] = { at: Date.now(), data: r.data }; return { ok: true, data: r.data }; }
        return { ok: false, status: r.status, data: r.data };
      });
    } else if(window.TomorrowAPI && TomorrowAPI.get){
      p = TomorrowAPI.get(path).then(function(d){
        if(d && d.object === "projectWork"){ pwCache[pid] = { at: Date.now(), data: d }; return { ok: true, data: d }; }
        return { ok: false, status: 0, data: {} };
      });
    } else {
      return Promise.resolve({ ok: false, status: 0, data: { message: "还没有连接服务" } });
    }
    pwInflight[pid] = p.then(function(res){ delete pwInflight[pid]; return res; },
      function(){ delete pwInflight[pid]; return { ok: false, status: 0, data: {} }; });
    return pwInflight[pid];
  }
  function pwNum(v){ var n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; }
  function pwStatsHtml(d){
    var s = (d && d.stats) || {};
    var total = pwNum(s.total != null ? s.total : s.tasks);
    var cells = [
      { n: pwNum(s.done) + "/" + total, t: "任务完成" },
      { n: String(pwNum(s.artifacts)), t: "材料" },
      { n: String(pwNum(s.memoryRefs)), t: "相关记忆" },
      { n: String(pwNum(s.agentTasks)), t: "后台任务" }
    ];
    return '<div class="pw-stats">' + cells.map(function(c){
      return '<div class="pw-stat"><b>' + esc(c.n) + '</b><span>' + esc(c.t) + '</span></div>';
    }).join("") + '</div>';
  }
  function pwTimelineHtml(items){
    if(!items.length){ return '<p class="small" style="margin:0">还没有过程记录，你在这个项目里做的事会记在这里。</p>'; }
    var sorted = items.slice().sort(function(a, b){ return (Date.parse(b.at || "") || 0) - (Date.parse(a.at || "") || 0); });
    var row = function(it){
      var ms = Date.parse(it.at || "");
      return '<li class="pw-tl-item"><span class="pw-tl-time">' + esc(Number.isFinite(ms) ? fmtFullTime(ms) : "") + '</span>' +
        '<span class="pw-tl-sum">' + esc(it.summary || "") + '</span></li>';
    };
    var head = sorted.slice(0, 8).map(row).join("");
    var rest = sorted.slice(8);
    return '<ol class="pw-timeline">' + head + '</ol>' +
      (rest.length
        ? '<div class="pw-tl-rest" hidden><ol class="pw-timeline">' + rest.map(row).join("") + '</ol></div>' +
          '<button class="btn btn-ghost mat-act" type="button" data-pw-expand>展开更早的 ' + rest.length + ' 条</button>'
        : "");
  }
  function pwTasksHtml(items){
    if(!items.length){ return '<p class="small" style="margin:0">这个项目下还没有任务。</p>'; }
    return items.map(function(t){
      var state = PW_TASK_STATE[t.category] || "待办";
      var due = Number(t.dueAt);
      var meta = [state, (Number.isFinite(due) && due > 0) ? ("到期 " + fmtFullTime(due)) : ""].filter(Boolean).join(" · ");
      return '<div class="mat-item"><div class="mat-main"><p class="mat-name">' + esc(t.title || t.name || "未命名任务") + '</p>' +
        '<p class="small" style="margin:2px 0 0">' + esc(meta) + '</p></div>' +
        '<button class="btn btn-ghost mat-act" type="button" data-pw-task="' + esc(t.id || "") + '">查看</button></div>';
    }).join("");
  }
  function pwMemoryHtml(items){
    if(!items.length){ return '<p class="small" style="margin:0">还没有和这个项目相关的记忆。</p>'; }
    return items.map(function(m){
      if(m.available === false || !m.text){
        return '<div class="mat-item"><div class="mat-main"><p class="small" style="margin:0">有一条相关记忆已经读不到了（可能被你删了）。</p></div></div>';
      }
      var meta = [m.topic || "", m.goal ? "目标" : ""].filter(Boolean).join(" · ");
      return '<div class="mat-item"><div class="mat-main"><p class="mat-name">' + esc(m.text) + '</p>' +
        (meta ? '<p class="small" style="margin:2px 0 0">' + esc(meta) + '</p>' : "") + '</div>' +
        (m.factId ? '<button class="btn btn-ghost mat-act" type="button" data-pw-anchor="' + esc(m.factId) + '">依据</button>' : "") + '</div>';
    }).join("");
  }
  function pwSection(title, inner){
    return '<div class="pw-sec"><h4 class="pw-sec-title">' + esc(title) + '</h4>' + inner + '</div>';
  }
  function pwWorkHtml(d){
    var artifacts = Array.isArray(d.artifacts) ? d.artifacts : [];
    var limits = Array.isArray(d.limitations) ? d.limitations.filter(function(x, i, a){ return x && a.indexOf(x) === i; }) : [];
    return pwStatsHtml(d) +
      pwSection("过程", pwTimelineHtml(Array.isArray(d.timeline) ? d.timeline : [])) +
      pwSection("材料", artifacts.length ? artifacts.map(matItemHtml).join("") : '<p class="small" style="margin:0">还没有材料，生成后会放在这里。</p>') +
      pwSection("任务", pwTasksHtml(Array.isArray(d.tasks) ? d.tasks : [])) +
      pwSection("相关记忆", pwMemoryHtml(Array.isArray(d.memoryRefs) ? d.memoryRefs : [])) +
      (limits.length
        ? '<div class="pw-sec"><p class="small pw-limits" style="margin:0">部分记录未持久化，这里只显示已经记下来的。</p></div>' /* limitations 原文含内部实现说明，不面向用户展示 */
        : "");
  }
  function pwFill(pid){
    var list = document.getElementById("projectWorkList");
    if(!list){ return; }
    matSetHtml(list, '<p class="small" style="margin:8px 0 0">正在读这个项目的工作记忆…</p>');
    pwFetch(pid).then(function(res){
      var alive = document.getElementById("projectWorkList");
      if(!alive || taskProjectFilter !== pid){ return; }
      if(res.ok){ matSetHtml(alive, pwWorkHtml(res.data)); return; }
      /* work 读口失败：如实提示可重试，并回落 W5 材料列表（能力不丢） */
      var msg = (res.status === 404 || res.status === 403)
        ? "这个项目不存在，或你没有权限。"
        : "这个项目的工作记忆暂时读不到。";
      matSetHtml(alive, '<p class="small" style="margin:8px 0 0">' + esc(msg) + '</p>' +
        '<button class="btn btn-ghost mat-act" type="button" data-pw-retry style="margin-top:8px">重试</button>' +
        '<div id="projectMatFallback" style="margin-top:8px"><p class="small" style="margin:0">先给你看这个项目的材料…</p></div>');
      matFetch("project", pid).then(function(mres){
        var fb = document.getElementById("projectMatFallback");
        if(!fb || taskProjectFilter !== pid){ return; }
        matSetHtml(fb, mres.ok ? matListHtml(mres.items)
          : '<p class="small" style="margin:0">材料也暂时读不到，稍后再试。</p>');
      });
    });
  }
  function pwBindPanel(){
    if(!matProjectPanel || matProjectPanel.__pwBound){ return; }
    matProjectPanel.__pwBound = true;
    matProjectPanel.addEventListener("click", function(e){
      var t = e.target;
      var closest = function(sel){ return t && t.closest ? t.closest(sel) : null; };
      var toggle = closest("#projectWorkToggle");
      if(toggle){
        var list = document.getElementById("projectWorkList");
        if(!list){ return; }
        if(!list.hidden){ list.hidden = true; toggle.textContent = "查看工作记忆"; return; }
        list.hidden = false; toggle.textContent = "收起";
        if(taskProjectFilter){ pwFill(taskProjectFilter); }
        return;
      }
      if(closest("[data-pw-refresh]")){
        if(taskProjectFilter){
          invalidateWorkCaches(null, taskProjectFilter);
          var rlist = document.getElementById("projectWorkList");
          var rtoggle = document.getElementById("projectWorkToggle");
          if(rlist && rlist.hidden){ rlist.hidden = false; if(rtoggle){ rtoggle.textContent = "收起"; } }
          pwFill(taskProjectFilter);
        }
        return;
      }
      if(closest("[data-pw-retry]")){
        if(taskProjectFilter){ delete pwCache[taskProjectFilter]; delete matCache[matKey("project", taskProjectFilter)]; pwFill(taskProjectFilter); }
        return;
      }
      var expand = closest("[data-pw-expand]");
      if(expand){
        var rest = matProjectPanel.querySelector(".pw-tl-rest");
        if(rest){ rest.hidden = !rest.hidden; expand.textContent = rest.hidden ? "展开更早的记录" : "收起更早的记录"; }
        return;
      }
      var taskBtn = closest("[data-pw-task]");
      if(taskBtn){
        var tid = taskBtn.getAttribute("data-pw-task");
        if(tid && typeof openBoardTask === "function"){ openBoardTask({ id: tid }); }
        return;
      }
      var anchorBtn = closest("[data-pw-anchor]");
      if(anchorBtn){
        var fid = anchorBtn.getAttribute("data-pw-anchor");
        if(fid && typeof window.__tmOpenAnchors === "function"){ window.__tmOpenAnchors(fid); }
        else { showToast("依据面板还没准备好"); }
      }
    });
  }
  /* R4:依据「关联的工作」定位——打开对应任务详情 / 选中对应项目并展开工作记忆 */
  window.__tmOpenTask = function(taskId){
    if(!taskId){ return false; }
    if(typeof goTab === "function"){ goTab("tasks"); }
    if(taskProjectFilter){ taskProjectFilter = ""; renderTaskProjectFilter(); }
    if(taskView === "board"){ renderTaskBoard(); } else { renderTasks(); }
    openBoardTask({ id: String(taskId) }); /* 本地有直接开;没有走详情读口,读不到有 toast */
    return true;
  };
  window.__tmOpenProject = function(projectId){
    if(!projectId){ return false; }
    if(typeof goTab === "function"){ goTab("tasks"); }
    if(TASK_PROJECTS.length && !taskProjectById(projectId)){
      showToast("这个项目已经不在了，先给你看全部任务");
      taskProjectFilter = ""; renderTaskProjectFilter(); renderTasks();
      return false;
    }
    taskProjectFilter = String(projectId);
    renderTaskProjectFilter();
    if(taskView === "board"){ renderTaskBoard(); } else { renderTasks(); }
    renderProjectMaterialsEntry();
    var list = document.getElementById("projectWorkList");
    var toggle = document.getElementById("projectWorkToggle");
    if(list){ list.hidden = false; if(toggle){ toggle.textContent = "收起"; } pwFill(taskProjectFilter); }
    if(matProjectPanel && matProjectPanel.scrollIntoView){ matProjectPanel.scrollIntoView({ block: "start" }); }
    return true;
  };
  function renderProjectMaterialsEntry(){
    if(!taskProjectFilterEl || !taskProjectFilterEl.parentNode){ return; }
    if(!matProjectPanel){
      matProjectPanel = document.createElement("div");
      matProjectPanel.id = "projectMaterials";
      matProjectPanel.className = "card";
      matProjectPanel.hidden = true;
      var bar = taskProjectFilterEl.parentNode;
      bar.parentNode.insertBefore(matProjectPanel, bar.nextSibling);
      pwBindPanel();
    }
    if(!taskProjectFilter){
      if(!matProjectPanel.hidden){ matProjectPanel.hidden = true; }
      matProjectOpenFor = "";
      return;
    }
    var project = taskProjectById(taskProjectFilter);
    var name = project ? project.name : "这个项目";
    if(matProjectPanel.hidden){ matProjectPanel.hidden = false; }
    if(matProjectOpenFor === taskProjectFilter){
      var openList = document.getElementById("projectWorkList");
      if(openList && !openList.hidden){ pwFill(taskProjectFilter); } /* pwFetch 内 30 秒 TTL 决定是否真重拉 */
      return;
    }
    matProjectOpenFor = taskProjectFilter;
    matSetHtml(matProjectPanel,
      '<div class="mat-item"><div class="mat-main"><p class="mat-name">「' + esc(name) + '」的工作记忆</p>' +
      '<p class="small" style="margin:2px 0 0">过程、材料、任务和相关记忆都在这里。</p></div>' +
      '<button class="btn btn-ghost mat-act" type="button" data-pw-refresh>刷新</button>' +
      '<button class="btn btn-ghost mat-act" type="button" id="projectWorkToggle">查看工作记忆</button></div>' +
      '<div id="projectWorkList" hidden></div>');
  }
  function showTaskDetail(task){
    if(!task){ return; }
    currentDetail = task;
    var dv = dueDisplayOf(task);
    var stepsHtml = task.steps.map(function(st, si){
      var cls = st.s === "fail" ? "fail" : (st.s === "gate" ? "gate" : (st.s === "wait" ? "wait" : ""));
      var extra = "";
      if(st.s === "gate"){ extra = '<div class="gate-act"><button class="btn btn-ghost" type="button" data-gate="' + si + '">确认后继续</button></div>'; }
      if(st.s === "ok" && si === task.steps.length - 1 && task.exec.key !== "succeeded" && !task.remote){
        extra = '<div class="gate-act"><button class="btn btn-quiet" type="button" data-rollback="' + si + '">回退到这一步之前</button></div>';
      }
      return '<li class="' + cls + '"><span class="dot"></span><span class="tt">' + esc(st.t) + '</span><br><span class="td">' + esc(st.d) + '</span>' + extra + '</li>';
    }).join("");
    var taskLogHtml = taskDispositionLog(task).map(function(row){
      return '<li class="ok"><span class="dot"></span><span class="tt">' + esc(row.t) + '</span><br><span class="td">' + esc(row.d) + '</span></li>';
    }).join("");
    var createdMs = task.remote && task.createdAt ? Date.parse(task.createdAt) : NaN;
    detailBody.innerHTML =
      '<div class="card">' +
        '<h3 style="font-size:var(--text-lg)">' + esc(task.title) + '</h3>' +
        '<p class="detail-meta">' + esc(task.id) + ' · ' +
          (Number.isFinite(createdMs)
            ? ('创建于 ' + esc(fmtFullTime(createdMs)) + '（' + esc(relTime(createdMs)) + '）')
            : esc(task.time)) + '</p>' +
        (task.remote && task.sourceQuote ? '<p class="ax-note" style="margin-top:6px"><b style="color:var(--color-ink-3)">来源：</b>' + esc(task.sourceQuote) + '</p>' : "") +
        taskPlanItemNote(task) +
        '<div class="ax-block"><p class="lab">执行状态</p><p class="ax-line"><span class="tag ' + task.exec.cls + '">' + task.exec.label.replace("执行 · ","") + '</span>' +
          ((task.remote || (Number.isFinite(Number(task.dueAt)) && task.dueAt)) ? '<span class="due-chip">到期 ' + esc(dv.text) + (dv.rel ? ' · ' + esc(dv.rel) : '') + '</span>' : "") + '</p>' +
        (task.hint ? '<p class="ax-note">' + esc(task.hint) + '</p>' : "") + '</div>' +
        (task.remote ? '<div class="ax-block"><p class="lab">整理执行进度</p><p class="ax-line">' + (Number.isFinite(task.progress) ? task.progress + "%" : "暂无记录") + '</p></div>' : "") +
        '<div class="ax-block"><p class="lab">处理状态</p><p class="ax-line"><span class="tag ' + task.disp.cls + '">' + task.disp.label.replace("处置 · ","") + '</span></p></div>' +
      '</div>' +
      (task.remote && task.disp && (task.disp.key === "pending" || task.disp.key === "deferred") ? rescheduleEditorHtml(task) : "") +
      cardDetailElements(task) +
      '<div class="card"><h3 style="font-size:var(--text-base);margin-bottom:6px">相关记忆</h3><div id="taskRelatedMem"><p class="small" style="margin:0">正在核对这次任务引用了哪些记忆…</p></div></div>' +
      taskMaterialsHtml(task) +
      taskWorkHtml(task) +
      '<div class="card"><h3 style="font-size:var(--text-base);margin-bottom:6px">处置记录</h3>' +
        '<ol class="timeline">' + taskLogHtml + '</ol>' +
        (task.remote
          ? '<p class="small" style="margin-top:8px">服务端目前只保留当前状态和最晚一次完成时间，更早的逐条处置历史还没开放读取，这里不补写。</p>'
          : '<p class="small" style="margin-top:8px">这是本机任务，处置记录存在本机，刷新不丢。</p>') +
      '</div>' +
      (task.cardContract ? '' : '<div class="card layer"><h4>结论</h4><p>' + esc(task.conclusion) + '</p>' +
        '<h4>依据</h4><blockquote>' + esc(task.basis) + '</blockquote>' +
        '<h4>还没把握的</h4><p>' + esc(task.uncertain || "无。") + '</p>' +
        '<h4>出处</h4><ul>' + task.sources.map(function(x){ return "<li>" + esc(x) + "</li>"; }).join("") + '</ul></div>') +
      '<div class="card"><h3 style="font-size:var(--text-base);margin-bottom:6px">执行过程</h3>' +
        (task.remote
          ? '<p class="small">这里是任务整理出的动作项；逐条处置记录见上面的「处置记录」。</p>'
          : '<p class="small">每一步都留痕：失败写原因，换路要先经你确认，已完成的步骤可以回退。</p>') +
        '<ol class="timeline">' + stepsHtml + '</ol></div>' +
      '<div class="card"><h3 style="font-size:var(--text-base);margin-bottom:6px">我是怎么想的</h3>' +
        '<p style="font-size:var(--text-md);color:var(--color-ink-2);line-height:1.5">为什么这样处理：' + esc(task.why || "按当时的情况判断。") + '</p>' +
        (task.decision && DEC_TAG[task.decision] ? '<p style="font-size:var(--text-md);color:var(--color-ink-2);line-height:1.5;margin-top:4px">我选了：' + DEC_TAG[task.decision].label.replace("● ", "") + '</p>' : "") +
        /* A1：后台结果只在值存在时显示；缺失时不显示——「待定」本身是 9 态之一，不用它顶替缺失值 */
        (task.backend ? '<p style="font-size:var(--text-md);color:var(--color-ink-2);line-height:1.5;margin-top:4px">这件事后来：' + esc(task.backend) + '</p>' : "") +
        '<p style="font-size:var(--text-md);color:var(--color-ink-2);line-height:1.5;margin-top:4px">当时的情况：精力 ' + esc(inputOr(task.inputs && task.inputs.capacity)) + ' · 场合 ' + esc(inputOr(task.inputs && task.inputs.context)) + ' · 关系 ' + esc(inputOr(task.inputs && task.inputs.relation)) + ' · 时机 ' + esc(inputOr(task.inputs && task.inputs.timing)) + '</p></div>' +
      '<div style="height:64px"></div>';
    listView.hidden = true; detailView.hidden = false;
    detailActions.classList.add("show");
    /* ③ 任务页三操作：底栏按钮按处置状态给合法动作（本地任务保持原样：完成/延后/恢复） */
    var dk = task.disp && task.disp.key;
    $$("[data-dact]", detailActions).forEach(function(b){
      var a = b.getAttribute("data-dact");
      var show;
      if(!task.remote){ show = a === "done" || a === "later" || a === "restore"; }
      else if(dk === "pending"){ show = a === "done" || a === "later" || a === "reschedule" || a === "cancel"; }
      else if(dk === "deferred"){ show = a === "restore" || a === "reschedule" || a === "cancel"; }
      else if(dk === "done"){ show = a === "restore" || a === "remove"; }
      else if(dk === "cancelled"){ show = a === "remove"; }
      else { show = false; }
      b.hidden = !show;
    });
    fillTaskRelatedMemory(task);
    bindTaskMaterials(task);
    fillTaskWork(task);
    bindRescheduleEditor();
    $$("[data-task-card-action]",detailBody).forEach(function(button){ button.addEventListener("click",function(){
      /* A3：L3（web.open 等）服务端回 confirmationRequired → 把该按钮原位换成「确认打开链接」集群 */
      performCardAction(task,button.getAttribute("data-task-card-action"),function(pending){
        mountCardConfirm(pending, button, "", button.getAttribute("data-task-card-action") === "open" ? "确认打开链接" : "确认填入输入框");
      });
    }); });
    window.scrollTo(0,0);
    $$("[data-gate]", detailBody).forEach(function(b){
      b.addEventListener("click", function(){
        var si = parseInt(b.getAttribute("data-gate"), 10);
        b.disabled = true; b.textContent = "已确认，继续执行";
        task.steps[si].s = "ok"; task.steps[si].d = "你已确认，继续执行";
        if(task.exec.key === "failed"){ task.exec = {cls:"tag-run", label:"执行中", key:"running"}; task.hint = "已按你确认的方案换渠道重发，执行中。"; }
        save(); renderTasks(); showTaskDetail(task);
        showToast("已确认，继续执行");
      });
    });
    $$("[data-rollback]", detailBody).forEach(function(b){
      b.addEventListener("click", function(){
        var si = parseInt(b.getAttribute("data-rollback"), 10);
        task.steps = task.steps.slice(0, si + 1);
        task.steps.push({t:"已回退", d:"你把执行回退到这一步，之后的步骤已撤下，可重新开始", s:"wait"});
        task.exec = {cls:"tag-mute", label:"排队中", key:"queued"};
        task.conclusion = "已按你的要求回退，等待重新执行。";
        save(); renderTasks(); showTaskDetail(task);
        showToast("已回退到这一步之前");
      });
    });
  }
  function closeDetail(){
    taskDetailReadRevision++;
    detailView.hidden = true; listView.hidden = false;
    detailActions.classList.remove("show");
    currentDetail = null;
    window.scrollTo(0,0);
  }
  $("#detailBack").addEventListener("click", closeDetail);
  function setDisp(task, key){
    if(key === "done"){ task.disp = {cls:"tag-ok", label:"已完成", key:"done"}; }
    if(key === "deferred"){ task.disp = {cls:"tag-later", label:"晚点再说 · " + deferLabel(), key:"deferred"}; }
    if(key === "pending"){ task.disp = {cls:"tag-now", label:"待处置", key:"pending"}; }
    if(key === "muted"){ task.disp = {cls:"tag-mute", label:"不再提醒", key:"muted"}; }
  }
  $$("[data-dact]").forEach(function(b){
    b.addEventListener("click", function(){
      var task = currentDetail;
      if(!task){ return; }
      var a = b.getAttribute("data-dact");
      /* ③ 任务页三操作：删除/改时间直接走各自函数（仅远程任务会显示这两个按钮） */
      if(a === "remove"){ remoteTaskDelete(task); return; }
      if(a === "reschedule"){ showRescheduleEditor(); return; }
      if(task.remote){ remoteTaskAct(task, a); return; }
      if(a === "done"){ setDisp(task, "done"); save(); renderTasks(); showToast("已标记完成"); closeDetail(); }
      if(a === "later"){ setDisp(task, "deferred"); save(); renderTasks(); showToast("已延后，" + deferLabel() + "再给——存着，不丢"); closeDetail(); }
      if(a === "restore"){ setDisp(task, "pending"); save(); renderTasks(); showTaskDetail(task); showToast("已恢复到待处置"); }
    });
  });
