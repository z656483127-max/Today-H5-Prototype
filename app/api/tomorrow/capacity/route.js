import { NextResponse } from 'next/server';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { createSceneStore, SCENES } from '@/server/tomorrow/application/capacity';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { inferCapacity, capacityNoteOf, createCapacityLog } from '@/server/tomorrow/application/capacity';

export const dynamic = 'force-dynamic';

// B2 #49 容量推断端点（规则版，非 user_state）：
// GET readForOwner：由 store 任务计数 + scene（显式通道/场景状态）+ hour 实时推导容量三档（够/紧/满），
//   标注「规则版容量推断·非真实精力感知」；basis 只列输入事实；附 capacityNoteOf（#63 衔接注记，整合批挂接）。
//   只读：不写日志（023_capacity_log.sql 为 SQLite 预留表；JSON 域 createCapacityLog 供后续整合批写入）。
const RULE = '规则版容量推断·非真实精力感知（任务计数+场景纯规则；不读传感器）';
const HONESTY = '满/紧只影响本次呈现形态；不做能力判断（B1:650-653）';

function dayKey(dateLike) {
  if (!dateLike) return null;
  const d = new Date(dateLike);
  if (!Number.isFinite(d.getTime())) return null;
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function sceneOf(request, actor) {
  // 情境链已接通 #38 场景状态端点（x-tomorrow-context 演示头已摘除）
  try {
    const s = createSceneStore().get(actor);
    if (s && SCENES.includes(s.scene)) return { scene: s.scene, sceneSource: 'scene-state' };
  } catch {
    /* 场景状态损坏时不伪造：回退 default */
  }
  return { scene: 'work', sceneSource: 'default' };
}

export function GET(request) {
  return readForOwner(request, (actor) => {
    const now = new Date();
    const hour = now.getHours();
    const tasks = storeForOwner(actor).tasks.list({ limit: 500 }).filter((t) => t && t.taskType === 'plan');
    const today = dayKey(now);
    const pendingCount = tasks.filter((t) => (t.disposition || 'pending') === 'pending' && t.status === 'succeeded').length;
    const todayDoneCount = tasks.filter((t) => t.disposition === 'done' && dayKey(t.createdAt || t.created_at) === today).length;
    const { scene, sceneSource } = sceneOf(request, actor);
    const inferred = inferCapacity({ pendingCount, todayDoneCount, scene, hour });
    if (!inferred.ok) {
      return NextResponse.json(errorBody(inferred.error.code, inferred.error.message), { status: 400 });
    }
    const formHint = capacityNoteOf(inferred.capacity, { form: null });
    // B2C 契约映射（仅返回形状映射层，不动 capacityInfer 纯函数）：
    // Muse 批2 形状 {level:'够'|'紧'|'满', night:boolean}。
    // night=安静时段判定：quietNight 偏好（后端无此字段，用显式偏好文本匹配兜底）+ 22:00–7:00 时段；
    // 无偏好或非该时段 → false（不推断）。旧字段全部保留。
    const CAPACITY_LEVEL_MUSE = { enough: '够', tight: '紧', full: '满' };
    let quietNightPref = false;
    try {
      const prefs = storeForOwner(actor).explicitPrefs.listByOwner(actor);
      quietNightPref = (Array.isArray(prefs) ? prefs : []).some((p) => p && typeof p.text === 'string' && /安静时段|晚上.{0,4}不推|10点后不推|夜里不推/.test(p.text));
    } catch {
      quietNightPref = false;
    }
    const night = quietNightPref && (hour >= 22 || hour < 7);
    let recentLogs = [];
    let logStatus = 'reserved';
    try {
      recentLogs = createCapacityLog().list(actor, 5).entries;
      logStatus = recentLogs.length ? 'json-domain' : 'reserved-empty';
    } catch {
      logStatus = 'reserved-unavailable';
    }
    return {
      object: 'capacity',
      mode: 'rule',
      rule: RULE,
      honesty: HONESTY,
      capacity: inferred.capacity,
      label: inferred.label,
      reason: inferred.reason,
      // FIX-B2C：night 折叠——安静时段 level 输出「低（安静时段）」（与 Muse brainContext 一致），非安静时段才映射够/紧/满。
      level: night ? '低（安静时段）' : (CAPACITY_LEVEL_MUSE[inferred.capacity] || '够'),
      night,
      basis: inferred.basis,
      thresholds: inferred.thresholds,
      derived: {
        tasksTotal: tasks.length,
        pendingCount,
        todayDoneCount,
        scene,
        sceneSource,
        hour,
        today,
        countRule: 'pending=已成功且未处置的任务数；todayDone=已处置且创建日为今天的任务数（演示口径，未做自然日实时过滤）',
      },
      formHint,
      integration: { target: 'briefForm.selectForm', status: 'pending', hook: 'capacityNoteOf', note: '本批不改 briefForm.js；整合批把 formHint 并入 #63 形态选择与理由' },
      log: { table: '023_capacity_log.sql', status: logStatus, recent: recentLogs, writeMode: 'reserved（GET 只读不写）' },
    };
  });
}
