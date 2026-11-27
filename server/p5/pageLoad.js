// P5 控制台真实加载逻辑（组件与本测试共用同一段代码；测试执行的就是它）
export const P5_LOAD = { STATUS: '/api/p5/status', DRY: '/api/p5/dry-run', DEMO: '/api/p5/queue-demo' };

// seqBox 由组件持有（useRef({n:0})）：StrictMode 重复 effect / 快速重试时，
// 旧请求返回后 seqBox.n 已前进 → 旧请求被标 stale，不再发射状态（防竞态）
export async function loadP5(fetchJson, seqBox, emit) {
  const my = ++seqBox.n;
  const e = (s) => { if (seqBox.n === my) emit(s); };
  e({ kind: 'loading' });
  try {
    const [sr, dr, qr] = await Promise.all([
      fetchJson(P5_LOAD.STATUS), fetchJson(P5_LOAD.DRY), fetchJson(P5_LOAD.DEMO),
    ]);
    if (seqBox.n !== my) return { kind: 'stale' };
    if (!sr.ok || !sr.body || !sr.body.p5) throw new Error('status HTTP ' + sr.status);
    if (!dr.ok || !dr.body || !Array.isArray(dr.body.results)) throw new Error('dry-run HTTP ' + dr.status);
    let demo;
    if (qr.ok) demo = { kind: 'ready', body: qr.body };
    else if (qr.status === 401) demo = { kind: 'session-required', status: qr.status };
    else demo = { kind: 'failed', status: qr.status };
    e({ kind: 'ready', status: sr.body, dry: dr.body, demo });
    return { kind: 'ready' };
  } catch (err) {
    if (seqBox.n !== my) return { kind: 'stale' };
    e({ kind: 'error', error: String((err && err.message) || err) });
    return { kind: 'error' };
  }
}