/* ============================================================================
   Tomorrow H5 · tomorrow-misc —— 照见 / 关系 / 全景 / 主链 9 端点装载 / 系统设置
   由 public/tomorrow.html 的原内联主脚本按顶层语句边界切出（源行 4904-5485，行序与词法保持原样）。
   依赖 core；主链装载函数在页面启动时调用。
   ============================================================================ */
"use strict";
  /* ================= 照见 =================
     每条发现：标题 + 一句话依据 + 最小一步。认 → 记入记忆；不认 → 进禁忌/降级；
     最小一步与毕业都先出 Ask-first 确认层，确认了才生成任务 / 草稿，不直接执行。 */
  /* ---------- 照见候选（发现引擎，批次2 期二）：后端四规则扫描 → 认/不认 ---------- */
  var INSIGHT_CAT = { understand: "懂你", help: "助你", achieve: "成就你", continue: "延续你" };
  function renderInsightCandidates(box){
    if(!apiOn()){ return; }
    TomorrowAPI.get("/api/tomorrow/insight/candidates").then(function(d){
      if(!d || !Array.isArray(d.items) || !d.items.length){ return; }
      var head = document.createElement("h3");
      head.className = "tier-lab"; head.textContent = "刚看见的（认不认你说了算）";
      box.appendChild(head);
      d.items.forEach(function(c){
        var el = document.createElement("div");
        el.className = "card";
        el.innerHTML = '<div class="top" style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px">' +
          '<span class="tag tag-brief">' + esc(INSIGHT_CAT[c.category] || "发现") + '</span><span class="tag tag-mute">新发现</span></div>' +
          '<p class="ins-title">' + esc(c.text) + '</p>' +
          '<p class="small" style="margin-top:6px">这是我从你的记录里推的，不一定对——认不认你说了算。</p>' +
          '<div class="card-actions" style="margin-top:8px">' +
          '<button class="btn btn-primary" type="button" data-cand-ack="' + esc(c.candidateId) + '">认</button>' +
          '<button class="btn btn-quiet" type="button" data-cand-deny="' + esc(c.candidateId) + '">不认</button>' +
          '<button class="btn btn-quiet" type="button" data-cand-grad="' + esc(c.candidateId) + '">毕业</button></div>';
        box.appendChild(el);
      });
      $$("[data-cand-ack]", box).forEach(function(b){
        b.addEventListener("click", function(){
          var id = b.getAttribute("data-cand-ack");
          apiSend("POST", "/api/tomorrow/insight/candidates", { candidateId: id, decision: "ack" }).then(function(r){
            if(r && r.ok){ showToast("认下了：记进记忆，等你确认"); refreshMain(["page-insight", "page-memory"]); }
            else { showToast("没记上，稍后再试"); }
          });
        });
      });
      $$("[data-cand-deny]", box).forEach(function(b){
        b.addEventListener("click", function(){
          var id = b.getAttribute("data-cand-deny");
          apiSend("POST", "/api/tomorrow/insight/candidates", { candidateId: id, decision: "deny" }).then(function(r){
            if(r && r.ok){ showToast("已记下：这条和同类发现不再往前推（可恢复）"); refreshMain(["page-insight"]); }
            else { showToast("没记下，稍后再试"); }
          });
        });
      });
      /* 毕业按钮：事件委托绑在容器上一次（卡片重建不丢、不重复绑）。
         毕业语义由候选状态控制，前端不额外判——POST graduate，成败以后端毕业闭环为准。 */
      if(!box._insGradBound){
        box._insGradBound = true;
        box.addEventListener("click", function(e){
          var g = e.target && e.target.closest ? e.target.closest("[data-cand-grad]") : null;
          if(!g){ return; }
          var id = g.getAttribute("data-cand-grad");
          if(!id){ return; }
          g.disabled = true;
          apiSend("POST", "/api/tomorrow/insight/candidates", { candidateId: id, decision: "graduate" }).then(function(r){
            if(r && r.ok){ showToast("毕业了：这条已转正进记忆（confirmed）"); refreshMain(["page-insight", "page-memory"]); }
            else { g.disabled = false; showToast("还没法毕业，稍后再试"); }
          });
        });
      }
    });
  }
  /* ---------- 热度区（消费 /api/tomorrow/insight/hot：后端泳道 C 会建这个端点；items 非空才显示） ---------- */
  function renderInsightHot(box){
    if(!apiOn()){ return; }
    TomorrowAPI.get("/api/tomorrow/insight/hot").then(function(d){
      if(!d || !Array.isArray(d.items) || !d.items.length){ return; }
      /* R7.1/D8：要主题名（topic=聚合出的人物/主题），不是只有次数；「常被提到」只保留出现 ≥2 次的；
         全是只出现 1 次的不硬出（无内容就空着）。 */
      var items = d.items.filter(function(it){
        if(!it){ return false; }
        var label = it.topic || it.key || it.text || "";
        return label && (it.count == null || Number(it.count) >= 2);
      });
      if(!items.length){ return; }
      var head = document.createElement("h3");
      head.className = "tier-lab"; head.textContent = "最近常被提到";
      box.appendChild(head);
      items.forEach(function(it){
        var row = document.createElement("div");
        row.className = "card";
        row.style.padding = "10px 14px";
        row.innerHTML = '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center">' +
          '<span style="font-size:var(--text-md)">' + esc(it.topic || it.key || it.text || "") + '</span>' +
          (it.count != null ? '<span class="tag tag-mute" style="flex:none">最近 7 天出现 ' + esc(String(it.count)) + ' 次</span>' : "") +
          '</div>';
        box.appendChild(row);
      });
    });
  }
  /* ---------- 中回路成捆（M13）：后端 bundlePlan 聚合 → 「可以并起来的事」 ---------- */
  function renderInsightBundles(box){
    if(!apiOn()){ return; }
    TomorrowAPI.get("/api/tomorrow/insight/bundles").then(function(d){
      if(!d || !Array.isArray(d.bundles) || !d.bundles.length){ return; }
      var head = document.createElement("h3");
      head.className = "tier-lab"; head.textContent = "可以并起来的事";
      box.appendChild(head);
      d.bundles.forEach(function(b, i){
        var el = document.createElement("div");
        el.className = "card";
        var who = b.person ? esc(b.person) : ("「" + esc(b.topic || b.key || "") + "」");
        var sug = Array.isArray(d.suggestions) && d.suggestions[i] ? d.suggestions[i] : "";
        el.innerHTML = '<div class="top" style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px">' +
          '<span class="tag tag-brief">' + esc(b.topic || b.key || "") + '</span>' +
          '<span class="tag tag-mute">' + Number(b.count || 0) + ' 条</span></div>' +
          '<p class="ins-title">' + who + '</p>' +
          (sug ? '<p class="small" style="margin-top:6px">' + esc(sug) + '</p>' : '');
        box.appendChild(el);
      });
    });
  }
  function renderInsights(){
    var box = $("#insightList"); if(!box){ return; }
    box.innerHTML = "";
    /* 批次2 期二：发现引擎候选（后端四规则扫描）——插在顶部，认/不认你说了算 */
    renderInsightCandidates(box);
    /* 热度区：最近 7 天常被提到的事（后端泳道 C 端点 /api/tomorrow/insight/hot） */
    renderInsightHot(box);
    /* 中回路成捆（M13）：可以并起来的事——读 /api/tomorrow/insight/bundles（TomorrowAPI.get，不是 apiGet） */
    renderInsightBundles(box);
    if(!S.insights.length){
      /* 一条发现都没有时的整页空状态：如实说明发现从哪来、引导下一步，不编内容 */
      var intro = document.createElement("div");
      intro.className = "card";
      intro.innerHTML = '<p class="empty-note">发现不是编出来的：它从你的任务、记忆和日常记录里慢慢攒，同一类事出现得够多，才会浮现一条。</p>' +
        '<p class="small" style="text-align:center;padding:0 4px 12px">先去对话里多聊聊、记几件事，这里会慢慢有内容。</p>';
      box.appendChild(intro);
    }
    (window.__tmInsightGrid && S.insights.length ? ["懂你","助你","成就你","延续你"] : []).forEach(function(cat){ /* 12-10：12 格分类是算法内部口径，没有条目时不给用户摆四个空分类 */
      var head = document.createElement("h3");
      head.className = "tier-lab"; head.textContent = cat;
      box.appendChild(head);
      var items = S.insights.filter(function(x){ return x.cat === cat; });
      if(!items.length){
        var e0 = document.createElement("p"); e0.className = "empty-note"; e0.textContent = "这一类暂时没有新发现。";
        box.appendChild(e0);
      }
      items.forEach(function(it){
        var el = document.createElement("div");
        el.className = "card";
        var stateTxt = it.state === "graduated" ? '<span class="tag tag-ok">你已经能看见</span>' : (it.state === "stepped" ? '<span class="tag tag-brief">已走最小一步</span>' : (it.state === "accepted" ? '<span class="tag tag-run">你认了</span>' : (it.state === "rejected" ? '<span class="tag tag-mute">不再推</span>' : '<span class="tag tag-mute">新发现</span>')));
        var acts;
        if(it.state === "graduated"){
          acts = '<p class="small" style="margin-top:8px">这类你已经能自己提前看见，我退到旁边，不再重复提醒。</p>';
        } else if(it.state === "rejected"){
          acts = '<p class="small" style="margin-top:8px">你说不认：这条不再推给你，同类的发现也不再往前推；留痕在记忆页，可恢复。</p>';
        } else {
          acts = '<div class="ins-ask" hidden><p class="q"></p><div class="card-actions" style="margin-top:8px"><button class="btn btn-primary" type="button" data-ins="confirm">确认</button><button class="btn btn-quiet" type="button" data-ins="cancel">先不了</button></div></div>' +
            '<div class="card-actions ins-main">' +
            (it.state === "new" ? '<button class="btn btn-primary" type="button" data-ins="accept">认</button><button class="btn btn-quiet" type="button" data-ins="reject">不认</button>' : '') +
            (!it.step ? '' : it.state !== "stepped" ? '<button class="btn btn-ghost" type="button" data-ins="step">走最小一步</button>' : '<span class="tag tag-brief">最小一步已生成</span>') +
            (it.state === "stepped" ? '<button class="btn btn-quiet" type="button" data-ins="graduate">毕业</button>' : '') +
            '</div>';
        }
        el.innerHTML = '<div class="top" style="display:flex;justify-content:space-between;gap:8px;margin-bottom:6px">' + stateTxt + '</div>' +
          '<p class="ins-title">' + esc(it.title || it.text) + '</p>' +
          (it.title ? '<p style="font-size:var(--text-base)">' + esc(it.text) + '</p>' : '') +
          '<p class="ins-basis">' + esc(it.basis || "") + '</p>' +
          (it.step ? '<p class="small" style="margin-top:6px">最小一步：' + esc(it.step) + '</p>' : '') + acts;
        var askBox = $(".ins-ask", el), askQ = $(".ins-ask .q", el), mainActs = $(".ins-main", el), pendingFn = null;
        function ask(q, fn){ pendingFn = fn; if(askQ){ askQ.textContent = q; } if(askBox){ askBox.hidden = false; } if(mainActs){ mainActs.style.display = "none"; } }
        $$("[data-ins]", el).forEach(function(b){
          b.addEventListener("click", function(){
            var a = b.getAttribute("data-ins");
            if(a === "cancel"){ pendingFn = null; if(askBox){ askBox.hidden = true; } if(mainActs){ mainActs.style.display = ""; } return; }
            if(a === "confirm"){ var f = pendingFn; pendingFn = null; if(f){ f(); } return; }
            if(a === "accept"){
              ask(it.id ? "认下这条？我会记下你认了，之后照这个方向帮你。" : "认下这条？我会把「" + (it.title || it.text) + "」记进记忆页的事实记忆。", function(){
                if(it.id && window.__v4InsightOutcome){ return window.__v4InsightOutcome(it.id, "对", function(){ it.state = "accepted"; save(); renderInsights(); }); } /* 12-10 盘点 P0-4：服务端条目写回服务端，不再只改本机 */ it.state = "accepted";
                S.facts.push({ id:"f" + Date.now(), text:"照见 · " + (it.title || "") + "：" + it.text, source:"照见页 · 你点了认", version:1, declared:true, updated:"刚刚" });
                save(); renderInsights(); renderFacts(); renderCounts();
                showToast("记下了：这条已进记忆");
              });
            }
            if(a === "reject"){
              ask("不认这条？我会把它收起来，同类的发现不再往前推，并留个记录。", function(){
                if(it.id && window.__v4InsightOutcome){ return window.__v4InsightOutcome(it.id, "不是", function(){ it.state = "rejected"; save(); renderInsights(); }); } it.state = "rejected";
                S.taboos.push({ id:"tb" + Date.now(), text:"照见发现：" + (it.title || it.text), source:"照见页 · 你点了不认，已收起", at:"刚刚" });
                save(); renderInsights(); renderTaboos(); renderCounts();
                showToast("已记下：同类发现不再往前推");
              });
            }
            if(a === "step"){
              if(it.stepType === "draft"){
                var person = S.people.filter(function(p){ return p.id === it.stepTo; })[0];
                var nm = person ? person.name : "对方";
                ask("先给" + nm + "出一条草案？你确认了才发，不会直接发出去。", function(){
                  it.state = "stepped"; save(); renderInsights();
                  closeSubs(); goTab("chat");
                  addUserMsg("帮我给" + nm + "拟一条消息");
                  botReply("帮我给" + nm + "拟一条消息");
                });
              } else {
                ask("把最小一步生成任务？会进任务页：「" + it.step + "」", function(){
                  it.state = "stepped";
                  if(apiOn()){ save(); renderInsights(); serverCreateTask(it.step); return; }
                  brainCreateTask(it.step, "刚刚", "now");
                  save(); renderInsights(); renderTasks();
                  showToast("已建成任务，在任务页能看到");
                });
              }
            }
            if(a === "graduate"){
              ask("把这一类交还给你自己？之后同类问题我不再重复提醒。", function(){
                it.state = "graduated"; save(); renderInsights();
                showToast("已毕业：这一类我不再重复提醒");
              });
            }
          });
        });
        box.appendChild(el);
      });
    });
    /* 三级递进：标出当前级（认过至少一条 → 二级；走过至少两步 → 三级） */
    var accN = S.insights.filter(function(x){ return x.state === "accepted" || x.state === "stepped" || x.state === "graduated"; }).length;
    var stpN = S.insights.filter(function(x){ return x.state === "stepped" || x.state === "graduated"; }).length;
    var curLvl = stpN >= 2 ? "3" : (accN >= 1 ? "2" : "1");
    $$("#page-insight [data-lvl]").forEach(function(row){
      var old = $(".cur-mark", row); if(old){ old.remove(); }
      var on = row.getAttribute("data-lvl") === curLvl;
      row.classList.toggle("cur", on);
      if(on){
        var m = document.createElement("span");
        m.className = "tag tag-run cur-mark"; m.textContent = "当前"; m.style.marginLeft = "auto";
        row.appendChild(m);
      }
    });
    /* 毕业状态：每类进度一眼可见 */
    var g = $("#gradList");
    if(g){
      g.innerHTML = ["懂你","助你","成就你","延续你"].map(function(cat){
        var items = S.insights.filter(function(x){ return x.cat === cat; });
        var grad = items.filter(function(x){ return x.state === "graduated"; }).length;
        var stepped = items.filter(function(x){ return x.state === "stepped" || x.state === "graduated"; }).length;
        var status = !items.length ? "还没有发现" : ((grad && grad === items.length) ? "已毕业" : ("已走最小一步 " + stepped + " / " + items.length + " 条" + (grad ? " · 已毕业 " + grad + " 条" : "")));
        return '<div class="grad-row"><span class="st">' + cat + '</span><span>' + status + '</span></div>';
      }).join("");
    }
  }
  /* ================= 关系 ================= */
  var TIER_LABEL = { core:"核心", often:"经常", rare:"偶尔" };
  function renderRelations(){
    /* 人只由后端算法自动带来（从对话 / 消息里抽取，经 GET /api/people 进 S.people）：
       列表页不设手动加人入口——没有「+ 加人」这类按钮，用户不自己填人；
       用户能调的只有详情页里的编辑与删除（见 openRelDetail）。 */
    var box = $("#relList"); if(!box){ return; }
    box.innerHTML = "";
    ["core","often","rare"].forEach(function(tier){
      var people = S.people.filter(function(p){ return p.tier === tier; });
      if(!people.length){ return; }
      var head = document.createElement("h3");
      head.className = "tier-lab"; head.textContent = TIER_LABEL[tier];
      box.appendChild(head);
      var card = document.createElement("div");
      card.className = "card"; card.style.paddingTop = "6px"; card.style.paddingBottom = "6px";
      people.forEach(function(p){
        var row = document.createElement("button");
        row.className = "rel-row"; row.type = "button";
        row.innerHTML = '<span class="tx"><b>' + esc(p.name) + '</b><span>' + esc(relRowSub(p)) + '</span></span>' +
          '<svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>';
        row.addEventListener("click", function(){ openRelDetail(p); });
        card.appendChild(row);
      });
      box.appendChild(card);
    });
    if(!box.children.length){
      var re = document.createElement("p");
      re.className = "empty-note";
      re.textContent = "还没有记下任何人。有了互动记录后，核心 / 经常 / 偶尔三层会出现在这里。";
      box.appendChild(re);
    }
  }
  var REL_ROLE_LABEL = { fact:"事实", intent:"意图", dynamic:"动态" };
  function relRowSub(p){ return window.RelationLabelUI.rowSub(p, TIER_LABEL, relRoleText); }
  function relRoleText(v){
    var s = String(v || "");
    return REL_ROLE_LABEL[s] || (s ? s : "未记录");
  }
  function relLastText(v){
    if(v === null || v === undefined || v === ""){ return "未记录"; }
    if(typeof v === "number" || /^\d+$/.test(String(v))){
      var n = Number(v);
      if(Number.isFinite(n)){ return relTime(n); }
    }
    var t = Date.parse(String(v));
    if(Number.isFinite(t)){ return relTime(t); }
    return String(v); /* 已是「刚刚 · …」等本地文本，不用 Invalid Date 覆盖 */
  }
  var relOrigin;
  function openRelDetail(p){
    var sec = $("#page-rel-detail"), body = $("#relDetailBody");
    if(!sec || !body){ return; }
    body.innerHTML = '<div class="card">' +
      '<h3 style="font-size:var(--text-lg)">' + esc(p.name) + '</h3>' +
      '<p class="meta-line">' + esc(relRoleText(p.role)) + ' · ' + TIER_LABEL[p.tier] + '</p>' +
      window.RelationLabelUI.detailHtml(p, esc) +
      '<p class="meta-line" style="margin-top:10px">最近互动：' + esc(relLastText(p.last)) + '</p>' +
      '<p class="meta-line">偏好：' + esc(p.pref || "未记录") + '</p>' +
      '<p class="meta-line">禁忌：' + esc(p.taboo || "未记录") + '</p>' +
      '<div class="card-actions"><button class="btn btn-primary" type="button" data-rel-draft>发消息</button>' +
      '<button class="btn btn-ghost" type="button" data-rel-edit-btn>编辑</button>' +
      '<button class="btn btn-quiet rel-del-btn" type="button" data-rel-del-btn>删除</button></div>' +
      /* 编辑小面板：姓名 / 角色 / 层级（核心 / 经常 / 偶尔三层）。
         保存先落本地 S.people 并 save()，列表与详情立刻按新值重渲染；同时打 userEdited 标记——
         用户改过的值以用户改的为准，后续数据进来不拿默认值覆盖它。
         关系写回端点目前是待定项（不在 TomorrowAPI 端点表里），所以现在只存本地；
         等后端把写回端点定下来，再在下面的保存处补一次同步调用，本地这份仍以用户改的为准。 */
      '<form class="inline-form" data-rel-edit hidden>' +
      '<label class="rel-field"><span>姓名</span><input class="mini-input" type="text" data-rel-name value="' + esc(p.name) + '" aria-label="姓名"></label>' + '<label class="rel-field"><span>关系叫法</span><input class="mini-input" type="text" data-rel-label maxlength="20" value="' + esc(p.label || "") + '" placeholder="如：老婆 / 同事" aria-label="关系叫法"></label>' +
      '<label class="rel-field"><span>角色</span><input class="mini-input" type="text" data-rel-role value="' + esc(p.role || "") + '" aria-label="角色"></label>' +
      '<span class="rel-field"><span>层级</span><span class="av-chips" role="group" aria-label="层级">' +
      '<button class="av-chip" type="button" data-rel-tier="core">核心</button>' +
      '<button class="av-chip" type="button" data-rel-tier="often">经常</button>' +
      '<button class="av-chip" type="button" data-rel-tier="rare">偶尔</button></span></span>' +
      '<span style="display:flex;gap:8px"><button class="btn btn-primary" type="submit" style="flex:1">保存</button>' +
      '<button class="btn btn-ghost" type="button" data-rel-edit-cancel>取消</button></span></form>' +
      /* 删除确认：真删除只走这个明确入口——先点「删除」露出确认，再点「确认删除」才真删，不做滑动 / 误触删除。
         删掉后本地不留副本；如需恢复，靠后端重新带来——自动加人的入口还在（算法从对话 / 消息里抽取，
         经 GET /api/people 再进来），之后再有互动，这个人会被重新记回来。
         删除同样先落本地；关系写回端点待定（同上），未定前只删本地这一份。 */
      '<div class="ins-ask" data-rel-del-confirm hidden><p class="q">确定要删掉「' + esc(p.name) + '」吗？删掉后会从关系里移除；之后再有互动，自动记人时还会重新记回来。</p>' +
      '<div class="card-actions" style="margin-top:8px"><button class="btn btn-danger" type="button" data-rel-del-yes>确认删除</button>' +
      '<button class="btn btn-quiet" type="button" data-rel-del-cancel>先不删</button></div></div>' +
      '</div>' +
      '<div class="card"><h3 style="font-size:var(--text-base);margin-bottom:6px">记一笔互动</h3>' +
      '<form class="inline-form" data-rel-note><input class="mini-input" type="text" placeholder="记一笔刚发生的事" aria-label="互动记录">' +
      '<button class="btn btn-primary" type="submit">记下</button></form></div>';
    if(sec.hidden) relOrigin = document.activeElement;
    sec.hidden = false;
    $("#relDetailBack").focus({preventScroll:true});
    $("[data-rel-draft]", body).addEventListener("click", function(){
      sec.hidden = true; closeSubs(); goTab("chat");
      addUserMsg("帮我给" + p.name + "拟一条消息");
      botReply("帮我给" + p.name + "拟一条消息");
    });
    /* —— 编辑：改姓名 / 角色 / 层级，保存即落本地 S.people，列表与详情同步刷新 —— */
    var editForm = $("[data-rel-edit]", body);
    var editTier = p.tier;
    var paintTier = function(){
      $$("[data-rel-tier]", editForm).forEach(function(ch){ ch.classList.toggle("on", ch.getAttribute("data-rel-tier") === editTier); });
    };
    paintTier();
    $$("[data-rel-tier]", editForm).forEach(function(ch){
      ch.addEventListener("click", function(){ editTier = ch.getAttribute("data-rel-tier"); paintTier(); });
    });
    $("[data-rel-edit-btn]", body).addEventListener("click", function(){
      $("[data-rel-del-confirm]", body).hidden = true;
      editForm.hidden = false;
      $("[data-rel-name]", editForm).focus();
    });
    $("[data-rel-edit-cancel]", body).addEventListener("click", function(){ editForm.hidden = true; });
    editForm.addEventListener("submit", function(e){
      e.preventDefault();
      var nm = $("[data-rel-name]", editForm).value.trim();
      if(!nm){ showToast("姓名不能为空"); return; }
      var labelRaw = $("[data-rel-label]", editForm) ? $("[data-rel-label]", editForm).value.trim() : "", lb = window.RelationLabelUI.clampLabel(labelRaw);
      if(lb !== labelRaw){ showToast("关系叫法最多 20 字，已截断"); }
      if(p.remote){ remoteRelEdit(p, nm, $("[data-rel-role]", editForm).value.trim(), editTier, lb, sec); return; }
      p.name = nm; p.label = lb;
      p.role = $("[data-rel-role]", editForm).value.trim();
      p.tier = editTier;
      p.userEdited = true; /* 用户改过：以这份为准，不被后续默认值覆盖 */
      save(); renderRelations(); openRelDetail(p);
      showToast("已保存到本机，按你改的为准");
    });
    /* —— 删除：先确认、后真删；删完从 S.people 移除，回列表，列表与详情同步 —— */
    $("[data-rel-del-btn]", body).addEventListener("click", function(){
      editForm.hidden = true;
      $("[data-rel-del-confirm]", body).hidden = false;
    });
    $("[data-rel-del-cancel]", body).addEventListener("click", function(){
      $("[data-rel-del-confirm]", body).hidden = true;
    });
    $("[data-rel-del-yes]", body).addEventListener("click", function(){
      if(p.remote){ remoteRelDelete(p, sec); return; }
      var nm = p.name;
      S.people = S.people.filter(function(x){
        if(x === p){ return false; }
        if(p.id && x.id === p.id){ return false; }
        return true;
      });
      save(); renderRelations();
      sec.hidden = true;
      showToast("已从本机关系移除「" + nm + "」");
    });
    $("[data-rel-note]", body).addEventListener("submit", function(e){
      e.preventDefault();
      var v = $("input", $("[data-rel-note]", body)).value.trim();
      if(!v){ return; }
      if(p.remote){ remoteRelNote(p, v); return; }
      p.last = "刚刚 · " + v;
      save(); renderRelations(); openRelDetail(p);
      showToast("已记在本机，" + p.name + " 的最近互动更新了（未同步后端）");
    });
  }
  var relBackBtn = $("#relDetailBack");
  if(relBackBtn){ relBackBtn.addEventListener("click", function(){ var sec = $("#page-rel-detail"); if(sec){ sec.hidden = true; } if(relOrigin && relOrigin.isConnected) relOrigin.focus({preventScroll:true}); }); }
  /* ================= 全景（人群图谱 / 模式 L2 / 风险观察 L3 / 布局 / 禁忌读口 / 接口对照）=================
     数据优先读 TomorrowAPI（填了接口地址才发请求），形状不对或读不到就用本地 S 里的同一份结构——
     接后端时端点返回同结构 JSON 即可直接替换，不用改渲染。红线照旧：样本不足留空、L2 只报共现不编因果、
     L3 只给依据不下结论、页面里不出现评分 / 连续天数 / 完成率。 */
  var SYS_REMOTE = {};
  /* 回落状态（红线）：填了接口地址、但一轮读取下来三块全没读到（请求失败或形状不对）→ SYS_FALLBACK=true，
     界面必须明示「已回落本地数据」（全景页顶部 + 接口对照卡各一个 .js-fallback-pill），
     不能静默把本地数据当成后端数据展示。没填地址是「未连接」，不算回落、不亮这个标；
     只要有一块读到了接口数据，就不算回落。 */
  var SYS_FALLBACK = false;
  function renderFallbackPills(){
    $$(".js-fallback-pill").forEach(function(p){ p.hidden = !SYS_FALLBACK; });
  }
  function sysData(key){ return SYS_REMOTE[key] || S[key]; }
  function renderAtlas(){
    var box = $("#atlasList"); if(!box){ return; }
    var at = sysData("atlas");
    var observed = (at.layers || []).filter(function(layer){
      return layer.state !== "null" && Number(layer.obs) > 0;
    });
    if(!observed.length){
      box.innerHTML = '<p class="empty-note">还没有足够的记录，这里先空着。</p>';
      return;
    }
    var titles = new Map([["成因","你提到的支持与压力"],["四我","你怎么看自己"],["表现","做事习惯与节奏"],["状态","最近的心情与场合"]]);
    box.innerHTML = observed.map(function(L){
      return '<div class="sys-row"><div class="tx"><b>' + esc(titles.get(L.name) || L.title) + '</b><p>' + esc(L.desc) + '</p><p class="obs">' + Number(L.obs) + ' 条记录 · 更新于 ' + esc(at.updated) + '</p></div></div>';
    }).join("");
  }
  function renderPatterns(){
    var box = $("#patternList"); if(!box){ return; }
    if(!sysData("patterns").length){
      box.innerHTML = '<p class="empty-note">还没有足够多的记录。同一类事反复出现之后，这里才会看出规律。</p>';
      return;
    }
    var CONF_ZH = { "低置信":"还不太确定", "中置信":"有点把握", "高置信":"比较确定" };
    box.innerHTML = sysData("patterns").map(function(p){
      if(p.conf === "样本不足"){
        return '<div class="sys-row"><div class="tx"><b>' + esc(p.t) + '</b><p class="shadow-note">' + esc(p.nullDesc || "还看不出规律，先空着。") + '</p></div><span class="tag tag-mute">再攒攒</span></div>';
      }
      return '<div class="sys-row"><div class="tx"><b>' + esc(p.t) + '</b><p class="obs">一起出现 ' + p.n + ' 次</p></div><span class="tag ' + (p.conf === "低置信" ? "tag-later" : "tag-run") + '">' + esc(CONF_ZH[p.conf] || p.conf) + '</span></div>';
    }).join("");
  }
  function renderRisks(){
    var box = $("#riskList"); if(!box){ return; }
    var risks = sysData("risks");
    box.innerHTML = risks.length ? risks.map(function(r){
      return '<div class="risk-item"><b>' + esc(r.t) + '</b><ul class="risk-basis">' + r.basis.map(function(x){ return "<li>" + esc(x) + "</li>"; }).join("") + '</ul><p class="small" style="margin-top:6px">只是我看到的，怎么处理你定。</p></div>';
    }).join("") : '<p class="empty-note">现在没有需要特别留意的。有苗头时会把看到的情况摆在这里。</p>';
  }
  var LAYOUT_LENS = { s:"短", m:"中", l:"长" };
  function renderLayout(){
    $$("#formChips .av-chip").forEach(function(ch){ ch.classList.toggle("on", ch.getAttribute("data-form") === S.layout.form); });
    $$("#lenChips .av-chip").forEach(function(ch){ ch.classList.toggle("on", ch.getAttribute("data-len") === S.layout.len); });
    var pv = $("#layoutPreview"); if(!pv){ return; }
    var f = S.layout.form, l = S.layout.len;
    /* 预览只用格式示例文字，不借用任何真实条目——选的是形态和长度，不是内容 */
    var body = l === "s" ? "先给结论：一句话说清这件事现在的状态。"
      : (l === "l" ? "先给结论，再给依据和不确定项：哪些已经确认、哪些还没定、依据来自哪里，都写清楚，方便你一次看完再决定。细节不省略，但只放在这一层，不另外打扰。"
      : "先给结论，再给一句依据。细节收进详情，点开才看。");
    if(f === "card"){
      pv.innerHTML = '<div class="lp-box"><div class="top"><span class="tag tag-brief">完整卡片 · ' + LAYOUT_LENS[l] + '</span><span class="time">示例</span></div><h4>卡片标题</h4><p>' + body + '</p><p class="small" style="margin-top:6px">不确定：还没确认的那一项会写在这里。</p></div>';
    } else if(f === "brief"){
      pv.innerHTML = '<div class="lp-box"><div class="top"><span class="tag tag-brief">简报 · ' + LAYOUT_LENS[l] + '</span><span class="time">示例</span></div><p>' + body + '</p></div>';
    } else if(f === "line"){
      pv.innerHTML = '<div class="lp-box"><p>一句话形态：只留结论，其余收起。</p></div>';
    } else if(f === "list"){
      pv.innerHTML = '<div class="lp-row"><span class="tt">卡片标题</span><span class="tag tag-later">待确认</span></div>';
    } else {
      pv.innerHTML = '<p class="lp-trace">卡片标题 —— 已留痕，未展开（仅留痕迹形态）</p>';
    }
  }
  $$("#formChips .av-chip").forEach(function(ch){
    ch.addEventListener("click", function(){ S.layout.form = ch.getAttribute("data-form"); S.layoutChosen = true; save(); renderLayout(); });
  });
  $$("#lenChips .av-chip").forEach(function(ch){
    ch.addEventListener("click", function(){ S.layout.len = ch.getAttribute("data-len"); S.layoutChosen = true; save(); renderLayout(); });
  });
  function renderSysTaboos(){
    var box = $("#tabooReadList"); if(!box){ return; }
    if(!S.taboos.length){ box.innerHTML = '<p class="empty-note">名单是空的。在记忆页把事移进「不再提」，或在对话里说「别再提」，这里就会出现。</p>'; return; }
    box.innerHTML = S.taboos.map(function(tb){
      return '<div class="sys-row"><div class="tx"><b>' + esc(tb.text) + '</b><p class="obs">来自：' + esc(tb.source) + ' · ' + esc(tb.at) + '</p></div><span class="tag tag-skip">不再提</span></div>';
    }).join("");
  }
  var sysFetching = false;
  function fetchSystemRemote(){
    if(!apiOn()){ SYS_FALLBACK = false; renderFallbackPills(); return; } /* 没填地址 = 未连接，不是回落 */
    if(sysFetching){ return; }
    sysFetching = true;
    var done = function(){ sysFetching = false; };
    Promise.all([
      TomorrowAPI.get(TomorrowAPI.endpoints.atlas),
      TomorrowAPI.get(TomorrowAPI.endpoints.patterns),
      TomorrowAPI.get(TomorrowAPI.endpoints.risks)
    ]).then(function(res){
      var changed = false, got = 0;
      if(res[0] && res[0].layers && res[0].layers.length){ SYS_REMOTE.atlas = res[0]; changed = true; got++; }
      /* G1 解包（P0）：后端 patterns/risk-watch 是对象+数组（数组字段）；顶层数组（Space 契约）也兼容 */
      var pat = res[1] && (Array.isArray(res[1]) ? res[1] : (res[1] && Array.isArray(res[1].muse) ? res[1].muse : null));
      var rsk = res[2] && (Array.isArray(res[2]) ? res[2] : (res[2] && Array.isArray(res[2].muse) ? res[2].muse : null));
      if(pat && pat.length){ SYS_REMOTE.patterns = pat; changed = true; got++; }
      if(rsk && rsk.length){ SYS_REMOTE.risks = rsk; changed = true; got++; }
      SYS_FALLBACK = got === 0; /* 设了地址却三块全没读到 → 正在展示本地数据，必须亮回落标 */
      renderFallbackPills(); paintApiBaseState();
      if(changed){ renderAtlas(); renderPatterns(); renderRisks(); }
      done();
    }, function(){
      SYS_FALLBACK = true; renderFallbackPills(); paintApiBaseState();
      done();
    });
  }
  /* ============ N3 主链 9 端点装载（cards/tasks/facts/taboos/people/insights/layout，+feedback 已通） ============
     形状校验按 N2 映射表；失败回落本地 S + MAIN_FALLBACK 显式标注（不静默）。 */
  var MAIN_FALLBACK = {};
  var mainChainFetching = false, mainChainAgain = null;
  function mainFallbackMark(pageId, failed, message){
    MAIN_FALLBACK[pageId] = failed;
    var el = document.getElementById("mainFallback_" + pageId);
    if(failed){
      if(!el){ el = document.createElement("p"); el.id = "mainFallback_" + pageId; el.className = "small"; el.setAttribute("role", "status"); el.setAttribute("aria-live", "polite"); el.style.cssText = "color:#92400e;background:#fffbeb;border:1px solid rgba(146,64,14,.2);border-radius:10px;padding:8px 10px;margin:8px 0;display:flex;align-items:center;gap:8px;justify-content:space-between"; el.innerHTML = '<span class="main-fallback-tx"></span><button type="button" class="main-fallback-retry">重试</button>'; el.querySelector(".main-fallback-retry").addEventListener("click", function(){ this.disabled = true; this.textContent = "正在重试…"; refreshMain([pageId]); var b = this; setTimeout(function(){ if(b){ b.disabled = false; b.textContent = "重试"; } }, 6000); }); var page = document.getElementById(pageId);
        /* 记忆页 Today 化：失败横幅放在卡片网格上方（画像/分类各有自己的失败态），不顶到页头上面 */
        var anchor = pageId === "page-memory" ? document.getElementById("memFactsCard") : null;
        if(anchor && anchor.parentNode){ anchor.parentNode.insertBefore(el, anchor); }
        else if(page && page.firstChild){ page.insertBefore(el, page.firstChild); } }
      var tx = el.querySelector(".main-fallback-tx"); var text = message || "网络有点不稳，这部分暂时没取到。点重试，或稍后自动重试。"; if(tx){ tx.textContent = text; } else { el.textContent = text; }
    } else if(el){ var hadFocus = el.contains(document.activeElement); el.remove(); if(hadFocus){ var page = document.getElementById(pageId); if(page){ page.setAttribute("tabindex", "-1"); try { page.focus(); } catch(e) {} } } }
  }
  function fetchMainChain(pageIds){
    if(!apiOn()){ return; } /* 显式本地模式 = 未连接，不是回落（同源 "" 也算已连接——此前误判为未连接，主链从不拉数据） */
    if(mainChainFetching){ mainChainAgain = (mainChainAgain || []).concat(pageIds || []); return; }
    mainChainFetching = true;
    var done = function(){ mainChainFetching = false; if(mainChainAgain){ var again = mainChainAgain; mainChainAgain = null; fetchMainChain(again); } };
    var E = TomorrowAPI.endpoints;
    var DEC_MAP = { give_now: "now", give_brief: "reform", later: "later", skip: "drop" };
    var EXEC_T = { running:{cls:"tag-run",label:"执行中"}, succeeded:{cls:"tag-ok",label:"已完成"}, failed:{cls:"tag-fail",label:"执行失败"}, queued:{cls:"tag-mute",label:"排队中"} };
    var DISP_T = { done:{cls:"tag-ok",label:"已完成"}, deferred:{cls:"tag-later",label:"晚点再说"}, muted:{cls:"tag-mute",label:"不再提醒"}, pending:{cls:"tag-now",label:"待处置"} };
    var jobs = [
      ["page-today", E.cards, function(d){ lastFeed = d; return (d && Array.isArray(d.items)) ? d.items.map(mapFeedItem) : null; }, function(v){ applyFeedCards(v, lastFeed); }],
      ["page-tasks", E.tasks, function(d){ return (d && Array.isArray(d.items)) ? d.items.filter(function(t){ return t.taskType === "plan"; }).map(mapTaskItem) : null; /* 与 feed 同口径：只列 Tomorrow 计划任务，不把旧 fixtures 种子当真任务 */ }, function(v){ S.tasks = v; }],
      ["page-memory", E.facts + "?scope=global", function(d){ if(!(d && d.ok && Array.isArray(d.items))){ return null; } S.tabooFacts = d.items.filter(function(f){ return f.type === "taboo"; }).map(function(f){ return { id: f.factId, text: f.text, version: f.version, scope: f.scope, source: f.source }; }); return d.items.filter(function(f){ return (f.type || "fact") !== "taboo"; }).map(mapFactItem); }, function(v){ S.facts = v; }],
      ["page-memory", E.taboos, function(d){ return Array.isArray(d) ? d.map(function(t){ return { id: t.id, text: t.text, source: t.source, at: t.at ? relLastText(t.at) : "", remote: true }; }) : null; }, function(v){ S.taboos = v; }],
      ["page-relations", E.people, mapRelations, function(v){ S.people = v; }],
      ["page-insight", E.insights, function(d){ var arr = d && (Array.isArray(d) ? d : d.muse); return Array.isArray(arr) ? arr : null; }, function(v){ S.insights = v; }],
      ["page-system", E.layout, function(d){ return (d && typeof d.form === "string" && typeof d.len === "string") ? { form: d.form, len: d.len } : null; }, function(v){ /* 后端 layout 恒为缺省 card/m（个性化未接入）：你选过就不覆盖你的选择，没选过才用后端缺省 */ var chosen = S.layoutChosen || (S.layout && (S.layout.form !== "card" || S.layout.len !== "m")); if(!chosen){ S.layout = v; } }],
    ];
    /* 弱网 P1：同页多 job（记忆 facts+taboos）要等全落地才摘骨架；失败按页聚合；摘骨架前先渲染，避免「数据到、页面没绘」的假空。 */
    var pagePending = {}, pageFailed = {}, pageFailMsg = {}, wanted = {}; (pageIds || []).forEach(function(pid){ wanted[pid] = 1; });
    var renderPage = function(pid){ if(pid === "page-today"){ renderToday(); } else if(pid === "page-tasks"){ renderTasks(); } else if(pid === "page-memory"){ renderFacts(); renderTaboos(); } else if(pid === "page-relations"){ renderRelations(); } else if(pid === "page-insight"){ renderInsights(); } else if(pid === "page-system"){ renderSystem(); } };
    Promise.all(jobs.map(function(j){
      var response = j[1] === E.cards
        ? apiSend("GET", E.cards).then(function(r){ return r.ok || (r.data && r.data.code === "suppression.storage_error") ? r.data : null; })
        : TomorrowAPI.get(j[1]);
      var pg = document.getElementById(j[0]); if(pagePending[j[0]] === undefined){ pagePending[j[0]] = 0; } pagePending[j[0]] += 1;
      if(pg && !pg.dataset.loaded){ pg.classList.add("v4-loading"); } /* 弱网：首次拉取中不显示「没有任务/记忆」这种假空状态 */
      return response.then(function(d){
        var ok = false;
        if(j[1] === E.cards && d && d.code === "suppression.storage_error"){ applyFeedCards([], null); S.judge = null; renderToday(); pageFailMsg[j[0]] = "无法核对屏蔽规则，暂不展示卡片。请稍后刷新。"; }
        else { var v = j[2](d); if(v !== null){ j[3](v); ok = true; } }
        if(!ok){ pageFailed[j[0]] = true; }
        pagePending[j[0]] -= 1;
        if(pagePending[j[0]] <= 0){
          var queued = (mainChainAgain || []).indexOf(j[0]) >= 0; if(queued && !wanted[j[0]]){ return ok; } /* 下一波还排队要这页：先别摘骨架 */
          if(wanted[j[0]]){ renderPage(j[0]); }
          var settled = document.getElementById(j[0]); if(settled){ settled.classList.remove("v4-loading"); settled.dataset.loaded = "1"; }
          mainFallbackMark(j[0], !!pageFailed[j[0]], pageFailMsg[j[0]]);
        }
        return ok;
      });
    })).then(function(){
      save();
      (pageIds || []).forEach(function(pid){ var pg = document.getElementById(pid); if(pg && pg.classList.contains("v4-loading")){ renderPage(pid); pg.classList.remove("v4-loading"); } if(pg){ pg.dataset.loaded = "1"; } });
      done();
    });
  }
  function mainChainOnOpen(pageId, pageElId){
    /* 不在开页时先把失败标记擦掉：上一次已确认「暂时没取到」时，新请求回来之前应继续说实话；
       成功回来后由 fetchMainChain 按页聚合清除。 */
    fetchMainChain([pageElId]);
  }
  /* 接口地址那一行的状态文案：未保存 / 已保存 / 已保存但正回落，三态分开说清 */
  function paintApiBaseState(){
    var st = $("#apiBaseState"); if(!st){ return; }
    if(!S.apiBase){
      st.textContent = "未填接口地址：全景这几块现在读本地数据。填上后端地址保存后，会先读接口、失败自动回落并标注出来。";
    } else if(SYS_FALLBACK){
      st.textContent = "已保存接口地址：" + S.apiBase + "。刚才没读到接口，现在显示的是本地数据（已回落本地数据）；接口恢复后重新打开本页就会换回接口数据。";
    } else {
      st.textContent = "已保存接口地址：" + S.apiBase + "。全景这几块会先读接口，读不到就回落到本地数据并标注出来。";
    }
  }
  function renderSystem(){
    renderCapabilities();
    renderAtlas(); renderPatterns(); renderRisks(); renderLayout(); renderSysTaboos(); renderFeedbackPanel();
    var inp = $("#apiBaseInput");
    if(inp && document.activeElement !== inp){ inp.value = S.apiBase || ""; }
    paintApiBaseState();
    renderFallbackPills();
    fetchSystemRemote();
  }
