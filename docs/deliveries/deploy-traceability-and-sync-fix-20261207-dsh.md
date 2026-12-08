# 部署留痕 + 接口可用性 404 + 中文路径同步修复（2026-12-07 · DSH）

> 基线：master `4314bb5`（本任务开始前 HEAD；工作区干净）。
> 纪律：只读分析 → 修改 → 测试 → 独立提交；只改写域内文件。
> 写域：`middleware.js`（接口层 SCOPED_APIS 登记）、`scripts/ops/**`（部署脚本 + 同步器 + 测试）、
> `server/tomorrow/t25-production-wiring.test.mjs`（按修复更新冻结口径）、
> `server/tomorrow/intent-candidates-authn-gate.test.mjs`（新增）、`package.json` / `scripts/p5-manifest.json`（测试登记）、`docs/**`。
> **未触碰** `server/tomorrow/memory/**`、聊天核心逻辑（cc 的 S2/S3 写域）。

## 0. 三件事一句话

| # | 问题 | 根因 | 修复 |
|---|---|---|---|
| ① | 生产 `POST /api/tomorrow/intent`、`GET /api/tomorrow/candidates` 恒 404 | `middleware.js` 的 `SCOPED_APIS` 未登记 `intent` / `candidates` → 账号模式可用性门禁先 404，根本到不了路由 | 白名单补登记 + 回归测试（authn 模式先过门禁回 401，登录后进路由） |
| ② | 线上 `[tomorrow-release] version:"unknown"`（`TOMORROW_BUILD_SHA` 未设） | demo 不是 git 仓（`release.cjs` 的 git fallback 必失败），旧启动路径也没注入 SHA | `sync-demo.ps1` 解析 `git rev-parse --short HEAD`（fail-closed）→ 写 demo `.env.local` + 进程 env → 重启后校验 banner → 部署清单落盘 |
| ③ | 52 个中文/带圈号文件名的 `docs/evals` 从不进 demo | 手工部署脚本直接消费默认 `git ls-files` 输出；`core.quotepath=true` 把非 ASCII 路径输出成 `"docs/...(八进制转义)"`，拼磁盘路径必失败 | 新增 `scripts/ops/demo-sync.cjs`：`git -c core.quotepath=false ls-files -z` + NUL 切分；同步后逐文件 SHA-256 复核 |

---

## ① 接口可用性 404：intent / candidates

### 1.1 现象（2026-12-07 08:44 本机 3803 只读实测，部署版本 = master `4314bb5`）

```
POST http://127.0.0.1:3803/api/tomorrow/intent     → 404 {"object":"error","code":"authn.route_unavailable"}
GET  http://127.0.0.1:3803/api/tomorrow/candidates → 404 {"object":"error","code":"authn.route_unavailable"}
```

demo `.env.local` 有 `TOMORROW_AUTHN_ENABLED=1`（账号模式），middleware 的可用性门禁先于会话校验执行：
`/api/tomorrow/<name>` 的 `<name>` 不在 `SCOPED_APIS` 且不是候选管线特例 → 直接 404。与 2026-12-06 的
`nightly` 404 同根因（当时提交 `40b94a4` 只登记了 `nightly`）。

影响：`public/tomorrow.html` 的 composer 分流（`/api/tomorrow/intent`）在生产只能回落本地 `wantsPlan` 兜底；
候选回执（`/api/tomorrow/candidates`）永远读不到。

### 1.2 修复（`middleware.js`）

- `SCOPED_APIS` 增加 `'intent'`、`'candidates'`（纯白名单登记，不改任何鉴权/安全规则）。
- `candidateApi` 收窄为 `push` / `push/tick` 两个**非 SCOPED** 路由：candidates 的可用性不再依赖
  `TOMORROW_CANDIDATE_PIPELINE_ENABLED`；开关关时由路由自身返回 `candidate.disabled`（登录后）或
  `authn.unauthorized`（未登录），不再被门禁 404 掩盖。

### 1.3 测试

- 新增 `server/tomorrow/intent-candidates-authn-gate.test.mjs`（3 例）：
  ① 静态冻结 `SCOPED_APIS` 含两个登记项；② 账号模式 POST intent / GET candidates = **401**（不再 404）；
  对照未登记路由仍 404、guardian 内部端点仍 403；③ 候选管线开关 undefined/0/1 三态都不得 404 route_unavailable。
