import { ADMIN_PAGE_HEADERS, adminPageGuard, adminShell } from '../view.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// B3B 内测运行态页（只读）：服务端渲染壳 + 内联 JS 并发拉取
//   GET /api/health?detail=1
//   GET /api/admin/runs?limit=12
//   GET /api/admin/billing（可选；失败只影响本区块）
// 真实字段形状（2026-12-15 本地 3803 实测）：
//   health: { version, flags, storage, scheduling, loops:[{name,label,gate,status,ageMinutes,lastRunAt,lastOk,lastOkAt,consecutiveFailures,runs,note}],
//             scheduler:{started,stopped,tickMs,startedAt,updatedAt,loops:[{name,everyMs,nextDueAt,lastRunAt,runs,errors,running,busy}]},
//             alerts:{updatedAt,cap,count,webhookConfigured,items:[{id,at,name,status,message,ageMin,staleAfterMin}]},
//             storeParity:{<domain>:{reads,writes,mismatches,last}}, work:{...}, loop:{warnTotal,hardStopTotal,warns,hardStops,fallbacks,lastAt} }
//   runs: { ok:true, items:[{actor,runId,surface,startedAt,updatedAt,ok,fail,costYuan,ms,stepCount}] }
//   billing: { ok:true, records:[{recordId,owner,requestId,dimension,state,units,actualUnits,periodStart,periodEnd}], truncated }
// 全部数据用 DOM API + textContent 渲染，不拼接 HTML 字符串；缺失字段显示「—」，不抛错。

