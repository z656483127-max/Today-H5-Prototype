import { ADMIN_PAGE_HEADERS, adminPageGuard, adminShell, escapeHtml } from '../view.js';
import { getAdminConfig } from '../../../server/tomorrow/application/adminConfig.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// B3B 内测配置中心 v0（服务端渲染 + 内联 JS，不引入外部库/SPA）。
// 数据来自 B3A 的 getAdminConfig()（已脱敏：sensitive 项 effective=null，只给 configured）。
// 页面只做展示 + 提交 /api/admin/config；所有动态文本经 escapeHtml 或 textContent 输出。

const ACTION_LABELS = { set: '修改', reset: '恢复默认', rollback: '恢复上一值' };

function esc(value) {
  return escapeHtml(value);
}

function isBlank(value) {
  return value === null || value === undefined || String(value).trim() === '';
}

function textOrDash(value) {
  return isBlank(value) ? '—' : String(value);
}

function normalizeType(type) {
  const t = String(type === null || type === undefined ? '' : type).trim().toLowerCase();
  if (t === 'bool' || t === 'boolean') return 'bool';
  if (t === 'int' || t === 'integer' || t === 'number') return 'int';
  return 'string';
}

function boolOf(value) {
  if (value === true || value === 1) return true;
  const s = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return s === '1' || s === 'true' || s === 'on' || s === 'yes';
}

// 只用于非敏感值；敏感项调用方不得传入值。
function displayConfigValue(type, value) {
  if (isBlank(value)) return '—';
  if (type === 'bool') return boolOf(value) ? '开（1）' : '关（0）';
  const text = String(value);
  return text.length > 120 ? text.slice(0, 120) + '…' : text;
}

function timeHtml(value) {
  if (isBlank(value)) return '—';
  const iso = String(value);
  return '<time datetime="' + esc(iso) + '" data-local-time>' + esc(iso) + '</time>';
}

function riskInfo(risk) {
  const raw = String(risk === null || risk === undefined ? '' : risk).trim();
  if (!raw) return { label: '—', cls: 'badge-muted' };
  const lower = raw.toLowerCase();
  if (lower === 'high' || raw === '高' || raw === '高风险') return { label: '高风险', cls: 'badge-suspended' };
  if (lower === 'medium' || lower === 'mid' || raw === '中' || raw === '中风险') return { label: '中风险', cls: 'badge-warn' };
  if (lower === 'low' || raw === '低' || raw === '低风险') return { label: '低风险', cls: 'badge-active' };
  return { label: raw, cls: 'badge-muted' };
}

function sourceBadge(source) {
  const s = String(source === null || source === undefined ? '' : source).trim();
  if (s === 'override') return '<span class="badge badge-override">热改覆盖 override</span>';
  if (s === 'env') return '<span class="badge badge-muted">环境变量 env</span>';
  if (s === 'default') return '<span class="badge badge-muted">默认值 default</span>';
  return esc(s || '—');
}