- 更新 `server/tomorrow/t25-production-wiring.test.mjs` 的 middleware 冻结用例（按新口径）：
  `candidates` 已登记 → 开关关闭时无会话 401（旧接线 404）；`push`/`push/tick` 仍由开关控制（关闭时 404
  route_unavailable）；`candidates/`、`candidates/other` 属已登记前缀 → 401；`candidates-extra`、`push*` 等仍 404。
- `server/tomorrow/nightly-authn-gate.test.mjs`（同根因历史回归）保持全绿。
- 定向结果：新增 3 例 + nightly 1 例全绿；t25 19/19 全绿。

### 1.4 诚实边界

- 本任务**未执行 `-Full` 部署**（未重新 build / 未重启运行中的 3803），所以线上此刻仍是旧行为；
  重新部署后生效（部署命令见第 4 节）。
- 语义变化（有意）：账号模式下 `candidates` 未登录从 `404 authn.route_unavailable` 变为 `401 authn.unauthorized`；
  登录后、开关关 = `404 candidate.disabled`（路由自己的业务 404，不再是"路由不可用"）。

---

## ② 部署留痕：`TOMORROW_BUILD_SHA`

### 2.1 现象

demo 启动日志 `view-out.log`（2026-12-07 实测）：

```
[tomorrow-release] {"version":"unknown",...}
```

根因两层：demo-acceptance 不是 git 仓 → `app/api/health/release.cjs` 的 `git rev-parse HEAD` fallback 必然失败；
旧 `sync-demo.ps1` / `start-all.ps1` / watchdog 启动路径也不设置 `TOMORROW_BUILD_SHA`。
后果：线上出问题无法回答"线上是哪个 commit"（full-audit D-9 同一条）。

### 2.2 修复（`scripts/ops/sync-demo.ps1`）

1. **解析**：脚本启动即 `git -C $SRC rev-parse HEAD` + `--short HEAD` + `status --porcelain`（dirty）。
   非 7–40 hex → `exit 1`（fail-closed：部署必须可追溯，不允许 unknown）；dirty 工作区只告警（留痕只到 commit）。
2. **注入**：`-Full` build 成功后、重启前：
   - 把 `TOMORROW_BUILD_SHA=<short>` **幂等写入 demo `.env.local`**（保留其余行/换行风格；重复键去重；值未变不写盘）；
   - 同时 `SetEnvironmentVariable('TOMORROW_BUILD_SHA', ...)` 注入重启进程 env。
   - demo `.env.local` 是 `server-3803.js`（`@next/env` 加载）、`start-all.ps1`、watchdog 三条重启路径的
     共同配置源 → 写这一行后任何重启路径的 banner 都不会再回 unknown。
3. **校验**：重启 + health 200 + 运行态开关校验通过后，解析 `view-out.log` 最后一条
   `[tomorrow-release]` 的 `version`，必须等于本次 `$BUILD_SHA`，否则 `exit 1`（不再"重启完就当成功"）。
4. **留痕清单**：`C:\todaycap\logs\deploy-manifest.json`（最近一次）+ `deploy-manifests.jsonl`（历史追加），
   字段：`source{root,head,shortSha,dirty}`、`release{log,version,verified}`、`sync{copiedFiles,docsEvals{total,copied,
   unchanged,nonAscii,verified}}`、`runtimeSwitches{fingerprint,resolvedPath}`、`deployedAt`。

### 2.3 测试 / 验证

- `scripts/ops/demo-sync.test.mjs` 第 ⑥ 例静态冻结部署接线：`rev-parse --short HEAD` → 7-40 hex fail-closed →
  docs/evals 同步 → 进程 env + `.env.local` 注入 → 重启后 release 校验（失败 `exit 1`）→ manifest/jsonl 留痕。
- `Set-DemoBuildSha` / `Get-LastJsonLine` 以 PowerShell 7 **功能实测**（临时文件，非 demo 真实配置）：
  `added` / `unchanged`（字节不变）/ `updated` / 重复键清理为唯一一行 / 其它配置行与中文注释保留 / 混合换行保留。
- `sync-demo.ps1` 语法以 PowerShell 7 `[Parser]::ParseFile` 校验 OK。

> 环境事实（诚实）：本机未装 PowerShell 7 到 PATH，运维脚本实际由 codex runtime 自带 `pwsh 7.7.0` 运行；
> Windows PowerShell 5.1 对无 BOM 的 UTF-8 中文 `.ps1` 解析不可靠（既有事实，且本次未改脚本编码，
> 不引入新风险）。运行部署脚本请继续用 pwsh 7。