const OPS_SCRIPT = `
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var WORK_LABELS = {
    events: '事件', eventsDue: '到期事件', routines: '例程', routinesDue: '到期例程',
    artifacts: '产物', reminderDeliveries: '提醒投递', reminderDeliveryFailures: '提醒投递失败',
    modelErrors: '模型错误', pendingExtraction: '待抽取'
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function isBlank(value) {
    return value === null || value === undefined || value === '';
  }
  function dash(value) {
    return isBlank(value) ? '—' : String(value);
  }
  function setValue(id, text) {
    var node = $(id);
    if (node) node.textContent = dash(text);
  }
  function setNote(id, text) {
    var node = $(id);
    if (node) node.textContent = isBlank(text) ? '' : String(text);
  }
  function isDigits(text) {
    if (!text) return false;
    for (var i = 0; i < text.length; i += 1) {
      var c = text.charAt(i);
      if (c < '0' || c > '9') return false;
    }
    return true;
  }
  function fmtTime(value) {
    if (isBlank(value)) return '—';
    var raw = String(value);
    if (isDigits(raw)) {
      var numeric = new Date(Number(raw));
      if (!Number.isNaN(numeric.getTime())) return numeric.toLocaleString();
    }
    var date = new Date(raw);
    return Number.isNaN(date.getTime()) ? raw : date.toLocaleString();
  }
  function fmtAge(minutes) {
    if (isBlank(minutes)) return '—';
    var m = Number(minutes);
    if (!Number.isFinite(m)) return String(minutes);
    if (m < 60) return m + ' 分钟';
    if (m < 1440) return Math.round(m / 60) + ' 小时';
    return Math.round(m / 1440) + ' 天';
  }
  function trimZero(text) {
    return text.length > 2 && text.slice(-2) === '.0' ? text.slice(0, -2) : text;
  }
  function fmtEvery(ms) {
    if (isBlank(ms)) return '—';
    var n = Number(ms);
    if (!Number.isFinite(n)) return String(ms);
    var human;
    if (n < 1000) human = n + ' ms';
    else if (n < 60000) human = trimZero((n / 1000).toFixed(1)) + ' 秒';
    else if (n < 3600000) human = trimZero((n / 60000).toFixed(1)) + ' 分钟';
    else human = trimZero((n / 3600000).toFixed(1)) + ' 小时';
    return human + '（' + n + 'ms）';
  }
  function statusKind(status) {
    var s = String(isBlank(status) ? '' : status).toLowerCase();
    if (s === 'ok' || s === 'succeeded' || s === 'success' || s === 'active' || s === 'confirmed' || s === 'started' || s === 'running') return 'ok';
    if (s === 'stale' || s === 'warn' || s === 'warning' || s === 'unknown' || s === 'pending' || s === 'dispatching' || s === 'degraded') return 'warn';
    if (s === 'error' || s === 'fail' || s === 'failed' || s === 'failing' || s === 'stopped' || s === 'down' || s === 'never') return 'bad';
    return 'neutral';
  }
  function badge(text, kind) {
    var cls = 'badge-muted';
    if (kind === 'ok') cls = 'badge-active';
    else if (kind === 'warn') cls = 'badge-warn';
    else if (kind === 'bad') cls = 'badge-suspended';
    return el('span', 'badge ' + cls, dash(text));
  }
  function statusBadge(status) {
    return badge(status, statusKind(status));
  }
  function sectionError(hostId, message) {
    var host = $(hostId);
    if (!host) return;
    host.replaceChildren();
    var box = el('div', 'admin-banner error');
    box.appendChild(el('b', '', '加载失败：'));
    box.appendChild(document.createTextNode(dash(message)));
    host.appendChild(box);
  }

  async function fetchJson(url) {
    var res;
    try {
      res = await fetch(url, { credentials: 'same-origin' });
    } catch (err) {
      return { ok: false, message: '网络异常，无法连接服务' };
    }
    var data = null;
    try { data = await res.json(); } catch (err) { data = null; }
    if (res.status === 401) return { ok: false, status: 401, message: '登录已过期（401），请重新登录' };
    if (res.status === 403) return { ok: false, status: 403, message: '没有权限（403），需要管理员权限' };
    if (!res.ok) {
      var msg = data && (data.message || data.error) ? String(data.message || data.error) : '';
      return { ok: false, status: res.status, message: msg || ('HTTP ' + res.status) };
    }
    if (!data || typeof data !== 'object') return { ok: false, message: '响应格式异常' };
    return { ok: true, status: res.status, data: data };
  }

  function renderLoops(loops) {
    var host = $('loops');
    if (!host) return;
    host.replaceChildren();
    if (!Array.isArray(loops) || !loops.length) {
      host.appendChild(el('p', 'admin-muted', '暂无回路数据'));
      return;
    }
    var ul = el('ul', 'ops-list');
    for (var i = 0; i < loops.length; i += 1) {
      var loop = loops[i];
      if (!loop || typeof loop !== 'object') continue;
      var li = el('li');
      li.appendChild(statusBadge(loop.status));
      var main = el('div', 'ops-main');
      main.appendChild(el('b', '', dash(loop.label || loop.name)));
      if (loop.name && loop.label) main.appendChild(el('span', 'admin-muted', ' ' + String(loop.name)));
      if (!isBlank(loop.note)) main.appendChild(el('div', 'admin-muted', '备注：' + String(loop.note)));
      li.appendChild(main);
      var parts = [];
      if (!isBlank(loop.lastRunAt)) parts.push('最近运行 ' + fmtTime(loop.lastRunAt));
      if (!isBlank(loop.ageMinutes)) parts.push('距今 ' + fmtAge(loop.ageMinutes));
      if (!isBlank(loop.lastOkAt)) parts.push('最近成功 ' + fmtTime(loop.lastOkAt));
      if (!isBlank(loop.lastOk)) parts.push('上次结果 ' + (loop.lastOk ? '成功' : '失败'));
      if (!isBlank(loop.consecutiveFailures)) parts.push('连败 ' + String(loop.consecutiveFailures));
      if (!isBlank(loop.runs)) parts.push('runs ' + String(loop.runs));
      if (!isBlank(loop.gate)) parts.push('gate ' + String(loop.gate));
      li.appendChild(el('span', 'ops-meta', parts.join(' · ')));
      ul.appendChild(li);
    }
    host.appendChild(ul);
  }

  function renderScheduler(scheduler) {
    var host = $('scheduler');
    if (!host) return;
    host.replaceChildren();
    if (!scheduler || typeof scheduler !== 'object') {
      host.appendChild(el('p', 'admin-muted', '暂无调度器数据'));
      return;
    }
    var stateText = scheduler.started === true ? '运行中（started=true）' : (scheduler.stopped === true ? '已停止（stopped=true）' : '—');
    var stateKind = scheduler.started === true && scheduler.stopped !== true ? 'ok' : (scheduler.stopped === true ? 'bad' : 'neutral');
    var kv = el('dl', 'ops-kv');
    function addKv(label, node) {
      var wrap = el('div');
      wrap.appendChild(el('dt', '', label));
      var dd = el('dd');
      dd.appendChild(node);
      wrap.appendChild(dd);
      kv.appendChild(wrap);
    }
    addKv('状态', badge(stateText, stateKind));
    addKv('tick', el('span', 'mono', fmtEvery(scheduler.tickMs)));
    addKv('启动时间', el('span', '', fmtTime(scheduler.startedAt)));
    addKv('更新时间', el('span', '', fmtTime(scheduler.updatedAt)));
    var schedLoops = Array.isArray(scheduler.loops) ? scheduler.loops : [];
    addKv('到期表条目', el('span', '', String(schedLoops.length) + ' 项'));
    host.appendChild(kv);
    if (!schedLoops.length) {
      host.appendChild(el('p', 'admin-muted', '暂无到期表条目'));
      return;
    }
    var ul = el('ul', 'ops-list');
    ul.style.marginTop = '0.75rem';
    for (var i = 0; i < schedLoops.length; i += 1) {
      var item = schedLoops[i];
      if (!item || typeof item !== 'object') continue;
      var li = el('li');
      var runState = item.running === true ? '运行中' : ((Number(item.errors) || 0) > 0 ? '有错误' : '空闲');
      var runKind = item.running === true ? 'ok' : ((Number(item.errors) || 0) > 0 ? 'bad' : 'neutral');
      li.appendChild(badge(runState, runKind));
      var main = el('div', 'ops-main');
      main.appendChild(el('b', '', dash(item.name)));
      li.appendChild(main);
      var parts = [];
      parts.push('每 ' + fmtEvery(item.everyMs));
      if (!isBlank(item.nextDueAt)) parts.push('下次 ' + fmtTime(item.nextDueAt));
      if (!isBlank(item.lastRunAt)) parts.push('上次 ' + fmtTime(item.lastRunAt));
      parts.push('runs ' + dash(item.runs));
      parts.push('errors ' + dash(item.errors));
      if (!isBlank(item.busy)) parts.push('busy=' + String(item.busy));
      li.appendChild(el('span', 'ops-meta', parts.join(' · ')));
      ul.appendChild(li);
    }
    host.appendChild(ul);
  }

  function renderAlerts(alerts) {
    var host = $('alerts');
    var summary = $('alerts-summary');
    if (!host) return;
    host.replaceChildren();
    if (!alerts || typeof alerts !== 'object') {
      if (summary) summary.textContent = '';
      host.appendChild(el('p', 'admin-muted', '暂无告警数据'));
      return;
    }
    var items = Array.isArray(alerts.items) ? alerts.items : [];
    var total = !isBlank(alerts.count) ? alerts.count : items.length;
    if (summary) {
      var sumParts = ['共 ' + dash(total) + ' 条', '展示最近 ' + Math.min(items.length, 10) + ' 条', 'Webhook ' + (alerts.webhookConfigured === true ? '已配置' : '未配置')];
      if (!isBlank(alerts.updatedAt)) sumParts.push('更新 ' + fmtTime(alerts.updatedAt));
      summary.textContent = sumParts.join(' · ');
    }
    if (!items.length) {
      host.appendChild(el('p', 'admin-muted', '暂无告警记录'));
      return;
    }
    var shown = items.slice(0, 10);
    var wrap = el('div', 'table-wrap');
    var table = el('table', 'admin-table');
    var thead = el('thead');
    var headRow = el('tr');
    var heads = ['时间', '状态', '回路', '消息'];
    for (var h = 0; h < heads.length; h += 1) headRow.appendChild(el('th', '', heads[h]));
    thead.appendChild(headRow);
    table.appendChild(thead);
    var tbody = el('tbody');
    for (var i = 0; i < shown.length; i += 1) {
      var item = shown[i];
      if (!item || typeof item !== 'object') continue;
      var tr = el('tr');
      tr.appendChild(el('td', '', fmtTime(item.at)));
      var tdStatus = el('td');
      tdStatus.appendChild(statusBadge(item.status));
      tr.appendChild(tdStatus);
      tr.appendChild(el('td', '', dash(item.name)));
      tr.appendChild(el('td', '', dash(item.message)));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    host.appendChild(wrap);
    if (items.length > 10) {
      host.appendChild(el('p', 'admin-muted', '仅显示最近 10 条（接口返回 ' + items.length + ' 条，总告警计数 ' + dash(total) + '）。'));
    }
  }

  function renderStoreParity(parity) {
    var host = $('store-parity');
    if (!host) return;
    host.replaceChildren();
    if (!parity || typeof parity !== 'object') {
      host.appendChild(el('p', 'admin-muted', '暂无对账数据'));
      return;
    }
    var domains = Object.keys(parity);
    if (!domains.length) {
      host.appendChild(el('p', 'admin-muted', '暂无对账数据'));
      return;
    }
    var wrap = el('div', 'table-wrap');
    var table = el('table', 'admin-table');
    var thead = el('thead');
    var headRow = el('tr');
    var heads = ['域', '读取', '写入', '差异（mismatches）', '最近差异'];
    for (var h = 0; h < heads.length; h += 1) headRow.appendChild(el('th', '', heads[h]));
    thead.appendChild(headRow);
    table.appendChild(thead);
    var tbody = el('tbody');
    var totalMismatch = 0;
    for (var i = 0; i < domains.length; i += 1) {
      var domain = domains[i];
      var stats = parity[domain] && typeof parity[domain] === 'object' ? parity[domain] : {};
      var mismatch = Number(stats.mismatches) || 0;
      totalMismatch += mismatch;
      var tr = el('tr');
      tr.appendChild(el('td', '', domain));
      tr.appendChild(el('td', '', dash(stats.reads)));
      tr.appendChild(el('td', '', dash(stats.writes)));
      var tdMismatch = el('td');
      tdMismatch.appendChild(badge(String(mismatch), mismatch > 0 ? 'bad' : 'ok'));
      tr.appendChild(tdMismatch);
      var last = stats.last;
      var lastText = '—';
      if (last && typeof last === 'object') {
        var lp = [];
        if (!isBlank(last.op)) lp.push(String(last.op));
        if (!isBlank(last.at)) lp.push(fmtTime(last.at));
        lastText = lp.length ? lp.join(' · ') : '有差异记录';
      } else if (!isBlank(last)) {
        lastText = String(last);
      }
      tr.appendChild(el('td', '', lastText));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    host.appendChild(wrap);
    setValue('stat-parity', String(totalMismatch));
    setNote('stat-parity-note', domains.length + ' 个域 · ' + (totalMismatch > 0 ? '存在差异，请排查' : '无差异'));
  }

  function mapText(map) {
    if (!map || typeof map !== 'object') return '—';
    var keys = Object.keys(map);
    if (!keys.length) return '—';
    var out = [];
    for (var i = 0; i < keys.length; i += 1) {
      var value = map[keys[i]];
      var text = typeof value === 'object' && value !== null ? String(JSON.stringify(value)).slice(0, 60) : String(value);
      out.push(keys[i] + '=' + text);
    }
    return out.join('，');
  }

  function renderWorkLoop(work, loop) {
    var host = $('work-loop');
    if (!host) return;
    host.replaceChildren();
    var hasWork = work && typeof work === 'object' && Object.keys(work).length > 0;
    var hasLoop = loop && typeof loop === 'object' && Object.keys(loop).length > 0;
    if (!hasWork && !hasLoop) {
      host.appendChild(el('p', 'admin-muted', '暂无工作域/工具循环数据'));
      return;
    }
    if (hasWork) {
      var workTitle = el('h3', 'admin-muted', '工作域（work）');
      workTitle.style.margin = '0 0 0.5rem';
      host.appendChild(workTitle);
      var kv = el('dl', 'ops-kv');
      var workKeys = Object.keys(work);
      for (var i = 0; i < workKeys.length; i += 1) {
        var key = workKeys[i];
        var wrap = el('div');
        wrap.appendChild(el('dt', '', WORK_LABELS[key] || key));
        var dd = el('dd');
        var value = work[key];
        dd.textContent = typeof value === 'object' && value !== null ? String(JSON.stringify(value)).slice(0, 120) : dash(value);
        wrap.appendChild(dd);
        kv.appendChild(wrap);
      }
      host.appendChild(kv);
    }
    if (hasLoop) {
      var loopTitle = el('h3', 'admin-muted', '工具循环（loop）');
      loopTitle.style.margin = hasWork ? '0.9rem 0 0.5rem' : '0 0 0.5rem';
      host.appendChild(loopTitle);
      var kv2 = el('dl', 'ops-kv');
      function addLoopKv(label, value) {
        var wrap = el('div');
        wrap.appendChild(el('dt', '', label));
        var dd = el('dd');
        dd.textContent = dash(value);
        wrap.appendChild(dd);
        kv2.appendChild(wrap);
      }
      addLoopKv('工具轮告警（warnTotal）', loop.warnTotal);
      addLoopKv('工具轮硬停（hardStopTotal）', loop.hardStopTotal);
      addLoopKv('最近发生（lastAt）', fmtTime(loop.lastAt));
      addLoopKv('降级 fallbacks', mapText(loop.fallbacks));
      addLoopKv('告警分布 warns', mapText(loop.warns));
      addLoopKv('硬停分布 hardStops', mapText(loop.hardStops));
      host.appendChild(kv2);
    }
  }

  function renderRuns(runsData) {
    var host = $('runs');
    var summary = $('runs-summary');
    if (!host) return;
    host.replaceChildren();
    var items = runsData && Array.isArray(runsData.items) ? runsData.items : [];
    if (summary) summary.textContent = '最近 ' + items.length + ' 条';
    if (!items.length) {
      host.appendChild(el('p', 'admin-muted', '暂无运行记录'));
      return;
    }
    var wrap = el('div', 'table-wrap');
    var table = el('table', 'admin-table');
    var thead = el('thead');
    var headRow = el('tr');
    var heads = ['开始时间', 'surface', '状态', 'actor', '耗时', '步骤', 'runId'];
    for (var h = 0; h < heads.length; h += 1) headRow.appendChild(el('th', '', heads[h]));
    thead.appendChild(headRow);
    table.appendChild(thead);
    var tbody = el('tbody');
    for (var i = 0; i < items.length; i += 1) {
      var run = items[i];
      if (!run || typeof run !== 'object') continue;
      var tr = el('tr');
      tr.appendChild(el('td', '', fmtTime(run.startedAt)));
      tr.appendChild(el('td', '', dash(run.surface)));
      var okCount = Number(run.ok) || 0;
      var failCount = Number(run.fail) || 0;
      var stateText = '—';
      var stateKind = 'neutral';
      if (failCount > 0) { stateText = '含失败'; stateKind = 'bad'; }
      else if (okCount > 0) { stateText = '成功'; stateKind = 'ok'; }
      var tdState = el('td');
      tdState.appendChild(badge(stateText, stateKind));
      tdState.appendChild(el('div', 'admin-muted', 'ok ' + dash(run.ok) + ' / fail ' + dash(run.fail)));
      tr.appendChild(tdState);
      tr.appendChild(el('td', '', dash(run.actor)));
      var durationParts = [];
      if (!isBlank(run.ms)) durationParts.push(dash(run.ms) + ' ms');
      if (!isBlank(run.costYuan)) durationParts.push('¥' + String(run.costYuan));
      tr.appendChild(el('td', '', durationParts.length ? durationParts.join(' · ') : '—'));
      tr.appendChild(el('td', '', dash(run.stepCount)));
      var tdId = el('td');
      tdId.appendChild(el('span', 'mono', dash(run.runId)));
      tr.appendChild(tdId);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    host.appendChild(wrap);
  }

  function renderBilling(billingData) {
    var host = $('billing');
    if (!host) return;
    host.replaceChildren();
    var records = billingData && Array.isArray(billingData.records) ? billingData.records : [];
    var truncated = billingData && billingData.truncated === true;
    setValue('stat-billing', String(records.length));
    setNote('stat-billing-note', records.length ? (truncated ? '超过 100 条，仅返回前 100 条' : 'unknown 状态待核对') : '无待核对记录');
    if (!records.length) {
      host.appendChild(el('p', 'admin-muted', '暂无待核对计费记录（billing 返回 records=[]）。'));
      return;
    }
    host.appendChild(el('p', 'admin-muted', '待核对计费记录（unknown 状态）：' + records.length + ' 条' + (truncated ? '（已截断，仅返回前 100 条）' : '') + '。此处只读展示。'));
    var wrap = el('div', 'table-wrap');
    var table = el('table', 'admin-table');
    var thead = el('thead');
    var headRow = el('tr');
    var heads = ['记录', '账号', '维度', '状态', 'units', '周期'];
    for (var h = 0; h < heads.length; h += 1) headRow.appendChild(el('th', '', heads[h]));
    thead.appendChild(headRow);
    table.appendChild(thead);
    var tbody = el('tbody');
    var shown = records.slice(0, 20);
    for (var i = 0; i < shown.length; i += 1) {
      var rec = shown[i];
      if (!rec || typeof rec !== 'object') continue;
      var tr = el('tr');
      var tdId = el('td');
      tdId.appendChild(el('span', 'mono', dash(rec.recordId)));
      tr.appendChild(tdId);
      tr.appendChild(el('td', '', dash(rec.owner)));
      tr.appendChild(el('td', '', dash(rec.dimension)));
      var tdState = el('td');
      tdState.appendChild(statusBadge(rec.state));
      tr.appendChild(tdState);
      var unitsText = dash(rec.units) + (isBlank(rec.actualUnits) ? '' : ' / 实际 ' + String(rec.actualUnits));
      tr.appendChild(el('td', '', unitsText));
      var periodText = (isBlank(rec.periodStart) ? '—' : fmtTime(rec.periodStart)) + ' ~ ' + (isBlank(rec.periodEnd) ? '—' : fmtTime(rec.periodEnd));
      tr.appendChild(el('td', '', periodText));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    host.appendChild(wrap);
    if (records.length > 20) {
      host.appendChild(el('p', 'admin-muted', '仅显示前 20 条，共 ' + records.length + ' 条。'));
    }
  }

  function clearSections(message) {
    var ids = ['loops', 'scheduler', 'alerts', 'store-parity', 'work-loop'];
    for (var i = 0; i < ids.length; i += 1) sectionError(ids[i], message);
    setValue('stat-version', '—'); setNote('stat-version-note', '');
    setValue('stat-loops', '—'); setNote('stat-loops-note', '');
    setValue('stat-alerts', '—'); setNote('stat-alerts-note', '');
    setValue('stat-parity', '—'); setNote('stat-parity-note', '');
    setValue('stat-scheduler', '—'); setNote('stat-scheduler-note', '');
    var summary = $('alerts-summary');
    if (summary) summary.textContent = '';
  }

  function renderErrorBanner(errors, showLogin) {
    var host = $('ops-error');
    if (!host) return;
    host.replaceChildren();
    if (!errors.length) {
      host.classList.remove('error');
      return;
    }
    host.classList.add('error');
    host.appendChild(el('b', '', '部分数据加载失败：'));
    var ul = el('ul', 'plain');
    for (var i = 0; i < errors.length; i += 1) ul.appendChild(el('li', '', errors[i]));
    host.appendChild(ul);
    if (showLogin) {
      var link = el('a', '', '重新登录');
      link.href = '/login?next=/admin/ops';
      host.appendChild(link);
    }
  }

  function renderHealth(health) {
    var h = health && typeof health === 'object' ? health : {};
    setValue('stat-version', h.version);
    var flagCount = h.flags && typeof h.flags === 'object' ? Object.keys(h.flags).length : 0;
    var backend = h.storage && typeof h.storage === 'object' ? h.storage.backend : null;
    var notes = [];
    if (!isBlank(backend)) notes.push('存储 ' + String(backend));
    if (h.scheduling && typeof h.scheduling === 'object') notes.push('调度开关 ' + (h.scheduling.schedulerEnabled === true ? '开' : '关'));
    if (flagCount) notes.push('flags ' + flagCount + ' 项');
    setNote('stat-version-note', notes.join(' · '));

    var loops = Array.isArray(h.loops) ? h.loops : [];
    var abnormal = 0;
    for (var i = 0; i < loops.length; i += 1) {
      var loopItem = loops[i];
      if (loopItem && !isBlank(loopItem.status) && String(loopItem.status) !== 'ok') abnormal += 1;
    }
    if (!Array.isArray(h.loops)) {
      setValue('stat-loops', '—');
      setNote('stat-loops-note', '');
    } else {
      setValue('stat-loops', (loops.length - abnormal) + ' / ' + loops.length);
      setNote('stat-loops-note', abnormal > 0 ? ('异常/过期 ' + abnormal + ' 条') : (loops.length ? '全部正常' : '暂无回路'));
    }
    renderLoops(h.loops);
    renderScheduler(h.scheduler);

    var alerts = h.alerts && typeof h.alerts === 'object' ? h.alerts : null;
    if (alerts) {
      var alertItems = Array.isArray(alerts.items) ? alerts.items : [];
      var alertTotal = !isBlank(alerts.count) ? alerts.count : alertItems.length;
      setValue('stat-alerts', alertTotal);
      setNote('stat-alerts-note', '最近 ' + alertItems.length + ' 条 · Webhook ' + (alerts.webhookConfigured === true ? '已配置' : '未配置'));
    } else {
      setValue('stat-alerts', '—');
      setNote('stat-alerts-note', '');
    }
    renderAlerts(h.alerts);

    if (h.storeParity && typeof h.storeParity === 'object') {
      renderStoreParity(h.storeParity);
    } else {
      renderStoreParity(null);
      setValue('stat-parity', '—');
      setNote('stat-parity-note', '');
    }
    renderWorkLoop(h.work, h.loop);

    var scheduler = h.scheduler && typeof h.scheduler === 'object' ? h.scheduler : null;
    if (scheduler) {
      var schedLoops = Array.isArray(scheduler.loops) ? scheduler.loops : [];
      setValue('stat-scheduler', scheduler.started === true ? '运行中' : (scheduler.stopped === true ? '已停止' : '—'));
      var schedNotes = [];
      if (!isBlank(scheduler.tickMs)) schedNotes.push('tick ' + String(scheduler.tickMs) + 'ms');
      if (schedLoops.length) schedNotes.push('到期表 ' + schedLoops.length + ' 项');
      if (!isBlank(scheduler.updatedAt)) schedNotes.push('更新 ' + fmtTime(scheduler.updatedAt));
      setNote('stat-scheduler-note', schedNotes.join(' · '));
    } else {
      setValue('stat-scheduler', '—');
      setNote('stat-scheduler-note', '');
    }
  }

  var loading = false;
  async function load() {
    if (loading) return;
    loading = true;
    var refreshBtn = $('ops-refresh');
    var updated = $('ops-updated');
    if (refreshBtn) { refreshBtn.disabled = true; refreshBtn.textContent = '刷新中…'; }
    if (updated) updated.textContent = '正在加载…';
    try {
      var results = await Promise.all([
        fetchJson('/api/health?detail=1'),
        fetchJson('/api/admin/runs?limit=12'),
        fetchJson('/api/admin/billing')
      ]);
      var healthResult = results[0];
      var runsResult = results[1];
      var billingResult = results[2];
      var errors = [];
      if (healthResult.ok) {
        renderHealth(healthResult.data);
      } else {
        errors.push('服务健康（/api/health?detail=1）：' + healthResult.message);
        clearSections(healthResult.message);
      }
      if (runsResult.ok && runsResult.data.ok !== false) {
        renderRuns(runsResult.data);
      } else {
        var runsMessage = runsResult.ok ? '响应异常（ok=false）' : runsResult.message;
        errors.push('最近运行（/api/admin/runs?limit=12）：' + runsMessage);
        sectionError('runs', runsMessage);
        var runsSummary = $('runs-summary');
        if (runsSummary) runsSummary.textContent = '';
      }
      if (billingResult.ok && billingResult.data.ok !== false) {
        renderBilling(billingResult.data);
      } else {
        var billingMessage = billingResult.ok ? '响应异常（ok=false）' : billingResult.message;
        sectionError('billing', billingMessage);
        setValue('stat-billing', '—');
        setNote('stat-billing-note', '计费记录加载失败（可选数据，不影响其他区块）');
      }
      renderErrorBanner(errors, healthResult.status === 401 || runsResult.status === 401 || billingResult.status === 401);
      if (updated) updated.textContent = '最后更新：' + new Date().toLocaleString();
    } catch (err) {
      renderErrorBanner(['页面渲染异常：' + (err && err.message ? String(err.message) : '未知错误')], false);
      if (updated) updated.textContent = '加载失败：' + new Date().toLocaleString();
    } finally {
      loading = false;
      if (refreshBtn) { refreshBtn.disabled = false; refreshBtn.textContent = '刷新数据'; }
    }
  }

  var refreshButton = $('ops-refresh');
  if (refreshButton) refreshButton.addEventListener('click', function () { load(); });
  load();
})();
`;

