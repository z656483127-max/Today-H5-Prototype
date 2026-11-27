// P5 控制台真实加载逻辑（组件与本测试共用同一段代码；测试执行的就是它）
export const P5_LOAD = { STATUS: '/api/p5/status', DRY: '/api/p5/dry-run', DEMO: '/api/p5/queue-demo' };

// queue-demo 成功响应结构校验：ready 前必须能渲染（followPath/cancelPath 均为对象）
export function normalizeDemo(qr) {
  if (!qr) return { kind: 'failed', status: 0, reason: 'no-response' };
  if (!qr.ok) {
    if (qr.status === 401) return { kind: 'session-required', status: 401 };
    return { kind: 'failed', status: qr.status, reason: 'http-' + qr.status };
  }
  const b = qr.body;
  const shapeOk = !!b && typeof b === 'object' && !Array.isArray(b)
    && !!b.followPath && typeof b.followPath === 'object'
    && !!b.cancelPath && typeof b.cancelPath === 'object';
  if (!shapeOk) return { kind: 'failed', status: 200, reason: 'invalid-body' };
  return { kind: 'ready', status: 200, body: b };
}

// seqBox 由组件持有（useRef({n:0})）：请求竞态守卫（旧请求 stale 不发射）
// ctl 由组件持有（useRef({active:true})）：组件卸载守卫（卸载后不再 setState）
// 两者是不同问题：竞态=同挂载内新请求覆盖旧请求；卸载=组件已不在但仍收到响应
export async function loadP5(fetchJson, seqBox, emit, ctl) {
  const my = ++seqBox.n;
  const stillActive = () => !ctl || ctl.active !== false;
  const e = (s) => { if (seqBox.n === my && stillActive()) emit(s); };
  e({ kind: 'loading' });
  try {
    const [sr, dr, qr] = await Promise.all([
      fetchJson(P5_LOAD.STATUS), fetchJson(P5_LOAD.DRY), fetchJson(P5_LOAD.DEMO),
    ]);
    if (seqBox.n !== my) return { kind: 'stale' };
    if (!stillActive()) return { kind: 'cancelled' };
    if (!sr.ok || !sr.body || !sr.body.p5) throw new Error('status HTTP ' + sr.status);
    if (!dr.ok || !dr.body || !Array.isArray(dr.body.results)) throw new Error('dry-run HTTP ' + dr.status);
    const demo = normalizeDemo(qr);
    e({ kind: 'ready', status: sr.body, dry: dr.body, demo });
    return { kind: 'ready' };
  } catch (err) {
    if (seqBox.n !== my) return { kind: 'stale' };
    if (!stillActive()) return { kind: 'cancelled' };
    e({ kind: 'error', error: String((err && err.message) || err) });
    return { kind: 'error' };
  }
}