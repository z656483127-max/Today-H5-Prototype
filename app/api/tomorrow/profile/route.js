import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createProfileStore, buildPersonProfile, DEFAULT_MIN_OBS } from '@/server/tomorrow/personProfile';
import { createSceneStore } from '@/server/tomorrow/sceneContext';
import { createRelationStore } from '@/server/tomorrow/relationGraph';
import { storeForOwner } from '@/server/tomorrow/authn/ownerStore';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
// FIX3-B2C：tabooCount 复用 taboos 端点的唯一去重口径（mergedTabooEntries），跨文件一致。
import { mergedTabooEntries } from '@/app/api/tomorrow/taboos/route';

export const dynamic = 'force-dynamic';

// B2 #39 人群四层画像快照端点：GET 四层快照（readForOwner）。
// 状态层=最近信号 tone + 当前 scene 联动（精力/专注无证据 null）；
// 表现层=观察序列弱先验（≥minObs 才有认知需求/节律，否则 null）；
// 结构层（四我卡位）样本不足 null，仅读用户自述；成因层绝不推断，仅存用户自述。
// rule 声明「规则版推断·样本不足为 null 不猜测」。
// B2C 契约映射（仅返回形状映射层，不动 buildPersonProfile 纯函数）+ FIX-B2C 内容对齐 Muse 材料 (d)：
// 身份=称呼/身份/先盯什么；节律=节律/精力/专注；处境=场合/阶段/关系三层人数；偏好=认知需求/显式偏好/禁忌条数。
// source ∈ 你填的/你改的/推断；无值 value='未设置'；无分数/等级/置信度（红线）。
const LAYER_DEFS = [
  { key: 'identity', name: '身份', values: [
    { key: 'name', label: '称呼', valueOf: (s) => (s.selfStatements && s.selfStatements.name) || null, absentSource: '推断' },
    { key: 'identity', label: '身份', valueOf: () => null, absentSource: '' },
    { key: 'focus', label: '先盯什么', valueOf: () => null, absentSource: '' },
  ] },
  { key: 'rhythm', name: '节律', values: [
    { key: 'rhythm', label: '节律', valueOf: (s) => (s.trait && s.trait.rhythm) || null, absentSource: '' },
    { key: 'energy', label: '精力', valueOf: (s) => (s.state && s.state.energy) || null, absentSource: '' },
    { key: 'focus', label: '专注', valueOf: (s) => (s.state && s.state.focus) || null, absentSource: '' },
  ] },
  { key: 'context', name: '处境', values: [
    { key: 'scene', label: '场合', valueOf: (s, info) => (info && info.scene) || null, absentSource: '' },
    { key: 'stage', label: '阶段', valueOf: () => null, absentSource: '' },
    { key: 'relations', label: '关系', valueOf: (s, info) => (info && info.relationSummary) || null, absentSource: '' },
  ] },
  { key: 'preference', name: '偏好', values: [
    { key: 'cognitiveNeed', label: '认知需求', valueOf: (s) => (s.trait && s.trait.cognitiveNeed) || null, absentSource: '' },
    { key: 'prefs', label: '偏好', valueOf: () => null, absentSource: '', isPrefList: true },
    { key: 'tabooCount', label: '禁忌', valueOf: (s, info) => (info && info.tabooSummary) || null, absentSource: '' },
  ] },
];

// G1 个人档案：称呼/身份落库（本机 localStorage 搬后端）。复用 store.explicitPrefs 偏好域——
// userName → 偏好文本「称呼：X」（固定 id profile-name）；identity → 「身份：X」（profile-identity）。
// 读时解析文本前缀；写入走 explicitPrefs 既有机制（有则 updateText、无则 create）；空值删除该偏好（清空即未设置）。
const PROFILE_FIELDS = [
  { id: 'profile-name', label: '称呼', field: 'userName' },
  { id: 'profile-identity', label: '身份', field: 'identity' },
];

function readProfileFields(taskStore, actor) {
  const out = { userName: '', identity: '' };
  let prefs = [];
  try { prefs = taskStore.explicitPrefs.listByOwner(actor) || []; } catch { prefs = []; }
  for (const p of prefs) {
    const text = String(p.text || '').trim();
    for (const f of PROFILE_FIELDS) {
      const m = new RegExp('^' + f.label + '：(.+)$').exec(text);
      if (m && m[1].trim()) out[f.field] = m[1].trim();
    }
  }
  return out;
}