export function GET(request) {
  const guard = adminPageGuard(request, '/admin/ops');
  if (guard.response) return guard.response;

  const body = '<div class="admin-card">\n'
    + '<h1>运行态 <span class="badge badge-admin">只读</span></h1>\n'
    + '<p class="admin-muted">服务健康、回路/告警、存储对账、调度器与最近运行（只读）。数据来自 '
    + '<span class="mono">GET /api/health?detail=1</span>、<span class="mono">GET /api/admin/runs?limit=12</span>、'
    + '<span class="mono">GET /api/admin/billing</span>；缺失字段显示「—」，加载失败会在下方显著提示且不白屏。</p>\n'
    + '<div class="ops-actions">'
    + '<button type="button" id="ops-refresh" class="primary">刷新数据</button>'
    + '<span class="admin-muted" id="ops-updated">正在加载…</span>'
    + '</div>\n'
    + '</div>\n'
    + '<div role="alert" id="ops-error" class="admin-banner error"></div>\n'
    + '<div class="stat-grid">\n'
    + '<div class="stat-card"><div class="k">服务版本</div><div class="v" id="stat-version">…</div><div class="note" id="stat-version-note"></div></div>\n'
    + '<div class="stat-card"><div class="k">回路（正常 / 总数）</div><div class="v" id="stat-loops">…</div><div class="note" id="stat-loops-note"></div></div>\n'
    + '<div class="stat-card"><div class="k">告警</div><div class="v" id="stat-alerts">…</div><div class="note" id="stat-alerts-note"></div></div>\n'
    + '<div class="stat-card"><div class="k">存储对账差异</div><div class="v" id="stat-parity">…</div><div class="note" id="stat-parity-note"></div></div>\n'
    + '<div class="stat-card"><div class="k">调度器</div><div class="v" id="stat-scheduler">…</div><div class="note" id="stat-scheduler-note"></div></div>\n'
    + '<div class="stat-card"><div class="k">待核对计费</div><div class="v" id="stat-billing">…</div><div class="note" id="stat-billing-note"></div></div>\n'
    + '</div>\n'
    + '<div class="admin-card"><h2>回路（loops）</h2><div id="loops"><p class="admin-muted">加载中…</p></div></div>\n'
    + '<div class="admin-card"><h2>调度器（scheduler）</h2><div id="scheduler"><p class="admin-muted">加载中…</p></div></div>\n'
    + '<div class="admin-card"><h2 class="admin-section-title">告警（alerts） <span class="admin-muted" id="alerts-summary"></span></h2><div id="alerts"><p class="admin-muted">加载中…</p></div></div>\n'
    + '<div class="admin-card"><h2>存储对账（storeParity）</h2><div id="store-parity"><p class="admin-muted">加载中…</p></div></div>\n'
    + '<div class="admin-card"><h2>工作域与工具循环（work / loop）</h2><div id="work-loop"><p class="admin-muted">加载中…</p></div></div>\n'
    + '<div class="admin-card"><h2 class="admin-section-title">最近运行（runs） <span class="admin-muted" id="runs-summary"></span></h2><div id="runs"><p class="admin-muted">加载中…</p></div></div>\n'
    + '<div class="admin-card"><h2>待核对计费（billing）</h2><div id="billing"><p class="admin-muted">加载中…</p></div></div>\n'
    + '<div class="admin-card"><h2>快捷入口</h2><ul class="plain">\n'
    + '<li><a href="/admin/metrics">内测看数</a> — 投递结果分布与内测用量</li>\n'
    + '<li><a href="/admin/audit">审计日志</a> — 登录与管理操作记录</li>\n'
    + '<li><a href="/admin/users">用户管理</a> — 查看、停用、重置与删除账号</li>\n'
    + '<li><a href="/admin/config">配置中心</a> — 6 个可热改参数与全部配置只读清单</li>\n'
    + '<li><a href="/admin/ops">运行态</a> — 本页（点击上方「刷新数据」重新拉取；也可刷新浏览器）</li>\n'
    + '</ul></div>\n'
    + '<script>\n' + OPS_SCRIPT + '\n</script>';

  return new Response(
    adminShell({ title: '运行态', username: guard.admin.username, body, active: '/admin/ops' }),
    { headers: ADMIN_PAGE_HEADERS },
  );
}
