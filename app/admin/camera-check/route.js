import { ADMIN_PAGE_HEADERS, adminPageGuard, adminShell } from '../view.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const guard = adminPageGuard(request, '/admin/camera-check');
  if (guard.response) return guard.response;
  const body = `
    <section class="admin-card">
      <h2>摄像头快照</h2>
      <p>仅用于检验权限、上传和清理。开启后约每秒上传一帧，最多保存 120 帧，不进行视觉识别。请使用测试画面。</p>
      <video id="framePreview" muted playsinline style="display:block;width:320px;max-width:100%"></video>
      <button type="button" id="frameStart">开启摄像头</button>
      <button type="button" id="frameStop">停止采集</button>
      <button type="button" id="frameClear">清理本账号画面</button>
      <p id="frameStatus" role="status" aria-live="polite">未开启</p>
    </section>
    <script src="/video-frames.js"></script>
    <script>
      (() => {
        const byId = id => document.getElementById(id);
        async function request(method, body) {
          const response = await fetch('/api/tomorrow/voice/frames', {
            method,
            credentials: 'same-origin',
            headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body)
          });
          const result = await response.json().catch(() => ({}));
          return { ...result, ok: response.ok && result.ok === true };
        }
        const capture = window.createTomorrowFrameCapture({
          video: byId('framePreview'),
          onStatus: text => { byId('frameStatus').textContent = text; },
          upload: frame => request('POST', frame),
          remove: () => request('DELETE')
        });
        byId('frameStart').addEventListener('click', capture.start);
        byId('frameStop').addEventListener('click', capture.stop);
        byId('frameClear').addEventListener('click', capture.clear);
      })();
    </script>`;
  return new Response(adminShell({ title: '摄像头采集验证', username: guard.admin.username, body, active: '/admin' }),
    { headers: ADMIN_PAGE_HEADERS });
}
