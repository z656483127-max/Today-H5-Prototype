process.env.TZ = 'Asia/Shanghai';
// C1：最早设 umask，后面任何模块新建的数据文件都是 0600（已有文件由 instrumentation.js 收紧）
if (process.env.TOMORROW_DATA_HARDEN !== '0' && process.platform !== 'win32') process.umask(0o077);
// server.js —— 3701 custom server：Next.js + /api/voice/ws 升级代理到语音桥（8091）
const { createServer } = require('node:http');
const { parse } = require('node:url');
const { logRelease } = require('./app/api/health/release.cjs');
const loopWatch = require('./server/tomorrow/loopWatch.cjs');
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

app.prepare().then(async () => {
  // B1（2026-12-08）：gzip 快路径在 Next/middleware 之前直接 writeHead，CSP 头必须在这里单独补；
  // 策略文本与 next.config.mjs 的 PAGE_CSP 用同一份（运行时读取，防两处漂移；页面 CSP 不能只靠 Next）。
  const { PAGE_CSP } = await import('./next.config.mjs');
  // P0 G2：gzip 快路径在 Next/middleware 之前直接 writeHead，必须自己验会话；
  // 只检查 cookie 是否存在会让「已注销但手里还有旧 cookie」继续拿到产品页。
  // 账号模式用 authn 的 authenticateRequest（DB 会话校验）；demo 模式保持原 cookie 入口。
  let authenticateRequest = null;
  if (process.env.TOMORROW_AUTHN_ENABLED === '1') {
    ({ authenticateRequest } = await import('./server/tomorrow/authn/index.js'));
  }
  const gzipSessionAllowed = (req, hasSessionCookie) => {
    if (!authenticateRequest) return hasSessionCookie;
    try {
      const probe = new Request('http://127.0.0.1:' + port + (req.url || '/'), {
        headers: { cookie: String(req.headers.cookie || '') },
      });
      return authenticateRequest(probe).ok === true;
    } catch {
      return false;
    }
  };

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
    // cookie 存在性只是入口条件；账号模式还必须验 DB 会话（见 gzipSessionAllowed）。
    const hasSessionCookie = /(?:^|;\s*)tomorrow_session=/.test(String(req.headers.cookie || ''));
    if (hasSessionCookie && gzipSessionAllowed(req, hasSessionCookie) && req.method === 'GET' && (reqPath === '/tomorrow.html' || reqPath === '/tomorrow-muse.html') && /gzip/.test(accept)) {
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
    // 基座补全 #4：3~9 点之间台账里今天还没成功过就跑（3 点恰好重启/宕机也会补上；今天已成功不重复）
    if (loopWatch.nightlyDue({ now: now.getTime(), lastAttemptDay: nightlyLastRunDay })) {
      const dayKey = loopWatch.dayKeyOf(now.getTime());
      {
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

  // 基座补全 #4 回路看门：每 10 分钟查一次台账，停摆（太久没打点）/ 连败（≥3）的回路告警；同一条 6 小时最多报一次。
  // 2026-12-11 交接 §9：保留 console.error，同时落 data/loop-alerts.json（滚动）并按 LOOP_ALERT_WEBHOOK 推送。
  const loopAlertAt = new Map();
  setInterval(() => {
    try {
      for (const bad of loopWatch.staleLoops()) {
        const last = loopAlertAt.get(bad.name) || 0;
        if (Date.now() - last < 6 * 60 * 60 * 1000) continue;
        loopAlertAt.set(bad.name, Date.now());
        console.error(`[loop-watch] ${loopWatch.alertLine(bad)}`);
        loopWatch.reportLoopAlert(bad).catch(() => { /* 告警落盘/推送失败不影响看门 */ });
      }
    } catch (_) { /* 看门本身失败不影响服务 */ }
  }, 10 * 60 * 1000).unref();

  // 早晚简报定时任务（DSH 2026-12-05 第4轮；2026-12-10 稳定性线去掉开关耦合）：默认启动，
  // 独立开关 BRIEF_JOBS=0 才关闭（MANAGE_BYPASS=1 仍兼容启用）——
  // 此前门控是 `MANAGE_BYPASS=1 || BRIEF_JOBS=1`，线上两项都 0 时循环根本不启动，早晚报静默不生成。
  // 每 60s 检查本地 08:00（早报）/ 21:00（晚报）窗口，调用 briefJobs.runBriefJobsTick 直接生成，
  // 不经 HTTP（部署入口少一份 token/路由依赖）。幂等由 store.lastRunDay 保证：
  // 同一天同 actor 同 kind 只生成一次——重复 tick、进程重启后重跑都命中 duplicate:true 不重复写。
  if (process.env.BRIEF_JOBS !== '0' || process.env.MANAGE_BYPASS === '1') {
    const briefTick = () => {
      Promise.all([
        import('./server/tomorrow/application/briefJobs.js'),
        import('./server/tomorrow/pushGuardian.js').catch(() => null),
      ]).then(([briefJobs, guardian]) => {
        let actors = [];
        try { actors = guardian && typeof guardian.listActors === 'function' ? guardian.listActors(process.env) : []; } catch (_) { actors = []; }
        const tick = briefJobs.runBriefJobsTick({ now: Date.now(), env: process.env, actors });
        if (tick.skipped === 'out_of_window') return;
        console.log(`[guardian] 早晚简报（${tick.kind}）：actors=${actors.length} 新生成=${tick.generated} 幂等=${tick.duplicates} 跳过=${tick.skipped} 失败=${tick.failed}`);
      }).catch((err) => {
        console.log(`[guardian] 早晚简报调度失败：${err && err.message ? err.message : err}`);
      });
    };
    setInterval(briefTick, 60 * 1000).unref();
    briefTick();
    console.log('[guardian] 早晚简报调度已启用（默认开，BRIEF_JOBS=0 关闭 / MANAGE_BYPASS=1 兼容；窗口 08:00/21:00，store lastRunDay 幂等）');
  }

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

  // 例程驱动（P0：建了例程到点不跑 → 真执行，DSH 2026-12-05 第5轮）：仅 MANAGE_BYPASS=1 或
  // ROUTINES_TICK=1 时启动；周期默认 60s（ROUTINES_TICK_INTERVAL_MS 可配，<1s 回退默认）。
  // 直连 tickRoutines({all:true}) 全量扫描所有 owner 的到期例程，不经 HTTP（与 briefTick 同一范式，
  // 少一份 token/路由依赖）。幂等由存储/服务层保证：claimDue 锁内原子认领（同一到点只执行一次，
  // 重启后重跑命中已推进状态）；任务动作 id 由 routineTaskIdOf 确定性派生（同例程同天同参数同 id，
  // 重复执行不重复建任务）。
  if (process.env.MANAGE_BYPASS === '1' || process.env.ROUTINES_TICK === '1') {
    import('./server/tomorrow/routines/driver.js').then(({ routinesTickIntervalMs, runRoutinesTick }) => {
      const routinesIntervalMs = routinesTickIntervalMs(process.env);
      const routinesTick = () => {
        const run = runRoutinesTick({ now: Date.now() });
        if (!run.ok) {
          console.log(`[guardian] 例程驱动调度失败：${run.error}`);
          return;
        }
        const totals = run.result && run.result.body && run.result.body.totals;
        if (!totals) return;
        console.log(`[guardian] 例程驱动：owners=${totals.owners} 认领=${totals.claimed} 执行=${totals.executed} 失败=${totals.failed}`);
      };
      setInterval(routinesTick, routinesIntervalMs).unref();
      routinesTick();
      console.log(`[guardian] 例程驱动已启用（MANAGE_BYPASS/ROUTINES_TICK；周期 ${Math.round(routinesIntervalMs / 1000)}s；claimDue 锁内幂等 + routineTaskIdOf 确定性 id）`);
    }).catch((err) => {
      console.log(`[guardian] 例程驱动加载失败：${err && err.message ? err.message : err}`);
    });
  }

  // 任务租约 reaper（DSH 2026-12-05 第6轮 · 任务四件套收尾）：仅 MANAGE_BYPASS=1 或
  // TASK_REAPER_TICK=1 时启动；周期默认 60s（TASK_REAPER_TICK_INTERVAL_MS 可配，<1s 回退默认）。
  // 直连 store.tasks.reapExpiredLeases({now}) 无 actor 全表扫描，把租约过期的 running 任务回收
  // 为 queued + 台账留痕（与 routines 驱动同一范式：直连不经 HTTP，少一份 token/路由依赖）。
  // 回收语义在 store 层（sqlite/json 同口径）；本块只做「60s 一轮」的接线，异常不打死轮询。
  if (process.env.MANAGE_BYPASS === '1' || process.env.TASK_REAPER_TICK === '1') {
    import('./server/tomorrow/taskReaper.js').then(({ reaperTickIntervalMs, runReaperTick }) => {
      const reaperIntervalMs = reaperTickIntervalMs(process.env);
      const reaperTick = async () => {
        const run = await runReaperTick({ now: Date.now() }).catch((e) => ({ ok: false, error: (e && e.message) || String(e) }));
        if (!run.ok) {
          console.log(`[guardian] 任务租约回收调度失败：${run.error}`);
          return;
        }
        const reaped = run.result && run.result.reaped;
        if (typeof reaped === 'number' && reaped > 0) {
          console.log(`[guardian] 任务租约回收：reaped=${reaped} taskIds=${Array.isArray(run.result.taskIds) ? run.result.taskIds.length : 0}`);
        }
      };
      setInterval(reaperTick, reaperIntervalMs).unref();
      reaperTick();
      console.log(`[guardian] 任务租约回收已启用（MANAGE_BYPASS/TASK_REAPER_TICK；周期 ${Math.round(reaperIntervalMs / 1000)}s；无 actor 全表扫描）`);
    }).catch((err) => {
      console.log(`[guardian] 任务租约回收加载失败：${err && err.message ? err.message : err}`);
    });
  }

  server.listen(port, hostname, () => {
    console.log(`> Tomorrow ready on http://${hostname}:${port}（/api/voice/ws → ${VOICE_BRIDGE}）`);
  });
});
