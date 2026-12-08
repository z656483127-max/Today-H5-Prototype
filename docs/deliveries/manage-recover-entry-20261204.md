# P1-2 修复：3803 部署入口补齐 manage.recover 轮询（2026-12-04）

## 一、根因

- 线上 3803 实际运行的是 `D:\chatgpt today验证路径\demo-acceptance\server-3803.js`（PID 28680，`commandLine` 已核），
  它是主仓 `server.js` 的 3803 部署分支；主仓此前**未跟踪** `server-3803.js`。
- manage-closeout（#11）只在 `server.js` 里加了 `manage.recover` 轮询（1s 首轮 + 60s 周期，开关 `MANAGE_BYPASS=1` + `GUARDIAN_TOKEN`）。
- `scripts/ops/sync-demo.ps1` 的根文件复制清单里**已有** `server-3803.js`，但主仓根没有该文件（`Copy-Item` 跳过），
  因此 demo 的部署入口从未随 `server.js` 更新：09:05:29 demo 已 rebuild 出 `/api/tomorrow/manage/recover` 路由、
  09:05:45 重启进程，但跑的仍是 03 号 04:44 的旧入口——开 `MANAGE_BYPASS=1` 也不会自动恢复队列。

## 二、改动（主仓，写域内）

1. **新增主仓根 `server-3803.js`**：= 现部署版全文 + `server.js` 同款 recover 轮询块
   （`if(process.env.MANAGE_BYPASS==='1'&&guardianToken)`、`POST http://127.0.0.1:${port}/api/tomorrow/manage/recover`、
   `setTimeout(recoverManage,1000)` 首轮 + `setInterval(recoverManage,60000)`、in-flight 去重、`unref()`）。
   文件头注明它由 `sync-demo.ps1` 同步、轮询块须与 `server.js` 一致。同步脚本无需改动（根文件清单已含该名字）。
2. **`server.js`**：轮询块补可观测日志——启用时 `[manage] 队列恢复轮询已启用（首轮 1s / 周期 60s）`；
   非 2xx 时 `[manage] recovery poll HTTP <status>`（此前 404/503 静默，恰是本 bug 不可见的原因之一）。
   原有 4 条源码级断言匹配串保持不变。
3. **`server/tomorrow/manage-closeout.test.mjs`**：新增 1 个测试——`server-3803.js` 必须含同一开关/端点/1s/60s，
   且**与 `server.js` 的 recover 轮询相关行逐字一致**；入口缺失或再次分叉即失败（防止此类漂移复发）。

## 三、验证

| 验证 | 结果 |
|---|---|
| `node --test server/tomorrow/manage-closeout.test.mjs` | **21/21 pass**（含新增部署入口断言） |
| `node --check server.js` / `node --check server-3803.js` | 通过 |
| 行为验证 ON：`PORT=3813 MANAGE_BYPASS=1 GUARDIAN_TOKEN=probe-guardian-token node server-3803.js`（dev 模式，隔离端口） | 日志出现 `[manage] 队列恢复轮询已启用（首轮 1s / 周期 60s）`；随后 `POST /api/tomorrow/manage/recover 200 in 1558ms`（轮询真实发出） |
| 行为验证 OFF：同命令去掉 `MANAGE_BYPASS` | 无任何 `[manage]` / `manage/recover` 日志（不启动轮询） |

原始输出：`C:\Users\Administrator\AppData\Local\Temp\p12-verify\{on.out.log,off.out.log}`（本机临时证据，不入库）。

## 四、部署（未在本次写域内执行，待统一操作）

demo 的 `.next` 已含 recover 路由（`app-paths-manifest.json` 有 `"/api/tomorrow/manage/recover/route"`），**不需要 rebuild**：

1. `powershell -ExecutionPolicy Bypass -File scripts/ops/sync-demo.ps1`（只同步根文件，其中含 `server-3803.js`）
2. 重启 3803 进程（停 PID 28680，按 `start-all.ps1` 方式带 demo `.env.local` 环境启动）
3. 启用轮询需在 demo `.env.local` 写入 `MANAGE_BYPASS=1` 与 `GUARDIAN_TOKEN`（当前缺，生产仍默认关）；
   写入后重启，日志应出现上述启用行，且 `POST /api/tomorrow/manage/recover` 周期可见。

## 五、未做 / 边界

- 未写入 `D:\chatgpt today验证路径\demo-acceptance`（本次写域限定主仓），未重启线上 3803，未实测公网/真机。
- 未改 `application/manage.js` 的 `recover()` 与 `/api/tomorrow/manage/recover` 路由（本批仅入口接线，服务层已在 #11 覆盖）。
- `server-3803.js` 与 `server.js` 仍是两份文件（历史原因：端口/BIND_HOST/loopback 差异）；本批未合并为单源，
  仅用测试锁住 recover 轮询块。其他定时器若继续分叉，需后续统一。
