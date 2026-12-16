process.env.TZ = 'Asia/Shanghai';
process.env.PORT = process.env.PORT || '3803';
// server-3803.js —— 3803 部署入口：主仓 server.js 的部署分支（Next.js + /api/voice/ws 升级代理到语音桥 8091）。
// 由 scripts/ops/sync-demo.ps1 同步到 demo-acceptance；定时任务/轮询块须与 server.js 保持一致
// （server/tomorrow/manage-closeout.test.mjs 对 manage.recover 轮询块有逐字一致断言，防再次漂移）。
const { createServer } = require('node:http');
const { parse } = require('node:url');
const next = require('next');
// 发布核对：启动日志打印构建版本 + 三开关实际值（与主仓 server.js 同口径；
// app/api/health/release.cjs 为共享实现，health ?detail=1 也读同一份）。
const { logRelease } = require('./app/api/health/release.cjs');
require('@next/env').loadEnvConfig(__dirname);
logRelease(__dirname);
const WS = require('next/dist/compiled/ws');
const { WebSocket } = WS;

const dev = process.env.NODE_ENV !== 'production';
const hostname = process.env.BIND_HOST || '0.0.0.0'; // 内测：局域网可访问（内部 fetch 用 127.0.0.1）
const loopback = '127.0.0.1';
const port = Number(process.env.PORT || 3701);
const VOICE_BRIDGE = 'ws://127.0.0.1:8091/api/voice/ws';

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

app.prepare().then(async () => {
  // B1（2026-12-08）：gzip 快路径在 Next/middleware 之前直接 writeHead，CSP 头必须在这里单独补；
  // 策略文本与 next.config.mjs 的 PAGE_CSP 用同一份（运行时读取，防两处漂移；页面 CSP 不能只靠 Next）。
  const { PAGE_CSP } = await import('./next.config.mjs');
  // GZIP_STATIC —— public/tomorrow.html 约 1.6MB，Next 不压缩 public 静态文件，
  // 公网首屏要 12-28 秒；这里在 Next 之前直接返回 gzip 版本（~250KB，首屏 2 秒内）。
  const zlib = require('node:zlib');
  const fsMod = require('node:fs');
  const pathMod = require('node:path');
  const gzipCache = new Map();
  const server = createServer((req, res) => {
    require('./server/tomorrow/runtimeMetrics.cjs').observe(req,res);
    const reqPath = (req.url || '').split('?')[0];
    const accept = String(req.headers['accept-encoding'] || '');
    // 登录保护：GZIP 直出绕过了 Next/middleware——必须自己先确认有会话 cookie，
    // 否则「退出登录后刷新」会直接拿到产品页（看起来像自动登录）。
    // cookie 存在性只是入口条件；有效性仍由 middleware/接口各自校验。
    const hasSessionCookie = /(?:^|;\s*)tomorrow_session=/.test(String(req.headers.cookie || ''));
    if (hasSessionCookie && req.method === 'GET' && reqPath === '/tomorrow.html' && /gzip/.test(accept)) {
      try {
        const file = pathMod.join(__dirname, 'public', reqPath.slice(1));
        if (!gzipCache.has(file)) {
          const buf = fsMod.readFileSync(file);
          gzipCache.set(file, { gz: zlib.gzipSync(buf), ts: fsMod.statSync(file).mtimeMs });
        } else {
          const ts = fsMod.statSync(file).mtimeMs;
          if (gzipCache.get(file).ts !== ts) {
            const buf = fsMod.readFileSync(file);
            gzipCache.set(file, { gz: zlib.gzipSync(buf), ts });
          }
        }
        const gz = gzipCache.get(file).gz;
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'gzip', 'Content-Length': gz.length,
          'Cache-Control': 'no-cache', 'Vary': 'Accept-Encoding',
          'Content-Security-Policy': PAGE_CSP, // B1：主页面 gzip 主路径与 Next 路径同一条 CSP
        });
        res.end(gz);
        return;
      } catch (e) { /* fall through to Next */ }
    }
    const parsedUrl = parse(req.url, true);
    handle(req, res, parsedUrl);
  });

  // WS 升级：用原生 upgrade 事件（原始 socket），转发到语音桥
  const wss = new WS.WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const path = (req.url || '').split('?')[0];
    if (path !== '/api/voice/ws') {
      socket.destroy();
      return;
    }
    try {
      // 转发浏览器头（cookie/origin/x-p5-session）给语音桥——公网穿透下桥靠 cookie 认证、
      // 靠 Origin 白名单校验；不转发则认证必失败（voice.unauthorized）。
      const bridge = new WebSocket(VOICE_BRIDGE, {
        headers: {
          cookie: req.headers.cookie || '',
          origin: req.headers.origin || '',
          'x-p5-session': req.headers['x-p5-session'] || '',
        },
      });
      const timer = setTimeout(() => { socket.destroy(); }, 8000);
      bridge.on('open', () => {
        clearTimeout(timer);
        wss.handleUpgrade(req, socket, head, (client) => {
          client.on('message', (data, isBinary) => {
            if (bridge.readyState === WebSocket.OPEN) bridge.send(data, { binary: isBinary });
          });
          client.on('close', () => { try { bridge.close(); } catch (_) {} });
          client.on('error', () => { try { bridge.close(); } catch (_) {} });
          bridge.on('message', (data, isBinary) => {
            if (client.readyState === WS.WebSocket.OPEN) client.send(data, { binary: isBinary });
          });
          bridge.on('close', () => { try { client.close(); } catch (_) {} });
          bridge.on('error', () => { try { client.close(); } catch (_) {} });
        });
      });
      bridge.on('error', () => { clearTimeout(timer); socket.destroy(); });
    } catch (e) {
      socket.destroy();
    }
  });

  // 四时间尺度回路（G1 2026-12-11）：部署入口只调用一次；所有 setInterval / 首轮 / 开关门控
  // 都登记在 server/tomorrow/loopScheduler.cjs 的到期表里，节拍器内部只有一个 setInterval。
  // 原有 7 条回路的行为（推送守护/夜间补跑/回路看门/早晚简报/今日卡预生成/例程/任务租约）逐条保持不变。
  require('./server/tomorrow/loopScheduler.cjs').startLoopScheduler({ host: loopback, port });
  server.listen(port, hostname, () => {
    console.log(`> Tomorrow ready on http://${hostname}:${port}（/api/voice/ws → ${VOICE_BRIDGE}）`);
  });
});