function renderTunableItem(entry, historyKeys) {
  const key = entry.key;
  const item = entry.item || {};
  const type = entry.type;
  const source = String(entry.source === null || entry.source === undefined ? 'default' : entry.source);
  const risk = riskInfo(entry.risk);
  const label = textOrDash(entry.label === undefined ? key : entry.label);
  const description = isBlank(entry.description) ? '（无说明）' : String(entry.description);
  const effectiveText = entry.sensitive
    ? (item.configured === true ? '已配置' : '未配置')
    : displayConfigValue(type, entry.effective);
  const defaultText = entry.sensitive ? '—' : displayConfigValue(type, entry.default);
  const owner = textOrDash(item.owner === undefined ? entry.owner : item.owner);
  const stage = textOrDash(item.stage === undefined ? entry.stage : item.stage);
  const reviewBy = textOrDash(item.reviewBy === undefined ? entry.reviewBy : item.reviewBy);
  const restartRequired = item.restartRequired === true;
  const hasHistory = historyKeys.has(key);
  const canReset = source === 'override';
  // 后端 rollback 要求：当前存在热改覆盖且该 key 有变更历史；按钮与后端能力保持一致。
  const canRollback = canReset && hasHistory;
  const rollbackTitle = canRollback
    ? '恢复到该参数上一次变更前的生效值（需填写原因）'
    : (hasHistory ? '当前未使用热改覆盖，无法恢复上一值' : '该参数暂无变更历史，无法恢复上一值');
  const resetTitle = canReset
    ? '恢复为环境变量/默认基线值（需填写原因）'
    : '当前未使用热改覆盖，无需恢复默认';

  let valueControl = '';
  if (type === 'bool') {
    const current = isBlank(entry.effective) ? boolOf(entry.default) : boolOf(entry.effective);
    valueControl = '<select data-role="value" aria-label="' + esc(label) + ' 新值">'
      + '<option value="1"' + (current ? ' selected' : '') + '>开（1）</option>'
      + '<option value="0"' + (!current ? ' selected' : '') + '>关（0）</option>'
      + '</select>';
  } else if (type === 'int') {
    const minRaw = entry.min === null || entry.min === undefined || entry.min === '' ? null : Number(entry.min);
    const maxRaw = entry.max === null || entry.max === undefined || entry.max === '' ? null : Number(entry.max);
    const hasMin = minRaw !== null && Number.isFinite(minRaw);
    const hasMax = maxRaw !== null && Number.isFinite(maxRaw);
    const seed = isBlank(entry.effective) ? entry.default : entry.effective;
    const seedRaw = isBlank(seed) ? null : Number(seed);
    const hasSeed = seedRaw !== null && Number.isFinite(seedRaw);
    const rangeHint = (hasMin || hasMax)
      ? '（范围 ' + (hasMin ? String(minRaw) : '—') + ' ~ ' + (hasMax ? String(maxRaw) : '—') + '）'
      : '';
    valueControl = '<input data-role="value" type="number" inputmode="numeric" step="1"'
      + (hasMin ? ' min="' + esc(minRaw) + '"' : '')
      + (hasMax ? ' max="' + esc(maxRaw) + '"' : '')
      + (hasSeed ? ' value="' + esc(seedRaw) + '"' : '')
      + ' placeholder="' + esc('请输入整数' + rangeHint) + '"'
      + ' aria-label="' + esc(label) + ' 新值" autocomplete="off">';
  } else {
    const seed = isBlank(entry.effective) ? entry.default : entry.effective;
    valueControl = '<input data-role="value" type="text" value="' + esc(isBlank(seed) ? '' : seed) + '"'
      + ' aria-label="' + esc(label) + ' 新值" autocomplete="off">';
  }

  const form = entry.sensitive
    ? ''
    : '<form class="config-form" data-key="' + esc(key) + '" novalidate>\n'
      + '<label class="config-field-value">新值' + valueControl + '</label>\n'
      + '<label class="config-field-reason">原因（必填，2-200 字）'
      + '<input data-role="reason" type="text" maxlength="200" placeholder="写明本次修改原因" autocomplete="off" aria-required="true"></label>\n'
      + '<div class="admin-actions">'
      + '<button type="submit" class="primary" data-action="set">保存</button>'
      + '<button type="button" data-action="rollback"' + (canRollback ? '' : ' disabled') + ' title="' + esc(rollbackTitle) + '">恢复上一值</button>'
      + '<button type="button" data-action="reset"' + (canReset ? '' : ' disabled') + ' title="' + esc(resetTitle) + '">恢复默认</button>'
      + '</div>\n'
      + '</form>\n';

  return '<div class="config-item" data-key="' + esc(key) + '" data-type="' + esc(type) + '" data-source="' + esc(source) + '">\n'
    + '<div class="config-item-head"><h2>' + esc(label) + '</h2>'
    + '<span class="mono">' + esc(key) + '</span>'
    + '<span class="badge ' + risk.cls + '">' + esc(risk.label) + '</span>'
    + (source === 'override' ? '<span class="badge badge-override">热改覆盖 override</span>' : '')
    + '</div>\n'
    + '<p class="admin-muted">' + esc(description) + '</p>\n'
    + '<div class="config-meta">'
    + '<span>当前生效：<b>' + esc(effectiveText) + '</b></span>'
    + '<span>来源：' + sourceBadge(source) + '</span>'
    + '<span>默认值：' + esc(defaultText) + '</span>'
    + '<span>风险：' + esc(risk.label) + '</span>'
    + '<span>责任：' + esc(owner) + '</span>'
    + '<span>阶段：' + esc(stage) + '</span>'
    + '<span>复核：' + esc(reviewBy) + '</span>'
    + '<span>需重启：' + (restartRequired ? '是' : '否') + '</span>'
    + '</div>\n'
    + (entry.sensitive
      ? '<p class="admin-muted">密钥类参数不显示值，也不可在此页修改。</p>\n'
      : form)
    + '<p role="status" class="config-msg" data-role="msg"></p>\n'
    + '</div>\n';
}

