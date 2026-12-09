/* KG-04 关系页 label 的纯展示逻辑（拆出独立文件：tomorrow.html 有"只许减不许增"行数门，不再往大文件堆代码）。
   - personsToItems/edgeToItem：GET /api/tomorrow/relations 的 persons（KG-03 合并视图）/ groups → 页面 item；
   - rowSub：列表行副文案「叫法 · 层级 · 来源」（如 老婆 · 核心 · 自动），没叫法退回角色文案；
   - detailHtml：详情页「关系叫法 / 别名 / 来源 · 证据强度」（有值才显示，没值不编）；
   - clampLabel：关系叫法 ≤20 字（与后端 validEdgeInput 同口径），超长截断。
   零依赖、不碰 DOM（esc 由调用方传入），可被 p5 用 vm 直接测。 */
(function (global) {
  'use strict';
  var REL_ORIGIN_LABEL = { model: '自动', manual: '手动', rule: '规则' };
  function originText(v) { return REL_ORIGIN_LABEL[v] || ''; }
  function personsToItems(persons, depthTier) {
    return (Array.isArray(persons) ? persons : []).map(function (p) {
      return {
        id: p.key, remote: true, name: p.name, role: 'fact', tier: (depthTier && depthTier[p.depth]) || 'rare',
        last: p.updatedAt ? String(p.updatedAt) : '', pref: '', taboo: '',
        label: (p.labels && p.labels[0]) || '', aliases: p.aliases || [], origin: p.origin || '',
        strength: p.strength || 1, edge: p.edge || null,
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
    if (tierLabel && tierLabel[p.tier]) bits.push(tierLabel[p.tier]);
    if (originText(p.origin)) bits.push(originText(p.origin));
    return bits.length ? bits.join(' · ') : (roleText ? roleText(p.role) : '');
  }
  function detailHtml(p, esc) {
    var encode = typeof esc === 'function' ? esc : function (v) { return String(v == null ? '' : v); };
    var lines = [];
    if (p.label) lines.push('关系叫法：' + p.label);
    if (p.aliases && p.aliases.length) lines.push('别名：' + p.aliases.join(' · '));
    var src = [];
    if (originText(p.origin)) src.push(originText(p.origin));
    var strength = Number(p.strength);
    if (Number.isFinite(strength) && strength > 0) src.push('证据强度 ' + (Math.round(strength * 10) / 10) + ' 次');
    if (src.length) lines.push('来源：' + src.join(' · '));
    return lines.map(function (t) { return '<p class="meta-line">' + encode(t) + '</p>'; }).join('');
  }
  function clampLabel(v, max) {
    var limit = Number(max) > 0 ? Number(max) : 20;
    return String(v == null ? '' : v).trim().slice(0, limit);
  }
  global.RelationLabelUI = {
    originText: originText, personsToItems: personsToItems, edgeToItem: edgeToItem, mapRelations: mapRelations,
    rowSub: rowSub, detailHtml: detailHtml, clampLabel: clampLabel,
  };
})(typeof window !== 'undefined' ? window : globalThis);
