const LAYER_DEFS = [
  { key: 'identity', name: '身份', values: [
    { key: 'name', label: '称呼', field: 'userName', valueOf: (s) => (s.selfStatements && s.selfStatements.name) || null, absentSource: '推断' },
    { key: 'identity', label: '身份', field: 'identity', valueOf: () => null, absentSource: '' },
    { key: 'focus', label: '先盯什么', field: 'focus', valueOf: () => null, absentSource: '' },
  ] },
  { key: 'rhythm', name: '节律', values: [
    { key: 'rhythm', label: '节律', field: 'rhythm', valueOf: (s) => (s.trait && s.trait.rhythm) || null, absentSource: '' },
    { key: 'energy', label: '精力', field: 'energy', valueOf: (s) => (s.state && s.state.energy) || null, absentSource: '' },
    { key: 'focus', label: '专注', field: 'focusTime', valueOf: (s) => (s.state && s.state.focus) || null, absentSource: '' },
  ] },
  { key: 'context', name: '处境', values: [
    { key: 'scene', label: '场合', field: 'lifeScene', valueOf: (s, info) => (info && info.scene) || null, absentSource: '' },
    { key: 'stage', label: '阶段', field: 'stage', valueOf: () => null, absentSource: '' },
    { key: 'relations', label: '关系', valueOf: (s, info) => (info && info.relationSummary) || null, absentSource: '' },
  ] },
  { key: 'preference', name: '偏好', values: [
    { key: 'cognitiveNeed', label: '认知需求', field: 'cogneed', valueOf: (s) => (s.trait && s.trait.cognitiveNeed) || null, absentSource: '' },
    { key: 'prefs', label: '偏好', valueOf: () => null, absentSource: '' },
    { key: 'tabooCount', label: '禁忌', valueOf: (s, info) => (info && info.tabooSummary) || null, absentSource: '' },
  ] },
];

export function renderProfile({ profile, sceneInfo, counts, prefs, fields, tabooCount }) {
  const relationSummary = '核心 ' + counts.core + ' 人 · 经常 ' + counts.peripheral + ' 人 · 偶尔 ' + counts.stranger + ' 人';
  const info = { scene: sceneInfo.scene, relationSummary, tabooSummary: '禁忌 ' + tabooCount + ' 条' };
  const userSceneSet = !!sceneInfo.updatedAt;
  // Muse 四层映射（无分数/等级/置信度）
  const layers = LAYER_DEFS.map((layer) => ({
    key: layer.key,
    name: layer.name,
    values: layer.values.map((v) => {
      // 他自己填的（我的资料 / 认识我，存服务端）优先于推断：两处显示同一份数据
      const own = v.field && fields && typeof fields[v.field] === 'string' && fields[v.field].trim() ? fields[v.field].trim() : '';
      if (own) return { key: v.key, label: v.label, field: v.field, value: own, source: '你填的', inferred: false };
      const raw = v.valueOf(profile, info);
      let source;
      let inferred;
      if (raw) {
        if (v.key === 'scene') { source = userSceneSet ? '你填的' : '推断'; inferred = !userSceneSet; }
        else { source = '推断'; inferred = true; }
      } else {
        source = v.absentSource || '';
        inferred = source === '推断';
      }
      return {
        key: v.key,
        label: v.label,
        value: raw ? String(raw) : '未设置',
        source,
        inferred,
      };
    }),
  }));
  // 偏好层：显式偏好逐条（用户填/改的，不推断）
  const prefValues = (Array.isArray(prefs) ? prefs : []).filter((p) => !/^profile-/.test(String(p && p.id || ''))).slice(0, 4).map((p, i) => { // 资料字段已在上面各层显示，不在偏好里重复
    const modified = !!(p.updatedAt && p.createdAt && p.updatedAt !== p.createdAt);
    return {
      key: 'pref-' + (i + 1),
      label: '偏好',
      value: String(p.text || ''),
      source: modified ? '你改的' : '你填的',
      inferred: false,
    };
  });
  // 把「偏好」占位行替换为逐条偏好（空则保留占位=未设置）
  const prefLayer = layers.find((l) => l.key === 'preference');
  if (prefLayer) {
    prefLayer.values = prefValues.length
      ? [prefLayer.values[0], ...prefValues, prefLayer.values[2]]
      : [prefLayer.values[0], { key: 'prefs', label: '偏好', value: '未设置', source: '', inferred: false }, prefLayer.values[2]];
  }
  return { object: 'profile', ...profile, layers, ...fields };
}
