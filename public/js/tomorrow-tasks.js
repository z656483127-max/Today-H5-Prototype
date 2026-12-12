/* ============================================================================
   Tomorrow H5 · tomorrow-tasks —— 任务页：任务列表/分组、任务卡、任务详情、卡片动作确认、改期编辑器
   由 public/tomorrow.html 的原内联主脚本按顶层语句边界切出（源行 2425-2947，行序与词法保持原样）。
   依赖 core（S/save/$/$$/showToast/TomorrowAPI）。
   ============================================================================ */
"use strict";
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
    var subBits = [];
    if(dueAbs){ subBits.push('<b class="due-abs">' + esc(dueAbs) + '</b>'); }
    if(task.subtitle){ subBits.push(esc(task.subtitle)); }
    var html = '<span class="line1"><span class="title">' + esc(task.title) + '</span>' +
      '<span class="time">' + esc(dueView.hasTime ? dueView.rel : taskDueRel(task)) + '</span>' +
      (task.salience && task.salience.label ? '<span class="sal-label">' + esc(task.salience.label) + '</span>' : "") + '</span>' +
      (subBits.length ? '<span class="sub">' + subBits.join(' · ') + '</span>' : "") +
      '<span class="axes">' + (typeof taskPriorityBadge === "function" ? taskPriorityBadge(task) : "") + '<span class="tag ' + task.exec.cls + '" title="执行状态：' + esc(execCard) + '">' + esc(execCard) + '</span>' +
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
  /* ⑨ 任务页按轻重分组（规则 cc 文档 #9；phase 只读接口给的 salience，前端不算）：today/due/overdue→now，upcoming/open/routine/snoozed→next，confirm→confirm，review/dormant→折叠组（默认收起，不删）。 */
  var TASK_GROUP_OF = { today:"now", due:"now", overdue:"now", upcoming:"next", open:"next", routine:"next", snoozed:"next", confirm:"confirm", review:"fold", dormant:"fold" };
  var TASK_GROUPS = [
    { key:"now", title:"今天 / 逾期还能补", fold:false },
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
    if(!window.TomorrowAPI || !TomorrowAPI.patch){ showToast("看板未连接后端"); return; }
    TomorrowAPI.patch("/api/tomorrow/tasks/" + encodeURIComponent(taskId), { boardStatus: status }).then(function(r){
      if(!r || r.object !== "task"){
        showToast("移动失败，请重试");
        renderTaskBoard();
        return;
      }
      showToast("已移到「" + (BOARD_COLUMN_TITLE[status] || status) + "」");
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
    if(taskList){ taskList.hidden = true; }
    var mutedNote = $("#taskMutedNote");
    if(mutedNote && mutedNote.parentNode){ mutedNote.parentNode.hidden = true; }
    renderTaskProjectFilter();
    if(!window.TomorrowAPI || !TomorrowAPI.get){
      taskBoardView.innerHTML = '<p class="empty-note">看板需要连接后端（当前为本地模式）。</p>';
      return;
    }
    var seq = ++TASK_BOARD_SEQ;
    taskBoardView.innerHTML = '<p class="empty-note">正在读看板…</p>';
    var query = taskProjectFilter ? ("?projectId=" + encodeURIComponent(taskProjectFilter)) : "";
    TomorrowAPI.get("/api/tomorrow/tasks/board" + query).then(function(board){
      if(seq !== TASK_BOARD_SEQ){ return; }
      if(!board || board.object !== "board"){
        taskBoardView.innerHTML = '<p class="empty-note">看板暂时读不到。确认后端已连接且 TOMORROW_TASK_BOARD 未关闭。</p>';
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

