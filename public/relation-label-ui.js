/* KG-04 关系页 label 的纯展示逻辑（拆出独立文件：tomorrow.html 有"只许减不许增"行数门，不再往大文件堆代码）。
   - personsToItems/edgeToItem：GET /api/tomorrow/relations 的 persons（KG-03 合并视图）/ groups → 页面 item；
   - rowSub：列表行副文案「叫法 · 层级 · 来源」（如 老婆 · 核心 · 自动），没叫法退回角色文案；
   - detailHtml：详情页「关系叫法 / 别名 / 来源 · 证据强度」（有值才显示，没值不编）；
   - clampLabel：关系叫法 ≤20 字（与后端 validEdgeInput 同口径），超长截断。
   零依赖、不碰 DOM（esc 由调用方传入），可被 p5 用 vm 直接测。 */
(function (global) {
  'use strict';
  var REL_ORIGIN_LABEL = { model: '自动', manual: '手动', rule: '规则' };
  var REL_STATUS_LABEL = { active: '现任', superseded: '已结束', ended: '已结束', suppressed: '已抑制', superseded_label: '旧叫法' };
  function originText(v) { return REL_ORIGIN_LABEL[v] || ''; }
  function statusTextOfEdge(e) {
    var st = (e && e.status) || 'active';
    if (st === 'active') return '';
    if (st === 'ended' && e && e.endedReason === 'job_change') return '前同事';
    return REL_STATUS_LABEL[st] || '';
  }
  function dayText(v) {
    if (v === null || v === undefined || v === '') return '';
    if (typeof v === 'number' || /^\d+$/.test(String(v))) {
      var n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return '';
      return new Date(n).toISOString().slice(0, 10);
    }
    return String(v);
  }
  function historyText(history) {
    if (!Array.isArray(history) || !history.length) return '';
    var bits = [];
    for (var i = 0; i < history.length; i++) {
      var row = history[i] || {};
      var state = REL_STATUS_LABEL[row.status] || row.status || '';
      var label = String(row.label || '');
      var text = label && state ? label + '（' + state + '）' : (label || state);
      if (text && bits[bits.length - 1] !== text) bits.push(text);
    }
    return bits.slice(-6).join(' → ');
  }
  function personsToItems(persons, depthTier) {
    return (Array.isArray(persons) ? persons : []).map(function (p) {
      return {
        id: p.key, remote: true, name: p.name, role: 'fact', tier: (depthTier && depthTier[p.depth]) || 'rare',
        last: p.updatedAt ? String(p.updatedAt) : '', pref: '', taboo: '',
        label: (p.labels && p.labels[0]) || '', aliases: p.aliases || [], origin: p.origin || '',
        strength: p.strength || 1, edge: p.edge || null,
        status: p.status || 'active', statusText: p.statusText || '', history: p.history || [],
        validFrom: p.validFrom || '', validTo: p.validTo || '',
      };
    });
  }
  function edgeToItem(e, tier) {
    return {
      id: e.id, remote: true, name: e.to, role: e.kind, tier: tier || 'rare',
      last: e.updatedAt ? String(e.updatedAt) : '', pref: '', taboo: '',
      label: e.label || '', aliases: e.label ? [e.label] : [], origin: e.origin || '',
      strength: e.strength || 1,
      edge: { from: e.from, to: e.to, kind: e.kind, depth: e.depth, strength: e.strength || 1 },
      status: e.status || 'active', statusText: statusTextOfEdge(e), history: [],
      validFrom: e.validFrom || '', validTo: e.validTo || '',
    };
  }
  /* GET /api/tomorrow/relations 响应 → 页面 item 列表：
     persons（KG-03 同人合并视图）优先、一人一行；老响应/缓存没有 persons 时退回 groups（明细一行一条）。 */
  function mapRelations(d, depthTier) {
    if (d && Array.isArray(d.persons) && d.persons.length) return personsToItems(d.persons, depthTier);
    if (d && d.groups) {
      var out = [];
      ['core', 'peripheral', 'stranger'].forEach(function (dep) {
        (d.groups[dep] || []).forEach(function (e) { out.push(edgeToItem(e, depthTier && depthTier[dep])); });
      });
      return out;
    }
    var arr = d && (Array.isArray(d) ? d : d.muse);
    return Array.isArray(arr) ? arr : null;
  }
  function rowSub(p, tierLabel, roleText) {
    var bits = [];
    if (p.label) bits.push(p.label);
    if (p.statusText) bits.push(p.statusText);
    if (tierLabel && tierLabel[p.tier]) bits.push(tierLabel[p.tier]);
    if (originText(p.origin)) bits.push(originText(p.origin));
    return bits.length ? bits.join(' · ') : (roleText ? roleText(p.role) : '');
  }
  function detailHtml(p, esc) {
    var encode = typeof esc === 'function' ? esc : function (v) { return String(v == null ? '' : v); };
    var lines = [];
    if (p.label) lines.push('关系叫法：' + p.label);
    if (p.statusText) lines.push('关系状态：' + p.statusText);
    var from = dayText(p.validFrom);
    var to = dayText(p.validTo);
    if (from || to) lines.push('时效：' + (from || '未知') + (to ? ' → ' + to : ' 起'));
    if (p.aliases && p.aliases.length) lines.push('别名：' + p.aliases.join(' · '));
    var src = [];
    if (originText(p.origin)) src.push(originText(p.origin));
    var strength = Number(p.strength);
    if (Number.isFinite(strength) && strength > 0) src.push('证据强度 ' + (Math.round(strength * 10) / 10) + ' 次');
    if (src.length) lines.push('来源：' + src.join(' · '));
    var history = historyText(p.history);
    if (history) lines.push('关系历史：' + history);
    return lines.map(function (t) { return '<p class="meta-line">' + encode(t) + '</p>'; }).join('');
  }
  function clampLabel(v, max) {
    var limit = Number(max) > 0 ? Number(max) : 20;
    return String(v == null ? '' : v).trim().slice(0, limit);
  }
  global.RelationLabelUI = {
    originText: originText, statusTextOfEdge: statusTextOfEdge, historyText: historyText,
    personsToItems: personsToItems, edgeToItem: edgeToItem, mapRelations: mapRelations,
    rowSub: rowSub, detailHtml: detailHtml, clampLabel: clampLabel,
  };
})(typeof window !== 'undefined' ? window : globalThis);
