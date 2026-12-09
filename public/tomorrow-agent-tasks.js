/* public/tomorrow-agent-tasks.js —— 后台任务结果回到对话（AGENT-ROLES §9）
 *
 * 主控派出去的后台任务跑完后，服务端把结果写成派活那个对话里的一条助手消息。这里负责让正开着的页面看到它：
 *   · 页面可见时轮询 GET /api/tomorrow/agent-tasks（有在跑的 15 秒一次，没有的 60 秒一次；页面隐藏不轮询）；
 *   · 看到某个任务从「排队/进行中」变成结束 → 调页面钩子 window.__tmReloadHistory(对话 id) 重读该对话历史（按消息 id 合并，不重复）；
 *   · 功能没开（enabled:false）/ 本地演示模式（无后端）→ 不再轮询，零请求。
 * 只读，不写本机缓存。public/tomorrow.html 只加了一个 <script> 和一个钩子（行数门不涨）。
 */
(function () {
  'use strict';
  var ACTIVE_MS = 15000, IDLE_MS = 60000;
  var timer = null, stopped = false, first = true, known = {}; // taskId → status（首轮只记账不重读）
  var ACTIVE = { queued: 1, planning: 1, running: 1 }; // pending_user_answer（停下来等他回答）不算在跑：问题已作为一条消息发到对话

  function api() { return window.TomorrowAPI && typeof window.TomorrowAPI.get === 'function' ? window.TomorrowAPI : null; }
  function schedule(ms) {
    if (timer) { clearTimeout(timer); timer = null; }
    if (stopped || document.visibilityState === 'hidden') return;
    timer = setTimeout(poll, ms);
  }
  function poll() {
    timer = null;
    var A = api();
    if (!A || (typeof A.base === 'function' && A.base() === null)) { stopped = true; return; }
    Promise.resolve(A.get('/api/tomorrow/agent-tasks')).then(function (res) {
      if (!res || res.enabled === false || !Array.isArray(res.items)) { if (res && res.enabled === false) stopped = true; else schedule(IDLE_MS); return; }
      var anyActive = false, reload = {};
      res.items.forEach(function (t) {
        if (!t || !t.taskId) return;
        var before = known[t.taskId];
        if (ACTIVE[t.status]) anyActive = true;
        // 看着它跑完的，或两次轮询之间新派又跑完的（首轮之后才出现）都要重读
        else if (t.delivered && (before ? (ACTIVE[before] || before === 'pending_user_answer') : !first)) reload[t.conversationId || 'main'] = 1; // 等回答 3 天被收掉也会发一条
        // 停下来问他（cc 12-09）：问题消息刚写进对话 → 重读，让他看到并直接回答
        if (t.status === 'pending_user_answer' && before !== 'pending_user_answer' && (before || !first)) reload[t.conversationId || 'main'] = 1;
        known[t.taskId] = t.status;
      });
      first = false;
      try { document.dispatchEvent(new CustomEvent('tomorrow:agent-tasks', { detail: res.items })); } catch (e) { /* 老浏览器：只是没有进度条 */ } // v4：对话页显示「在后台查」
      Object.keys(reload).forEach(function (id) {
        try { if (typeof window.__tmReloadHistory === 'function') window.__tmReloadHistory(id); } catch (e) { /* 重读失败不影响下次轮询 */ }
      });
      if (Object.keys(reload).length) { try { document.dispatchEvent(new CustomEvent('tomorrow:data-changed')); } catch (e) { /* 老浏览器 */ } }
      schedule(anyActive || res.items.some(function (t) { return t && t.status === 'pending_user_answer'; }) ? ACTIVE_MS : IDLE_MS); // 等他回答时也勤一点，回答后能尽快接上
    }, function () { schedule(IDLE_MS); });
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { if (timer) { clearTimeout(timer); timer = null; } return; }
    if (!stopped) schedule(500);
  });
  // v4：刚发出一句话，可能派了活 → 几秒后看一眼，进度条不用等 60 秒
  document.addEventListener('submit', function (e) { if (e.target && e.target.id === 'composer' && !stopped) { schedule(6000); } }, true);
  // 聊天里刚派了活：下一轮很快就会出现在列表里，回到页面或下一次轮询即接上；首轮稍等页面初始化完
  schedule(3000);
})();