### 2.4 诚实边界

- 本任务**未执行 `-Full`**，线上 banner 目前仍是 `unknown`；部署脚本已就绪，跑一次 `-Full` 后由脚本自身
  校验 `version == HEAD` 并写部署清单。
- `start-all.ps1` / watchdog **不需要改**：它们读取 demo `.env.local` 全量键（`start-all` 逐行 Set、watchdog
  `Resolve-RestartEnv` 以 demo `.env.local` 为底），写入后自动继承。

---

## ③ 中文路径同步：52 个 docs/evals 没进 demo

### 3.1 现象（2026-12-07 实测）

- 主仓 `git -c core.quotepath=false ls-files docs evals` = 284 个 tracked 文件；其中非 ASCII 文件名 **52 个**
  （50 个中文 + 2 个 `③④`/`⑤⑥` 带圈号：`docs/research/full-audit-20261206/full-audit-③④.md` 等）。
- demo 侧缺 52 个 docs/evals 文件，且**恰好等于**这 52 个非 ASCII 文件（ASCII 文件都在）。

### 3.2 根因

手工部署脚本（部署侧 `C:\todaycap\deploy-8t.py` / `deploy-b2.py`）直接消费默认 `git ls-files` 输出：

```
"docs/deliveries/P1-578-\345\244\204\347\220\206\350\256\260\345\275\225-20261207.md"
```

`core.quotepath=true`（git 默认）把非 ASCII 路径输出成 C 风格八进制转义串，脚本把它直接当路径拼到磁盘 →
`os.path.isfile` 恒 false → 52 个文件静默漏同步。

### 3.3 修复

- 新增 `scripts/ops/demo-sync.cjs`：
  - `listTracked()`：`git -C <root> -c core.quotepath=false ls-files -z -- docs evals`，按 NUL 切分，
    路径原样 UTF-8；断言输出中不得残留 `"` 开头或 `\NNN` 八进制转义。
  - `copyTracked()`：逐文件比对 SHA-256，变化才复制；复制后全量复核（missing/mismatched 非空 = fail）。
  - `releaseVersion()`：解析 3803 启动日志最后一条 `[tomorrow-release]` 的 version（配合 ② 的部署后校验）。
  - CLI（stdout 单行 ASCII JSON，供 PowerShell `ConvertFrom-Json` 使用）：`list` / `copy` / `verify` / `release`。
- `scripts/ops/sync-demo.ps1`：每轮同步（含不带 `-Full` 的同步模式）都执行 docs/evals tracked 同步，
  失败 `exit 1`；日志打印 `tracked/copied/unchanged/nonAscii/verified`。
- 明确：同步范围是 `docs/`、`evals/`（此前脚本完全不覆盖这两个目录）；不复制未跟踪垃圾文件。

### 3.4 验证

- 新增 `scripts/ops/demo-sync.test.mjs`（6 例）：
  ① 根因复现（默认 `git ls-files` 输出含八进制转义、直接拼路径必然不存在）；
  ② `listTracked` 原样返回中文/带圈号路径（无引号/转义、只含 docs/evals）；
  ③ `copyTracked` 逐字节复制 + 二次运行全 unchanged + CLI list/copy 契约；
  ④ **真实主仓** docs/evals 全部 tracked（284）复制到临时目录，52 个非 ASCII 文件逐个存在且哈希复核通过；
  ⑤ `releaseVersion` 取最后一条 banner；CLI 版本不匹配/缺日志 `exit 1`；
  ⑥ `sync-demo.ps1` 接线静态冻结。
- 手工实测（真实主仓 → 临时目录，未触碰 demo）：
  `{"ok":true,"total":284,"copied":284,"unchanged":0,"nonAscii":52,"verified":284,"missing":[],"mismatched":[]}`。

### 3.5 诚实边界

- 本任务**未对 demo 目录执行实际同步**（避免在 cc 并行改动期间改部署目录）；下次运行
  `sync-demo.ps1`（哪怕不带 `-Full`）即补齐这 52 个文件，日志会打印 `nonAscii=52 verified=284`。
- 部署侧旧脚本 `deploy-8t.py` / `deploy-b2.py` 位于 `C:\todaycap`（不进 git、不在本任务写域），本次未改；
  **请改用 `scripts/ops/sync-demo.ps1` 作为唯一同步/部署入口**，避免再踩引号转义坑。

---

## ④ 改动文件

