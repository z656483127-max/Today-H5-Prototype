/* public/review-card.js —— P1 复盘/统计：「我的」页「本周复盘」卡（2026-12-12，feature/p1-review-stats）。
 *
 * 数据全部来自服务端（口径唯一）：
 *   GET  /api/tomorrow/stats/weekly  → 四指标（任务完成率/习惯打卡率/日程数/记忆新增）+ 7 天热力图
 *                                      + 最近 8 周趋势 + 最近一份周报（stale 标记）
 *   GET  /api/tomorrow/stats/monthly → 同上（自然月 + 最近 6 个月趋势）
 *   POST /api/tomorrow/review        → 从数据生成周报/月报（模型不可用时服务端规则版兜底）
 * 前端不自算完成率/打卡率/热力图/趋势，只渲染服务端数字；数值为 null（分母 0）显示「暂无」而不是 0。
 *
 * 接入方式：public/tomorrow.html 只加一个 <script>（行数门不涨）；卡在运行时插到
 *   #page-mine .profile 之后，锚点不在就不出现（只在「我的」页）。
 * 失败语义：开关关（404）/ 未登录 / 读取失败 → 整卡 hidden，不显示假数据。
 */
(function () {
  'use strict';
  if (typeof document === 'undefined') return;

  var CARD_ID = 'reviewCard';
  var KINDS = { week: '本周', month: '本月' };
  var state = { kind: 'week', loading: false, generating: false, requestSeq: 0 };
  var nodes = null;

  function api() {
    return window.TomorrowAPI && typeof window.TomorrowAPI.get === 'function'
      && typeof window.TomorrowAPI.post === 'function' ? window.TomorrowAPI : null;
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function percent(rate) {
    return rate === null || rate === undefined || !isFinite(rate) ? '暂无' : Math.round(Number(rate) * 100) + '%';
  }

  function buildCard() {
    var card = document.createElement('section');
    card.className = 'card';
    card.id = CARD_ID;
    card.hidden = true;

    var head = el('div');
    head.style.cssText = 'display:flex;align-items:center;gap:8px;justify-content:space-between;flex-wrap:wrap';
    var title = el('div');
    var titleText = el('b', null, '本周复盘');
    var periodText = el('span', 'small', '');
    periodText.style.cssText = 'display:block;margin-top:2px';
    title.appendChild(titleText);
    title.appendChild(periodText);
    var toggle = el('div');
    toggle.style.cssText = 'display:flex;gap:6px';
    var weekBtn = el('button', 'btn btn-quiet', '本周');
    var monthBtn = el('button', 'btn btn-quiet', '本月');
    weekBtn.type = 'button';
    monthBtn.type = 'button';
    weekBtn.setAttribute('data-review-kind', 'week');
    monthBtn.setAttribute('data-review-kind', 'month');
    toggle.appendChild(weekBtn);
    toggle.appendChild(monthBtn);
    head.appendChild(title);
    head.appendChild(toggle);
    card.appendChild(head);

    var tiles = el('div');
    tiles.style.cssText = 'display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:10px';
    var tileNodes = {};
    [
      ['task', '任务完成率'],
      ['habit', '习惯打卡率'],
      ['schedule', '日程'],
      ['memory', '记忆新增'],
    ].forEach(function (item) {
      var tile = el('div', 'card');
      tile.style.cssText = 'padding:10px;margin:0;background:var(--color-surface-2,rgba(0,0,0,.02))';
      var value = el('b', null, '…');
      value.style.cssText = 'font-size:18px;display:block';
      var label = el('span', 'small', item[1]);
      label.style.cssText = 'display:block;margin-top:2px';
      var sub = el('span', 'small', '');
      sub.style.cssText = 'display:block;margin-top:2px;opacity:.75';
      tile.appendChild(value);
      tile.appendChild(label);
      tile.appendChild(sub);
      tiles.appendChild(tile);
      tileNodes[item[0]] = { value: value, sub: sub };
    });
    card.appendChild(tiles);

    var heat = el('div');
    heat.style.cssText = 'margin-top:12px';
    var heatTitle = el('div', 'small', '每天');
    heatTitle.style.cssText = 'margin-bottom:4px';
    var heatGrid = el('div');
    heatGrid.style.cssText = 'display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px';
    heatGrid.setAttribute('role', 'img');
    heatGrid.setAttribute('aria-label', '本期每天的活动热力图');
    heat.appendChild(heatTitle);
    heat.appendChild(heatGrid);
    card.appendChild(heat);

    var trend = el('div');
    trend.style.cssText = 'margin-top:12px';
    var trendTitle = el('div', 'small', '趋势');
    trendTitle.style.cssText = 'margin-bottom:4px';
    var trendRows = el('div');
    trendRows.style.cssText = 'display:flex;flex-direction:column;gap:3px';
    trend.appendChild(trendTitle);
    trend.appendChild(trendRows);
    card.appendChild(trend);

    var report = el('div');
    report.style.cssText = 'margin-top:12px';
    var reportHead = el('div');
    reportHead.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px';
    var reportTitle = el('div', 'small', '复盘正文');
    var regen = el('button', 'btn btn-quiet', '重新生成');
    regen.type = 'button';
    regen.setAttribute('data-review-regen', '1');
    reportHead.appendChild(reportTitle);
    reportHead.appendChild(regen);
    var reportBody = el('pre', 'small');
    reportBody.style.cssText = 'white-space:pre-wrap;word-break:break-word;margin:6px 0 0;font-family:inherit;line-height:1.6';
    var reportNote = el('div', 'small', '');
    reportNote.style.cssText = 'margin-top:4px;opacity:.75';
    report.appendChild(reportHead);
    report.appendChild(reportBody);
    report.appendChild(reportNote);
    card.appendChild(report);

    var foot = el('div');
    foot.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap';
    var footNote = el('span', 'small', '数据只来自你自己的记录；周报没生成出来会显示规则版，不编数字。');
    var monthHint = el('button', 'btn btn-quiet', '写月报');
    monthHint.type = 'button';
    monthHint.setAttribute('data-review-month', '1');
    foot.appendChild(footNote);
    foot.appendChild(monthHint);
    card.appendChild(foot);

    (function bind() {
      weekBtn.addEventListener('click', function () { if (state.kind !== 'week') load('week'); });
      monthBtn.addEventListener('click', function () { if (state.kind !== 'month') load('month'); });
      regen.addEventListener('click', function () { if (!state.generating) generate(true); });
      monthHint.addEventListener('click', function () { if (state.kind !== 'month') load('month'); });
    })();

    nodes = {
      card: card,
      title: titleText,
      period: periodText,
      weekBtn: weekBtn,
      monthBtn: monthBtn,
      tiles: tileNodes,
      heatGrid: heatGrid,
      trendRows: trendRows,
      reportBody: reportBody,
      reportNote: reportNote,
      regen: regen,
      monthHint: monthHint,
      footNote: footNote,
    };
    return card;
  }

  function renderToggle() {
    if (!nodes) return;
    nodes.weekBtn.classList.toggle('on', state.kind === 'week');
    nodes.weekBtn.setAttribute('aria-pressed', state.kind === 'week' ? 'true' : 'false');
    nodes.monthBtn.classList.toggle('on', state.kind === 'month');
    nodes.monthBtn.setAttribute('aria-pressed', state.kind === 'month' ? 'true' : 'false');
    nodes.regen.textContent = '重新生成' + KINDS[state.kind] + '复盘';
    nodes.monthHint.hidden = state.kind === 'month';
  }

  function renderStats(data) {
    if (!nodes || !data || !data.scorecard) return;
    var sc = data.scorecard;
    var task = sc.taskCompletion || {};
    var habit = sc.habitCheckin || {};
    var schedule = sc.scheduleCount || {};
    var memory = sc.memoryAdded || {};
    nodes.title.textContent = KINDS[data.kind] + '复盘';
    nodes.period.textContent = (data.period && data.period.label) || '';
    nodes.tiles.task.value.textContent = percent(task.rate);
    nodes.tiles.task.sub.textContent = '完成 ' + (task.done || 0) + ' / 涉及 ' + (task.total || 0);
    if (habit.available === false) {
      nodes.tiles.habit.value.textContent = '未接入';
      nodes.tiles.habit.sub.textContent = '习惯功能还没开';
    } else {
      nodes.tiles.habit.value.textContent = percent(habit.rate);
      nodes.tiles.habit.sub.textContent = '打卡 ' + (habit.checked || 0) + ' / 应打 ' + (habit.expected || 0);
    }
    nodes.tiles.schedule.value.textContent = String(schedule.count || 0) + ' 条';
    nodes.tiles.schedule.sub.textContent = '';
    nodes.tiles.memory.value.textContent = String(memory.count || 0) + ' 条';
    nodes.tiles.memory.sub.textContent = '';
    renderHeatmap(data.heatmap || []);
    renderTrend(data.trend || []);
  }

  var LEVEL_COLORS = ['rgba(0,0,0,.05)', 'rgba(255,138,61,.18)', 'rgba(255,138,61,.38)', 'rgba(255,138,61,.62)', 'rgba(255,138,61,.88)'];

  function renderHeatmap(rows) {
    var grid = nodes.heatGrid;
    grid.textContent = '';
    rows.forEach(function (row) {
      var cell = el('div');
      var level = Number(row.level) || 0;
      cell.style.cssText = 'height:18px;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:9px;' +
        'background:' + (LEVEL_COLORS[level] || LEVEL_COLORS[0]);
      cell.setAttribute('title', row.day + '：完成 ' + row.tasksDone + ' · 打卡 ' + row.checkins
        + ' · 日程 ' + row.scheduleCount + ' · 记忆 ' + row.memoriesAdded);
      cell.setAttribute('aria-label', cell.getAttribute('title'));
      cell.textContent = String(Number(row.day.slice(8, 10)));
      grid.appendChild(cell);
    });
  }

  function renderTrend(rows) {
    var box = nodes.trendRows;
    box.textContent = '';
    rows.forEach(function (row) {
      var line = el('div');
      line.style.cssText = 'display:flex;align-items:center;gap:6px';
      var label = el('span', 'small', row.label ? row.label.slice(0, 10) : '');
      label.style.cssText = 'min-width:78px;opacity:' + (row.current ? '1' : '.7');
      var bar = el('div');
      bar.style.cssText = 'flex:1;height:8px;border-radius:999px;background:rgba(0,0,0,.06);overflow:hidden';
      var fill = el('div');
      var rate = Number(row.taskRate);
      var width = isFinite(rate) && rate !== null ? Math.round(Math.max(0, Math.min(1, rate)) * 100) : 0;
      fill.style.cssText = 'height:100%;width:' + width + '%;background:var(--color-accent,#ff8a3d);opacity:' + (row.current ? '1' : '.55');
      bar.appendChild(fill);
      var value = el('span', 'small', row.taskRate === null || row.taskRate === undefined ? '暂无' : Math.round(row.taskRate * 100) + '%');
      value.style.cssText = 'min-width:36px;text-align:right';
      line.appendChild(label);
      line.appendChild(bar);
      line.appendChild(value);
      box.appendChild(line);
    });
  }

  /* 复盘正文可能是 Markdown：转成纯文本再显示，不把 ## / - / ** 露给用户（仍用 textContent，无注入面） */
  function plainReportText(text) {
    return String(text || '')
      .replace(/\r\n?/g, '\n')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '• ')
      .replace(/^\s*>\s?/gm, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function renderReport(report) {
    if (!nodes) return;
    if (!report || !report.text) {
      nodes.reportBody.textContent = '';
      nodes.reportNote.textContent = '正在根据你的数据写复盘…';
      return;
    }
    nodes.reportBody.textContent = plainReportText(report.text);
    var via = report.source === 'model' ? '模型生成' : '规则生成';
    nodes.reportNote.textContent = via + (report.generatedAt ? ' · ' + String(report.generatedAt).slice(0, 16).replace('T', ' ') : '')
      + (report.stale ? ' · 数据已更新，正在重写' : '');
  }

  function setLoading(text) {
    if (!nodes) return;
    nodes.footNote.textContent = text;
  }

  function generate(force) {
    if (!nodes || state.generating) return Promise.resolve(false);
    var A = api();
    if (!A) return Promise.resolve(false);
    state.generating = true;
    setLoading('正在根据数据写' + KINDS[state.kind] + '复盘…');
    return Promise.resolve(A.post('/api/tomorrow/review', { kind: state.kind, force: force === true }))
      .then(function (res) {
        state.generating = false;
        if (res && res.report) {
          renderReport(res.report);
          setLoading('数据只来自你自己的记录；周报没生成出来会显示规则版，不编数字。');
          return true;
        }
        setLoading('这次没生成成功，统计数字仍是真的；稍后点「重新生成」再试。');
        return false;
      })
      .catch(function () {
        state.generating = false;
        setLoading('这次没生成成功，统计数字仍是真的；稍后点「重新生成」再试。');
        return false;
      });
  }

  function load(kind) {
    var A = api();
    if (!A) return Promise.resolve(false);
    var seq = ++state.requestSeq;
    state.kind = kind;
    renderToggle();
    setLoading('正在读你的记录…');
    return Promise.resolve(A.get('/api/tomorrow/stats/' + (kind === 'month' ? 'monthly' : 'weekly')))
      .then(function (data) {
        if (seq !== state.requestSeq) return false;
        if (!data || data.object !== 'tomorrow-review-stats') {
          // 开关关（404）/ 未登录 / 读取失败：整卡隐藏，不显示假数据
          nodes.card.hidden = true;
          return false;
        }
        renderStats(data);
        nodes.card.hidden = false;
        if (data.report && !data.report.stale) {
          renderReport(data.report);
          setLoading('数据只来自你自己的记录；周报没生成出来会显示规则版，不编数字。');
          return true;
        }
        renderReport(data.report);
        return generate(false);
      })
      .catch(function () {
        if (seq === state.requestSeq) nodes.card.hidden = true;
        return false;
      });
  }

  function mount() {
    if (document.getElementById(CARD_ID)) return;
    var profile = document.querySelector('#page-mine .profile');
    if (!profile || !profile.parentNode) return;
    var card = buildCard();
    profile.parentNode.insertBefore(card, profile.nextSibling);
    renderToggle();
    if (!api()) { card.hidden = true; return; }
    var initialRead = load('week');
    initialRead.finally(function () { initialRead = null; });
    /* R7.1/D9：本周复盘「记忆新增」= 实际。卡片原来只在页面启动时 load 一次；
       用户在记忆页/对话里新记事实后再进「我的」，数字还是启动时的旧值（U2 曾显示 0，而实际已有 2 条）。
       进入「我的」时重新读一次同一 stats 接口；不缓存、不编造。 */
    try {
      var minePage = document.getElementById('page-mine');
      var wasActive = !!(minePage && minePage.classList && minePage.classList.contains('active'));
      if (minePage && typeof MutationObserver !== 'undefined') {
        new MutationObserver(function () {
          var now = !!(minePage.classList && minePage.classList.contains('active'));
          if (now && !wasActive) { wasActive = true; load(state.kind); }
          else if (!now) { wasActive = false; }
        }).observe(minePage, { attributes: true, attributeFilter: ['class'] });
      }
      /* 记忆写入/纠错后（任意 refreshMain）也可手动触发重读（即使当前在「我的」页）。 */
      window.__reviewCardReload = function (opening) { return (opening === true && initialRead) || load(state.kind); };
    } catch (e) { /* 观察失败不影响首屏 */ }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
