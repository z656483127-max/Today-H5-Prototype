// Collector 契约 + 数据源注册表（H5 极限版）
// 契约：docs/plan/collect-h5-limit.md（H5 能采全采 / 原生接口全预留 / 前端必须有 mock）
// 铁律：只做接口与注册，不实现原生采集；旁路开关默认关。

export const COLLECTOR_KINDS = ['h5', 'native', 'mock'];
export const STATUSES = ['active', 'unavailable', 'permission_required', 'reserved'];

// 数据源注册表（全量登记；native 仅预留占位，不实现采集）
export const SOURCES = [
  // ---- H5 能采（实现） ----
  { id: 'chat', name: '对话', kind: 'h5', capabilities: ['read'], status: 'active', note: '' },
  { id: 'memory', name: '记忆', kind: 'h5', capabilities: ['read'], status: 'active', note: '' },
  { id: 'task', name: '任务', kind: 'h5', capabilities: ['read'], status: 'active', note: '' },
  { id: 'calendar', name: '日历', kind: 'h5', capabilities: ['read'], status: 'active', note: 'H5 只读+手动同步；双向同步为原生能力' },
  { id: 'file', name: '文件', kind: 'h5', capabilities: ['read', 'upload'], status: 'active', note: 'H5 上传；本地文件监听为原生能力' },
  { id: 'voice', name: '语音', kind: 'h5', capabilities: ['read'], status: 'active', note: 'H5 麦克风录音；后台录音/通话为原生能力' },
  { id: 'device', name: '设备（基础）', kind: 'h5', capabilities: ['read'], status: 'active', note: 'UA/屏幕/时区；电量/网络/定位为原生能力' },
  { id: 'mcp', name: 'MCP', kind: 'h5', capabilities: ['read'], status: 'active', note: 'H5 走 HTTP MCP；本地进程 MCP 为原生能力' },
  // ---- mock（演示/手动录入） ----
  { id: 'health', name: '健康（演示）', kind: 'mock', capabilities: ['read', 'manual'], status: 'active', note: 'H5 手动录入+演示数据（simulated:true）；HealthKit/Health Connect 为原生能力' },
  // ---- native（仅预留，不实现） ----
  { id: 'health-connect', name: '健康（设备）', kind: 'native', capabilities: ['read'], status: 'reserved', note: '原生专属（HealthKit/Health Connect），H5 不可用，即将支持' },
  { id: 'phone-call', name: '电话通话', kind: 'native', capabilities: ['read'], status: 'reserved', note: '原生专属（通话记录/实时转写），H5 不可用' },
  { id: 'screen-history', name: '屏幕历史', kind: 'native', capabilities: ['read'], status: 'reserved', note: '原生专属（无障碍屏幕历史），H5 不可用' },
  { id: 'notification-read', name: '通知读取', kind: 'native', capabilities: ['read'], status: 'reserved', note: '原生专属（通知监听），H5 不可用' },
  { id: 'background-sync', name: '后台保活采集', kind: 'native', capabilities: ['sync'], status: 'reserved', note: '原生专属（后台保活），H5 不可用' }
];

const byId = new Map(SOURCES.map(s => [s.id, s]));

export function getSource(id) { return byId.get(String(id || '')) ?? null; }

// 数据源列表（前端数据源管理页消费）
export function listSources({ kind, status } = {}) {
  return SOURCES.filter(s =>
    (!kind || s.kind === kind) && (!status || s.status === status)
  ).map(s => ({ ...s }));
}

// Collector 契约（所有源实现同一接口；本文件只定义形状与校验，不实现采集）
export function validateCollector(c) {
  const errors = [];
  if (!c || typeof c !== 'object') return { ok: false, code: 'collector.invalid', errors: ['not an object'] };
  if (typeof c.id !== 'string' || !c.id) errors.push('id required');
  if (!COLLECTOR_KINDS.includes(c.kind)) errors.push('kind must be h5/native/mock');
  if (!Array.isArray(c.capabilities)) errors.push('capabilities must be array');
  if (typeof c.probe !== 'function') errors.push('probe() required');
  if (typeof c.collect !== 'function') errors.push('collect(cursor) required');
  if (c.kind === 'native' && typeof c.collect === 'function') {
    // 原生源本批只预留：collect 可以存在但必须显式 throw/标注未实现
    errors.push('native collectors are reserved: collect() must not be implemented in this batch');
  }
  return errors.length ? { ok: false, code: 'collector.invalid', errors } : { ok: true };
}

// 注册表快照（含统计位；lastCollectedAt/itemCount 由采集状态模块回填）
// A5/G7：`active` 只给「真 probe 成功且拿得出真实证据（今日计数>0 或 30 天内有最近采集时间）」的源；
// 未接的 device/MCP、探测失败、或读面可用但今日 0 条且无采集时间 → 不再冒充 active。
// native 仍 reserved；mock（健康·演示）按原标注保留（不参与真实采集声明）。
const EVIDENCE_WINDOW_MS = 30 * 86400000;
export function snapshotSources(stats = {}, probes = {}) {
  const now = Date.now();
  return SOURCES.map(s => {
    const st = stats && typeof stats === 'object' ? (stats[s.id] || {}) : {};
    const p = probes && typeof probes === 'object' ? probes[s.id] : null;
    const itemCount = Number(p && p.itemCountToday !== undefined ? p.itemCountToday : (st.itemCount ?? 0)) || 0;
    const lastCollectedAt = (p && p.lastCollectedAt) ?? st.lastCollectedAt ?? null;
    const lastMs = lastCollectedAt ? Date.parse(lastCollectedAt) : NaN;
    const hasEvidence = itemCount > 0 || (Number.isFinite(lastMs) && now - lastMs <= EVIDENCE_WINDOW_MS);
    let status = s.status;
    let note = s.note || '';
    if (s.kind === 'reserved' || s.status === 'reserved') {
      status = 'reserved';
    } else if (s.kind === 'mock') {
      status = s.status === 'active' ? 'active' : (s.status || 'unavailable');
    } else if (p && typeof p === 'object') {
      if (p.status && p.status !== 'active') status = p.status;
      else status = hasEvidence ? 'active' : 'unavailable';
      if (p.note) note = p.note;
    } else {
      // 没有 probe 结果：不按静态声明报 active（sources 路由必须真 probe 后再传入 probes）。
      status = 'unavailable';
      note = note ? note + '；未经本次真实探测，不标 active' : '未经本次真实探测，不标 active';
    }
    if (s.kind !== 'mock' && status === 'unavailable' && p && p.status === 'active' && !hasEvidence) {
      note = (note ? note + '；' : '') + '读面可用但今日 0 条且无最近采集时间，不标 active';
    }
    return {
      ...s,
      status,
      note,
      lastCollectedAt,
      itemCount,
    };
  });
}