function writeProfileField(taskStore, actor, spec, value) {
  if (!value) { taskStore.explicitPrefs.remove({ id: spec.id, ownerId: actor }); return; }
  const text = spec.label + '：' + value;
  const cur = taskStore.explicitPrefs.get(spec.id);
  if (cur && cur.ownerId === actor) {
    taskStore.explicitPrefs.updateText({ id: spec.id, ownerId: actor, text });
  } else {
    taskStore.explicitPrefs.create({ id: spec.id, ownerId: actor, text });
  }
}

export async function GET(request) {
  return readForOwner(request, (actor) => {
    const store = createProfileStore();
    const s = store.get(actor);
    const sceneStore = createSceneStore();
    const sceneInfo = sceneStore.get(actor);
    const scene = sceneInfo.scene;
    const latest = s.observations.length ? s.observations[s.observations.length - 1] : null;
    const minObs = DEFAULT_MIN_OBS;
    const profile = buildPersonProfile({
      signals: latest ? { signals: latest.signals, confidence: 'low' } : null,
      scene,
      observations: s.observations.map((o) => ({ date: o.date, signals: o.signals })),
      selfStatements: s.selfStatements,
      minObs,
    });
    // 关系三层人数（事实计数，非推断）
    let counts = { core: 0, peripheral: 0, stranger: 0 };
    try { counts = createRelationStore().grouped(actor).counts || counts; } catch { /* 无关系库时不伪造 */ }
    const relationSummary = '核心 ' + counts.core + ' 人 · 经常 ' + counts.peripheral + ' 人 · 偶尔 ' + counts.stranger + ' 人';
    // 禁忌条数：复用 taboos 同一去重口径（mergedTabooEntries 计数）
    let tabooCount = 0;
    try { tabooCount = mergedTabooEntries(actor).length; } catch { tabooCount = 0; }
    const tabooSummary = '禁忌 ' + tabooCount + ' 条';
    const userSceneSet = !!sceneInfo.updatedAt;
    const info = { scene, relationSummary, tabooSummary };
    // Muse 四层映射（无分数/等级/置信度）
    const layers = LAYER_DEFS.map((layer) => ({
      key: layer.key,
      name: layer.name,
      values: layer.values.map((v) => {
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
    let prefs = [];
    try { prefs = storeForOwner(actor).explicitPrefs.listByOwner(actor); } catch { prefs = []; }
    const prefValues = (Array.isArray(prefs) ? prefs : []).slice(0, 4).map((p, i) => {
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
    // G1：顶层 userName/identity 从偏好读（「称呼：X」/「身份：X」），未设置为 ''。
    return {
      object: 'profile',
      ...profile,
      layers,
      ...readProfileFields(storeForOwner(actor), actor),
    };
  });
}

// G1：POST ownerWriteSession 写称呼/身份（{userName?, identity?}）——复用 explicitPrefs 既有 set 机制。
// 字符串写入（空串清空=删除偏好）；null 清空；未传不改；其他类型 400。
export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = {};
  try { body = await request.json(); } catch { return NextResponse.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400 }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json(errorBody('demo.invalid_input', 'body 需为 {userName?, identity?}'), { status: 400 });
  }
  const picked = {};
  for (const f of PROFILE_FIELDS) {
    const raw = body[f.field];
    if (raw === undefined) continue;
    if (raw === null) { picked[f.field] = ''; }
    else if (typeof raw === 'string') { picked[f.field] = raw.trim().slice(0, 50); }
    else return NextResponse.json(errorBody('demo.invalid_input', f.field + ' 需为字符串'), { status: 400 });
  }
  for (const f of PROFILE_FIELDS) {
    if (!(f.field in picked)) continue;
    writeProfileField(storeForOwner(session.actor), session.actor, f, picked[f.field]);
  }
  return NextResponse.json(
    { object: 'profile', ...readProfileFields(storeForOwner(session.actor), session.actor) },
    { headers: session.headers },
  );
}
