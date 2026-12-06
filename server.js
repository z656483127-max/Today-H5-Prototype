process.env.TZ = 'Asia/Shanghai';
// server.js —— 3701 custom server：Next.js + /api/voice/ws 升级代理到语音桥（8091）
const { createServer } = require('node:http');
const { parse } = require('node:url');
const { logRelease } = require('./app/api/health/release.cjs');
require('@next/env').loadEnvConfig(__dirname);
logRelease(__dirname);
const next = require('next');
const WS = require('next/dist/compiled/ws');
const { WebSocket } = WS;

const dev = process.env.NODE_ENV !== 'production';
const hostname = '0.0.0.0';
const port = Number(process.env.PORT || 3701);
const VOICE_BRIDGE = 'ws://127.0.0.1:8091/api/voice/ws';

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

app.prepare().then(() => {
  // GZIP_STATIC —— public/tomorrow.html 约 1.6MB，Next 不压缩 public 静态文件，
  // 公网首屏要 12-28 秒；这里在 Next 之前直接返回 gzip 版本（~250KB，首屏 2 秒内）。
  const zlib = require('node:zlib');
  const fsMod = require('node:fs');
  const pathMod = require('node:path');
  const gzipCache = new Map();
  // DOWNLOADS_STATIC —— Next 生产模式在启动时枚举 public/，运行期新生成的文件
  // （可视化 H5、导出文件）会 404。这里对 /downloads/* 直接读盘返回，保证对话里刚生成的页面立即可打开。
  const server = createServer((req, res) => {

    const reqPath = (req.url || '').split('?')[0];
    const accept = String(req.headers['accept-encoding'] || '');
    // 登录保护：GZIP 直出绕过了 Next/middleware——必须自己先确认有会话 cookie，
    // 否则「退出登录后刷新」会直接拿到产品页（看起来像自动登录）。
    // cookie 存在性只是入口条件；有效性仍由 middleware/接口各自校验。
    const hasSessionCookie = /(?:^|;\s*)tomorrow_session=/.test(String(req.headers.cookie || ''));
    if (hasSessionCookie && req.method === 'GET' && (reqPath === '/tomorrow.html' || reqPath === '/tomorrow-muse.html') && /gzip/.test(accept)) {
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
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'gzip', 'Content-Length': gz.length, 'Cache-Control': 'no-cache', 'Vary': 'Accept-Encoding' });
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

    // 推送守护定时器（DSH 2026-11-30）：每 5 分钟内部 tick（token 对齐 .env.local GUARDIAN_TOKEN）
  const guardianToken = process.env.GUARDIAN_TOKEN || '';
  // 队列恢复轮询（manage-closeout P1-2）：仅 MANAGE_BYPASS=1 且 GUARDIAN_TOKEN 已配时启动；
  // 首轮 1s、之后 60s——重启后把持久 queued 操作逐条 replay（与 server-3803.js 部署入口同实现，测试断言逐字一致）。
  if(process.env.MANAGE_BYPASS==='1'&&guardianToken){
    let recovering=false;
    const recoverManage=()=>{if(recovering)return;recovering=true;fetch(`http://127.0.0.1:${port}/api/tomorrow/manage/recover`,{method:'POST',headers:{'x-guardian-token':guardianToken}}).then(res=>{if(!res.ok)console.warn('[manage] recovery poll HTTP',res.status);}).catch(error=>console.error('[manage] recovery failed:',error.message)).finally(()=>{recovering=false;});};
    setTimeout(recoverManage,1000).unref();setInterval(recoverManage,60000).unref();
    console.log('[manage] 队列恢复轮询已启用（首轮 1s / 周期 60s）');
  }
  const guardianMs = Number(process.env.GUARDIAN_INTERVAL_MS || 5 * 60 * 1000);
  const guardianTickOnce = () => {
    fetch(`http://${hostname}:${port}/api/tomorrow/push/tick`, {
      method: 'POST',
      headers: { 'x-guardian-token': guardianToken },
    }).catch(() => { /* tick 失败静默，下轮再试 */ });
  };
  setInterval(guardianTickOnce, guardianMs).unref();
  console.log(`> 推送守护：每 ${Math.round(guardianMs / 1000)}s tick（GUARDIAN_TOKEN ${guardianToken ? '已配' : '未配（tick 端点不校验，仅本机可达）'})`);

  // 中回路 hook（DSH 2026-11-30）：每小时打印一次占位计划（bundlePlan 为 ESM，待接入业务写入口）；
  // 夜间重建已接真实执行：下方每天凌晨 3 点调度 POST /api/tomorrow/nightly/run。
  setInterval(() => {
    console.log('[guardian] 中回路 hook 已预留（bundlePlan 待接入业务写入口）；夜间重建已接 /api/tomorrow/nightly/run');
  }, 60 * 60 * 1000).unref();

  // 夜间重建调度（DSH 2026-12-02）：每天凌晨 3 点（本地时间，night 反思窗口内）触发一次
  // /api/tomorrow/nightly/run 真执行重建（写 memory.json + 运行回执）；端点不存在/未配 token 则跳过并记录。
  // /api/tomorrow/nightly/rebuild 仍是只读计划端点，不自动改记忆。
  let nightlyLastRunDay = '';
  const nightlyCheck = () => {
    const now = new Date();
    if (now.getHours() === 3) {
      const dayKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
      if (nightlyLastRunDay !== dayKey) {
        nightlyLastRunDay = dayKey;
        fetch(`http://${hostname}:${port}/api/tomorrow/nightly/run`, {
          method: 'POST',
          headers: { 'x-guardian-token': guardianToken },
        }).then(async (res) => {
          if (res.status === 404) {
            console.log('[guardian] 夜间重建执行跳过：/api/tomorrow/nightly/run 端点不存在');
            return;
          }
          let detail = `HTTP ${res.status}`;
          try {
            const payload = await res.json();
            if (payload && typeof payload.actors === 'number') {
              const wrote = Array.isArray(payload.results)
                ? payload.results.filter((row) => row && row.ok && row.summary && row.summary.builtCount > 0).length
                : 0;
              detail += `（actors=${payload.actors}，本轮写产物 actor=${wrote}）`;
            }
          } catch (_) { /* 响应体非 JSON 时仅记录状态码 */ }
          console.log(`[guardian] 夜间重建执行：${detail}`);
        }).catch((err) => {
          console.log(`[guardian] 夜间重建执行失败：${err && err.message ? err.message : err}`);
        });
      }
    }
  };
  setInterval(nightlyCheck, 60 * 1000).unref();
  nightlyCheck();

  // TCK 今日卡定时预生成（cc 2026-12-06）：仅 TCK_CARD=1 且 TCK_PREGEN=1 时启动；每 60s 看业务时区早/晚窗口
  // （默认 07 / 17 点），为近 3 天用过今天页的人提前备好卡（打开即见）。生成走同一应用服务（auto → 尊重暂停/上限），
  // 同批幂等落在卡片存储的运行留痕里；上一轮没跑完不叠加。
  if (process.env.TCK_CARD === '1' && process.env.TCK_PREGEN === '1') {
    let pregenBusy = false;
    const pregenTick = () => {
      if (pregenBusy) return;
      pregenBusy = true;
      Promise.all([
        import('./server/tomorrow/application/tckPregen.js'),
        import('./server/tck/feature.mjs'),
        import('./server/tck/sources/index.mjs'),
      ]).then(([pregen, feature, sources]) => pregen.runTckPregenTick({ store: feature.defaultTckBundleStore(), collectFacts: sources.collectFacts }))
        .then((tick) => { if (tick.results.length) console.log(`[guardian] TCK 预生成（${tick.slot}）：${JSON.stringify(tick.results)}`); })
        .catch((err) => { console.log(`[guardian] TCK 预生成失败：${err && err.message ? err.message : err}`); })
        .finally(() => { pregenBusy = false; });
    };
    setInterval(pregenTick, 60 * 1000).unref();
    pregenTick();
    console.log('[guardian] TCK 今日卡预生成已启用（TCK_PREGEN；窗口 07:00/17:00 业务时区，运行留痕幂等）');
  }

  server.listen(port, hostname, () => {
    console.log(`> Tomorrow ready on http://${hostname}:${port}（/api/voice/ws → ${VOICE_BRIDGE}）`);
  });
});