const CONFIG_SCRIPT = `
(function () {
  'use strict';
  var factor = document.getElementById('mfa-code');
  var binding = document.getElementById('mfa-bind');
  var message = document.getElementById('mfa-status');
  var pwd = document.getElementById('mfa-password');
  var display = document.getElementById('mfa-private');
  var challenge = '';
  var expiry;
  function clearPrivate(){
    display.textContent = '';
    pwd.value = factor.value = challenge = '';
    binding.textContent = '开始绑定或更换';
    clearTimeout(expiry);
  }
  window.addEventListener('pagehide',clearPrivate);
  document.getElementById('mfa-clear').onclick = clearPrivate;
  binding.onclick = async function(){
    if(!pwd.value){ message.textContent = '请填写当前登录密码。'; pwd.focus(); return; }
    binding.disabled = true;
    var action = challenge ? 'confirm' : 'begin';
    var payload = { action:action, password:pwd.value, challenge:challenge };
    payload[challenge ? 'code' : 'previous'] = factor.value.trim();
    factor.value = '';
    message.textContent = '正在核验…';
    try {
      var response = await fetch('/api/admin/mfa',{
        method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
        headers:{'Content-Type':'application/json','X-Requested-With':'fetch'},
        body:JSON.stringify(payload)
      });
      var result = await response.json();
      if(!response.ok || !result.ok) {
        message.textContent = result.message || '核验失败。';
        return;
      }
      clearTimeout(expiry);
      expiry=setTimeout(clearPrivate,300000);
      if(action==='begin'){
        challenge=result.challenge;
        display.textContent=result.secret;
        message.textContent='请在验证器手动添加下方密钥（SHA1、6 位、30 秒），五分钟内在上方输入新动态码并确认。';
        binding.textContent='确认新动态码';
        factor.focus();
      }else{
        clearPrivate();
        display.textContent=result.codes.join('  ');
        message.textContent='已绑定，其他会话已退出。请离线保管下方一次性恢复码，仅显示本次。';
        expiry=setTimeout(clearPrivate,300000);
      }
    }catch(e){ message.textContent='请求中断，请先核对绑定状态。'; }
    finally { binding.disabled=false; }
  };
  var globalMsg = document.getElementById('global-msg');
  var revisionEl = document.getElementById('config-revision');
  var baseRevision = revisionEl ? Number(String(revisionEl.textContent || '').trim()) : NaN;
  if (!Number.isFinite(baseRevision) || !Number.isInteger(baseRevision)) baseRevision = 0;
  var reloadBtn = document.getElementById('config-reload');
  if (reloadBtn) reloadBtn.addEventListener('click', function () { location.reload(); });
  function showGlobal(text, kind) {
    if (!globalMsg) return;
    globalMsg.textContent = text || '';
    globalMsg.classList.remove('error', 'ok');
    if (kind === 'error') globalMsg.classList.add('error');
    if (kind === 'ok') globalMsg.classList.add('ok');
  }
  function showCardMsg(card, text, kind) {
    var node = card.querySelector('[data-role="msg"]');
    if (!node) return;
    node.textContent = text || '';
    node.classList.remove('error', 'ok');
    if (kind === 'error') node.classList.add('error');
    if (kind === 'ok') node.classList.add('ok');
  }
  function setBusy(card, busy) {
    var buttons = card.querySelectorAll('button[data-action]');
    for (var i = 0; i < buttons.length; i += 1) {
      var btn = buttons[i];
      if (busy) {
        btn.setAttribute('data-was-disabled', btn.disabled ? '1' : '0');
        btn.disabled = true;
      } else {
        btn.disabled = btn.getAttribute('data-was-disabled') === '1';
        btn.removeAttribute('data-was-disabled');
      }
    }
    if (busy) card.setAttribute('data-busy', '1');
    else card.removeAttribute('data-busy');
  }
  function readReason(card) {
    var input = card.querySelector('[data-role="reason"]');
    return input ? String(input.value || '').trim() : '';
  }
  function readValue(card, type) {
    var control = card.querySelector('[data-role="value"]');
    if (!control) return { ok: false, message: '未找到新值输入框，请刷新页面后重试' };
    var raw = String(control.value === undefined || control.value === null ? '' : control.value).trim();
    if (type === 'bool') {
      if (raw !== '1' && raw !== '0') return { ok: false, message: '开关值无效，请选择「开」或「关」' };
      return { ok: true, value: raw };
    }
    if (type === 'int') {
      if (raw === '') return { ok: false, message: '请填写整数值' };
      var num = Number(raw);
      if (!Number.isFinite(num) || !Number.isInteger(num)) return { ok: false, message: '请输入整数' };
      var minAttr = control.getAttribute('min');
      var maxAttr = control.getAttribute('max');
      var min = minAttr === null || minAttr === '' ? null : Number(minAttr);
      var max = maxAttr === null || maxAttr === '' ? null : Number(maxAttr);
      if (min !== null && Number.isFinite(min) && num < min) return { ok: false, message: '数值不能小于 ' + min };
      if (max !== null && Number.isFinite(max) && num > max) return { ok: false, message: '数值不能大于 ' + max };
      return { ok: true, value: num };
    }
    return { ok: true, value: raw };
  }
  function actionTitle(action) {
    if (action === 'reset') return '恢复默认';
    if (action === 'rollback') return '恢复上一值';
    return '保存';
  }
  function submitAction(card, action) {
    if (!card || card.getAttribute('data-busy') === '1') return;
    var key = card.getAttribute('data-key') || '';
    var type = card.getAttribute('data-type') || 'string';
    if (!key) return;
    showGlobal('', '');
    showCardMsg(card, '', '');
    var reason = readReason(card);
    if (reason.length < 2 || reason.length > 200) {
      showCardMsg(card, '请填写修改原因（2-200 字，当前 ' + reason.length + ' 字）', 'error');
      var reasonInput = card.querySelector('[data-role="reason"]');
      if (reasonInput) reasonInput.focus();
      return;
    }
    var payload = { key: key, action: action, reason: reason, expectedRevision: baseRevision };
    if (action === 'set') {
      var checked = readValue(card, type);
      if (!checked.ok) {
        showCardMsg(card, checked.message, 'error');
        var valueInput = card.querySelector('[data-role="value"]');
        if (valueInput) valueInput.focus();
        return;
      }
      payload.value = checked.value;
    }
    if(factor.value) payload.mfaCode=factor.value.trim();
    factor.value='';
    setBusy(card, true);
    showCardMsg(card, actionTitle(action) + '中…', '');
    fetch('/api/admin/config', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify(payload)
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        return { res: res, data: data };
      });
    }).then(function (result) {
      var res = result.res;
      var data = result.data;
      var serverMessage = data && typeof data.message === 'string' ? data.message : '';
      var message = '';
      if (res.status === 409) {
        message = serverMessage
          ? (serverMessage.indexOf('刷新') !== -1 ? serverMessage : serverMessage + '（请刷新页面后重试）')
          : '配置已被更新，请刷新页面后重试';
      } else if (res.status === 401) {
        message = serverMessage || '登录已过期';
        if (message.indexOf('登录') === -1 && message.indexOf('过期') === -1) message = '登录已过期：' + message;
        if (message.indexOf('重新登录') === -1) message = message + '（请重新登录）';
      } else if (res.status === 403) {
        message = serverMessage || '没有权限修改该配置';
        if (message.indexOf('权限') === -1) message = '无权限修改：' + message;
      } else if (!res.ok || !data || data.ok === false) {
        message = serverMessage || ('保存失败（HTTP ' + res.status + '），请稍后重试');
      }
      if (message) {
        setBusy(card, false);
        showCardMsg(card, message, 'error');
        showGlobal(message, 'error');
        return;
      }
      var newRevision = data && data.revision !== undefined && data.revision !== null ? String(data.revision) : '—';
      showCardMsg(card, '', '');
      showGlobal('已保存（新 revision：' + newRevision + '），正在刷新页面…', 'ok');
      window.setTimeout(function () { location.reload(); }, 900);
    }).catch(function () {
      setBusy(card, false);
      var netMessage = '网络异常，保存失败，请检查网络后重试';
      showCardMsg(card, netMessage, 'error');
      showGlobal(netMessage, 'error');
    });
  }
  var cards = document.querySelectorAll('.config-item[data-key]');
  for (var i = 0; i < cards.length; i += 1) {
    (function (card) {
      var form = card.querySelector('form.config-form');
      if (form) {
        form.addEventListener('submit', function (event) {
          event.preventDefault();
          submitAction(card, 'set');
        });
      }
      var buttons = card.querySelectorAll('button[data-action]');
      for (var j = 0; j < buttons.length; j += 1) {
        (function (btn) {
          var action = btn.getAttribute('data-action');
          if (!action || action === 'set') return;
          btn.addEventListener('click', function () { submitAction(card, action); });
        })(buttons[j]);
      }
    })(cards[i]);
  }
  /* 时间统一按浏览器本地时区显示 */
  var times = document.querySelectorAll('time[data-local-time]');
  for (var t = 0; t < times.length; t += 1) {
    var iso = times[t].getAttribute('datetime');
    if (!iso) continue;
    var date = new Date(iso);
    if (!Number.isNaN(date.getTime())) times[t].textContent = date.toLocaleString();
  }
  /* 全部参数只读表：按 key / 名称 / 分类过滤 + 分类筛选 */
  var searchInput = document.getElementById('param-search');
  var categorySelect = document.getElementById('param-category');
  var clearBtn = document.getElementById('param-clear');
  var filterNote = document.getElementById('param-filter-note');
  var tableRows = document.querySelectorAll('#param-rows tr[data-key]');
  var emptyRow = document.getElementById('param-empty');
  function applyFilter() {
    var raw = searchInput ? String(searchInput.value || '') : '';
    var tokens = raw.toLowerCase().split(' ').filter(function (part) { return part.length > 0; });
    var category = categorySelect ? String(categorySelect.value || '') : '';
    var shown = 0;
    for (var r = 0; r < tableRows.length; r += 1) {
      var row = tableRows[r];
      var haystack = row.getAttribute('data-search') || '';
      var rowCategory = row.getAttribute('data-category') || '';
      var matchCategory = !category || rowCategory === category;
      var matchSearch = true;
      for (var k = 0; k < tokens.length; k += 1) {
        if (haystack.indexOf(tokens[k]) === -1) { matchSearch = false; break; }
      }
      var visible = matchCategory && matchSearch;
      row.hidden = !visible;
      if (visible) shown += 1;
    }
    if (emptyRow) emptyRow.hidden = shown !== 0;
    if (filterNote) {
      filterNote.textContent = shown === tableRows.length ? '' : ('显示 ' + shown + ' / 共 ' + tableRows.length + ' 项');
    }
  }
  if (searchInput) searchInput.addEventListener('input', applyFilter);
  if (categorySelect) categorySelect.addEventListener('change', applyFilter);
  if (clearBtn) {
    clearBtn.addEventListener('click', function () {
      if (searchInput) searchInput.value = '';
      if (categorySelect) categorySelect.value = '';
      applyFilter();
      if (searchInput) searchInput.focus();
    });
  }
})();
`;