| 文件 | 动作 | 说明 |
|---|---|---|
| `middleware.js` | 修改 | `SCOPED_APIS` 补 `intent`/`candidates`；`candidateApi` 收窄为 push 两路由 + 注释说明 |
| `server/tomorrow/intent-candidates-authn-gate.test.mjs` | 新增 | 3 例：静态登记 + authn 401 不再 404 + 管线开关三态 |
| `server/tomorrow/t25-production-wiring.test.mjs` | 修改 | middleware 冻结用例按修复后的口径更新（candidates 已登记 / push 仍开关控制） |
| `scripts/ops/demo-sync.cjs` | 新增 | 中文路径安全的 tracked 同步器 + release banner 解析 + CLI |
| `scripts/ops/demo-sync.test.mjs` | 新增 | 6 例：根因复现/中文路径/复制复核/真实主仓/CLI/release/部署接线冻结 |
| `scripts/ops/sync-demo.ps1` | 修改 | BUILD_SHA fail-closed 解析 + `.env.local`/env 注入 + 重启后 banner 校验 + 部署清单 + docs/evals 同步 |
| `package.json` | 修改 | `p5TestFiles` 登记两个新测试文件 |
| `scripts/p5-manifest.json` | 修改 | 重建 manifest（文件清单/哈希/用例数） |
| `docs/deliveries/deploy-traceability-and-sync-fix-20261207-dsh.md` | 新增 | 本文件 |
| `docs/plan/TCK-DEPLOY-CHECKLIST-20261207.md` | 修改 | 部署单补充 docs/evals 同步 + BUILD_SHA 留痕校验口径 |

## ⑤ 验收命令（部署侧）

```powershell
# 0) 主仓门禁（本任务已跑，见第 ⑥ 节结果）
node scripts/run-p5.cjs

# 1) 部署（唯一入口；含 npm install/build/重启/回归/留痕校验；任一步失败 exit 1）
pwsh -File scripts\ops\sync-demo.ps1 -Full

# 2) 接口（账号模式；<cookie> 用真实登录会话）
curl.exe -s -i -X POST -H 'Content-Type: application/json' -d '{"text":"明天提醒我买菜"}' -b '<cookie>' http://127.0.0.1:3803/api/tomorrow/intent
#   期望：不再是 404 authn.route_unavailable（未登录 401；登录后 200 composer-route）
curl.exe -s -i -b '<cookie>' http://127.0.0.1:3803/api/tomorrow/candidates
#   期望：未登录 401；登录后 200（管线开）或 404 candidate.disabled（管线关）

# 3) 留痕
Select-String -Path 'D:\chatgpt today验证路径\demo-acceptance\view-out.log' -Pattern 'tomorrow-release' | Select-Object -Last 1
#   期望 version == git -C <主仓> rev-parse --short HEAD
Get-Content 'C:\todaycap\logs\deploy-manifest.json'   # source.head / release.verified=true / sync.docsEvals
git -C 'C:\Users\Administrator\Desktop\Today-H5-Prototype' rev-parse --short HEAD

# 4) 中文文件（52 个）
$cn = git -C 'C:\Users\Administrator\Desktop\Today-H5-Prototype' -c core.quotepath=false ls-files docs evals | Where-Object { $_ -match '[^\x00-\x7F]' }
$cn | ForEach-Object { Join-Path 'D:\chatgpt today验证路径\demo-acceptance' ($_ -replace '/','\') } | ForEach-Object { Test-Path -LiteralPath $_ }
#   期望全部 True，且 sync-demo 日志 [docs/evals] ... nonAscii=52 verified=284
```

## ⑥ 验证记录（本轮）

- 定向：`intent-candidates-authn-gate` 3/3；`nightly-authn-gate` 1/1；`t25-production-wiring` 19/19；
  `demo-sync` 6/6；`verify-build` 10/10；`runtime-switches-defaults` 3/3（以实际输出为准）。
- 全量：`node scripts/run-p5.cjs` = 3375 例全绿（0 fail/skip/todo；见提交说明与日志）。
- PS7 `[Parser]::ParseFile(sync-demo.ps1)` OK；`Set-DemoBuildSha`/`Get-LastJsonLine` 功能实测 PASS。
- 真实主仓 docs/evals → 临时目录：284 文件 / nonAscii=52 / verified=284。
- **未做**：未跑 `-Full`（未重新 build、未重启 3803）；未对 demo 目录实际同步 docs/evals；线上行为在部署后生效。