function renderConfigPage(config) {
  const items = (Array.isArray(config.items) ? config.items : [])
    .filter((item) => item && typeof item === 'object' && !isBlank(item.key));
  const byKey = new Map();
  for (const item of items) byKey.set(String(item.key), item);

  const allowlist = [];
  const allowSeen = new Set();
  for (const meta of Array.isArray(config.allowlist) ? config.allowlist : []) {
    if (!meta || typeof meta !== 'object' || isBlank(meta.key)) continue;
    const key = String(meta.key);
    if (allowSeen.has(key)) continue;
    allowSeen.add(key);
    const item = byKey.get(key) || {};
    allowlist.push({
      key,
      label: meta.label !== undefined ? meta.label : item.label,
      type: normalizeType(meta.type !== undefined ? meta.type : item.type),
      risk: meta.risk !== undefined ? meta.risk : item.risk,
      min: meta.min !== undefined ? meta.min : item.min,
      max: meta.max !== undefined ? meta.max : item.max,
      default: meta.default !== undefined ? meta.default : item.default,
      description: meta.description !== undefined ? meta.description : item.description,
      effective: meta.effective !== undefined ? meta.effective : item.effective,
      source: meta.source !== undefined ? meta.source : item.source,
      sensitive: item.sensitive === true || meta.sensitive === true,
      item,
    });
  }
  // 兜底：若后端未给 allowlist，则退回 items.editable=true 的项。
  if (!allowlist.length) {
    for (const item of items) {
      if (item.editable !== true) continue;
      allowlist.push({
        key: String(item.key),
        label: item.label,
        type: normalizeType(item.type),
        risk: item.risk,
        min: item.min,
        max: item.max,
        default: item.default,
        description: item.description,
        effective: item.effective,
        source: item.source,
        sensitive: item.sensitive === true,
        item,
      });
    }
  }
  const allowByKey = new Map(allowlist.map((entry) => [entry.key, entry]));
  const sensitiveKeys = new Set();
  for (const item of items) {
    if (item.sensitive === true) sensitiveKeys.add(String(item.key));
  }

  const recentChanges = (Array.isArray(config.recentChanges) ? config.recentChanges : [])
    .filter((change) => change && typeof change === 'object');
  const historyKeys = new Set();
  for (const change of recentChanges) {
    if (!isBlank(change.key)) historyKeys.add(String(change.key));
  }

  const revisionNumber = Number(config.revision);
  const revision = Number.isFinite(revisionNumber) ? revisionNumber : 0;

  function changeValueText(key, value) {
    if (sensitiveKeys.has(key)) return isBlank(value) ? '—' : '••••';
    const meta = allowByKey.get(key);
    const item = byKey.get(key);
    const type = normalizeType((meta && meta.type) || (item && item.type));
    return displayConfigValue(type, value);
  }

  const allowKeyList = allowlist.length ? allowlist.map((entry) => entry.key).join('、') : '无';
  let body = '<section class="admin-card" aria-label="管理员二次验证">'
    + '<h2>管理员二次验证</h2><p>启用后，每次保存配置前都要填写新的动态码或一次性恢复码。刚用过的动态码请等下一轮。</p>'
    + '<label>动态码或恢复码 <input id="mfa-code" type="password" autocomplete="one-time-code" maxlength="24"></label>'
    + '<details><summary>绑定或更换验证器</summary><p>更换时先在上方填写现有验证码。绑定成功后，其他登录设备会退出。</p>'
    + '<label>当前登录密码 <input id="mfa-password" type="password" autocomplete="current-password"></label>'
    + '<button type="button" id="mfa-bind">开始绑定或更换</button> <button type="button" id="mfa-clear">清除显示</button>'
    + '<p id="mfa-status" role="status"></p><code id="mfa-private" style="overflow-wrap:anywhere;user-select:all"></code></details></section>'
    + '<div class="admin-card">\n'
    + '<h1>配置中心 <span class="badge badge-admin">内测配置中心 v0</span></h1>\n'
    + '<p class="admin-muted">内测配置中心 v0：仅 ' + esc(allowlist.length) + ' 个低风险/需确认热参数可在线修改；其余参数只读（需发布/重启）。密钥类参数不显示值（只显示已配置/未配置）；每次修改都会写审计日志，并可按历史回滚。</p>\n'
    + '<ul class="plain">\n'
    + '<li>可热改参数：<span class="mono">' + esc(allowKeyList) + '</span></li>\n'
    + '<li>保存需填写修改原因（2-200 字），并携带当前 revision 做乐观并发校验；如提示冲突（409），请刷新页面后重试。</li>\n'
    + '<li>「恢复默认」仅在当前参数已被热改覆盖（source=override）时可点；「恢复上一值」需当前存在热改覆盖且该参数有变更历史。</li>\n'
    + '</ul>\n'
    + '<p class="admin-muted">当前 revision：<b id="config-revision">' + esc(revision) + '</b>'
    + ' · 最近更新时间：' + timeHtml(config.updatedAt)
    + ' · 数据生成时间：' + timeHtml(config.generatedAt)
    + ' <button type="button" id="config-reload">刷新页面</button></p>\n'
    + '</div>\n'
    + '<p role="status" id="global-msg" class="admin-banner"></p>\n';

  // 可热改参数区
  body += '<div class="admin-card" id="allowlist-section">\n'
    + '<h2 class="admin-section-title">可热改参数 <span class="admin-muted">共 ' + esc(allowlist.length) + ' 项（仅这些参数渲染可提交控件）</span></h2>\n';
  if (!allowlist.length) {
    body += '<p class="admin-muted">当前没有可热改参数。</p>\n';
  } else {
    for (const entry of allowlist) body += renderTunableItem(entry, historyKeys);
  }
  body += '</div>\n';

  // 最近变更
  body += '<div class="admin-card">\n'
    + '<h2 class="admin-section-title">最近变更 <span class="admin-muted">共 ' + esc(recentChanges.length) + ' 条（最近在前）</span></h2>\n'
    + '<div class="table-wrap"><table class="admin-table" id="recent-changes-table"><thead><tr>'
    + '<th>revision</th><th>时间</th><th>操作者</th><th>参数 key</th><th>操作</th><th>旧值 → 新值</th><th>原因</th>'
    + '</tr></thead><tbody>\n';
  if (!recentChanges.length) {
    body += '<tr><td colspan="7" class="empty-row">暂无变更记录</td></tr>\n';
  } else {
    for (const change of recentChanges) {
      const key = isBlank(change.key) ? '—' : String(change.key);
      const action = String(change.action === null || change.action === undefined ? '' : change.action);
      const actionLabel = ACTION_LABELS[action] ? ACTION_LABELS[action] + '（' + action + '）' : (action || '—');
      const actor = isBlank(change.actorName) ? (isBlank(change.actor) ? '—' : String(change.actor)) : String(change.actorName);
      const oldText = changeValueText(key, change.beforeValue);
      const newText = changeValueText(key, change.afterValue);
      const reasonText = isBlank(change.reason) ? '—' : String(change.reason);
      body += '<tr>'
        + '<td>' + esc(isBlank(change.revision) ? '—' : change.revision) + '</td>'
        + '<td>' + timeHtml(change.at) + '</td>'
        + '<td>' + esc(actor) + '</td>'
        + '<td><span class="mono">' + esc(key) + '</span></td>'
        + '<td>' + esc(actionLabel) + '</td>'
        + '<td>' + esc(oldText) + ' → ' + esc(newText) + '</td>'
        + '<td>' + esc(reasonText) + '</td>'
        + '</tr>\n';
    }
  }
  body += '</tbody></table></div>\n</div>\n';

  // 全部参数只读总表
  const sorted = items.slice().sort((a, b) => {
    const ca = isBlank(a.category) ? '未分类' : String(a.category);
    const cb = isBlank(b.category) ? '未分类' : String(b.category);
    if (ca !== cb) return ca < cb ? -1 : 1;
    const ka = String(a.key);
    const kb = String(b.key);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  const categories = [];
  const categoryCounts = new Map();
  for (const item of sorted) {
    const category = isBlank(item.category) ? '未分类' : String(item.category);
    if (!categoryCounts.has(category)) {
      categoryCounts.set(category, 0);
      categories.push(category);
    }
    categoryCounts.set(category, categoryCounts.get(category) + 1);
  }
  let categoryOptions = '<option value="">全部分类（' + esc(sorted.length) + '）</option>';
  for (const category of categories) {
    categoryOptions += '<option value="' + esc(category) + '">' + esc(category) + '（' + esc(categoryCounts.get(category)) + '）</option>';
  }

  body += '<div class="admin-card">\n'
    + '<h2 class="admin-section-title">全部参数（只读） <span class="admin-muted">共 ' + esc(sorted.length) + ' 项 · 密钥类不显示值</span></h2>\n'
    + '<div class="admin-row">\n'
    + '<label>搜索<input id="param-search" type="search" placeholder="按 key / 名称 / 分类过滤（空格分隔多个词）" autocomplete="off"></label>\n'
    + '<label>分类<select id="param-category">' + categoryOptions + '</select></label>\n'
    + '<button id="param-clear" type="button">清空筛选</button>\n'
    + '</div>\n'
    + '<p class="admin-muted" id="param-filter-note"></p>\n'
    + '<div class="table-wrap scroll-y"><table class="admin-table config-table" id="param-table"><thead><tr>'
    + '<th>参数（key / 名称 / 说明）</th><th>分类</th><th>生效值</th><th>来源</th><th>可热改</th><th>责任（owner / stage / reviewBy）</th>'
    + '</tr></thead><tbody id="param-rows">\n';

  for (const item of sorted) {
    const key = String(item.key);
    const category = isBlank(item.category) ? '未分类' : String(item.category);
    const type = normalizeType(item.type);
    const sensitive = item.sensitive === true;
    const label = isBlank(item.label) ? key : String(item.label);
    const description = isBlank(item.description) ? '' : String(item.description);
    const searchText = (key + ' ' + label + ' ' + category).toLowerCase();
    const effectiveCell = sensitive
      ? '<span class="badge ' + (item.configured === true ? 'badge-active' : 'badge-muted') + '">'
        + (item.configured === true ? '已配置' : '未配置') + '</span>'
        + '<div class="admin-muted">密钥类不显示值</div>'
      : esc(displayConfigValue(type, item.effective))
        + (isBlank(item.default) ? '' : '<div class="admin-muted">默认：' + esc(displayConfigValue(type, item.default)) + '</div>');
    const source = String(item.source === null || item.source === undefined ? '' : item.source);
    const editableCell = item.editable === true
      ? '<span class="badge badge-active">可热改</span>'
      : '<span class="badge badge-muted">只读</span>' + (item.restartRequired === true ? ' <span class="admin-muted">需重启</span>' : '');
    const owner = textOrDash(item.owner);
    const stage = textOrDash(item.stage);
    const reviewBy = textOrDash(item.reviewBy);
    body += '<tr data-key="' + esc(key) + '" data-category="' + esc(category) + '" data-search="' + esc(searchText) + '">'
      + '<td><div><b class="mono">' + esc(key) + '</b></div>'
      + '<div>' + esc(label) + '</div>'
      + (description ? '<div class="admin-muted">' + esc(description) + '</div>' : '')
      + '</td>'
      + '<td>' + esc(category) + '</td>'
      + '<td>' + effectiveCell + '</td>'
      + '<td>' + sourceBadge(source) + '</td>'
      + '<td>' + editableCell + '</td>'
      + '<td><div>' + esc(owner) + '</div><div class="admin-muted">阶段：' + esc(stage) + '</div><div class="admin-muted">复核：' + esc(reviewBy) + '</div></td>'
      + '</tr>\n';
  }
  body += '<tr id="param-empty" hidden><td colspan="6" class="empty-row">没有匹配的参数，请调整搜索或分类筛选。</td></tr>\n';
  body += '</tbody></table></div>\n</div>\n';

  body += '<script>\n' + CONFIG_SCRIPT + '\n</script>';
  return body;
}

function renderLoadError(message) {
  return '<div class="admin-card">\n'
    + '<h1>配置中心</h1>\n'
    + '<div class="admin-banner error" role="alert">' + esc(message || '配置读取失败，请稍后重试。') + '</div>\n'
    + '<p class="admin-muted">当前无法读取配置中心数据。请稍后刷新重试；如持续失败，请联系管理员查看服务端日志。</p>\n'
    + '<p><button type="button" id="config-reload">刷新页面</button></p>\n'
    + '</div>\n'
    + '<script>\n'
    + '(function () { var btn = document.getElementById("config-reload"); if (btn) btn.addEventListener("click", function () { location.reload(); }); })();\n'
    + '</script>';
}

export async function GET(request) {
  const guard = adminPageGuard(request, '/admin/config');
  if (guard.response) return guard.response;

  let config = null;
  let failed = false;
  try {
    config = await getAdminConfig();
    if (!config || config.ok === false) failed = true;
  } catch (err) {
    failed = true;
    console.error('[admin/config] getAdminConfig failed:', err && err.message ? String(err.message).slice(0, 200) : 'unknown error');
  }

  const body = failed ? renderLoadError('配置读取失败，请稍后重试。') : renderConfigPage(config);
  return new Response(
    adminShell({ title: '配置中心', username: guard.admin.username, body, active: '/admin/config' }),
    { headers: ADMIN_PAGE_HEADERS },
  );
}
