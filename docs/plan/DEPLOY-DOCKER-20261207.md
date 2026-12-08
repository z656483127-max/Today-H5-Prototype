# 部署清单三件（⑩）—— Docker Alpine musl 与会话密钥（2026-12-07）

> 验收口径：① 依赖配置 + 验证说明；② Dockerfile 密钥改 env + 测试；③ 手机截图（见 `C:\todaycap\shots\tc\`）。
> 代码位置：`Dockerfile`、`docker-compose.yml`、`.env.example`、`server/tck/dockerfile-secret.test.mjs`。

## ① Docker Alpine 镜像打包依赖（musl 平台二进制）

**问题**：任务卡第五节——Alpine 镜像（musl libc）上，打包依赖 `esbuild` / `@tailwindcss/node`
（内部用 `lightningcss`）/ Next 的 SWC 编译器都需要与平台匹配的原生二进制；lockfile 若只在
Windows（glibc/win32）环境下生成，容易漏掉 linux/musl 变体，导致 `npm ci` 装不上或运行期才炸。

**现状核实（已通过）**：`package-lock.json` 已包含全部所需平台变体——

| 依赖 | 平台包 | lockfile 状态 |
|---|---|---|
| esbuild 0.25.12 | `@esbuild/linux-x64`（linux-x64 二进制兼容 musl） | ✅ 已登记 |
| @tailwindcss/node 4.3.5 → lightningcss 1.33.0 | `lightningcss-linux-x64-musl` | ✅ 已登记 |
| next 15.5 → SWC | `@next/swc-linux-x64-musl` | ✅ 已登记 |

**依赖配置**：无需改 package.json——npm 会按构建机的平台（linux + libc=musl）从 lockfile 的
optionalDependencies 树里自动挑选上述包（`npm ci` 默认 `--include=optional`）。

**Dockerfile 加固（已加）**：`npm ci` 之后加了一步构建期校验——三个模块真实可加载 +
三个平台二进制文件真实存在，缺一个就在镜像构建期失败（fail-fast，不留到运行期）：
```dockerfile
RUN node -e "require('esbuild')" \
 && node -e "require('@tailwindcss/node')" \
 && node -e "require('lightningcss')" \
 && test -f node_modules/lightningcss-linux-x64-musl/lightningcss.linux-x64-musl.node \
 && test -f node_modules/@next/swc-linux-x64-musl/swc.linux-x64-musl.node \
 && test -x node_modules/@esbuild/linux-x64/bin/esbuild
```

**验证方式（本机当前无 Docker 时的替代路径）**：
1. 有 Docker 的机器：`docker build -t today-replica:local .` —— 构建过 = 校验通过；失败会精确报出缺哪个二进制。
2. 无 Docker：用 Alpine 的 `node:24-alpine` 容器跑一步安装（仍需要 docker 一次）：
   `docker run --rm -v "$PWD":/app -w /app node:24-alpine sh -c "npm ci --omit=dev && node -e \"require('esbuild')\" && node -e \"require('lightningcss')\""`
3. 完全没有 Docker：人工核对 lockfile 三项登记（上表 ✅ 状态为本次核实结果）+ 本机跑
   `node -e "require('esbuild')"`（Windows 二进制，验证模块本身可加载；musl 变体靠 lockfile 登记兜底）。

## ② 会话密钥不硬编码

**改动**：
- `Dockerfile`：删除 `P5_SESSION_SECRET=429f70163c8deab5` 硬编码；启动脚本（CMD）改为——
  - 已注入 `P5_SESSION_SECRET` → 直接使用（生产路径，重启会话不失效）；
  - 未注入 → 用 node 随机生成 16 字节 hex 并打印告警（重启后所有会话失效）。
- `docker-compose.yml`：`P5_SESSION_SECRET=${P5_SESSION_SECRET:-}` 透传（shell 里 `export P5_SESSION_SECRET=<固定值>` 后 `docker compose up`）。
- `.env.example`：新增 `P5_SESSION_SECRET` 说明（生产注入 `openssl rand -hex 16`；不设则演示会话接口 503）。

**验证方式**：
1. 自动测试：`node --test server/tck/dockerfile-secret.test.mjs`（已登记 p5TestFiles）——
   Dockerfile 无硬编码密钥 / CMD 引用 `${P5_SESSION_SECRET}` 且有随机兜底 / compose 透传 / musl 校验步存在。
2. 行为验证（有 Docker）：
   - 未注入：`docker run --rm today-replica:local` → 启动日志出现
     `[warn] P5_SESSION_SECRET 未设置：本次启动已随机生成…`；
   - 注入：`docker run --rm -e P5_SESSION_SECRET=test-secret today-replica:local` → 无告警，
     `GET /api/tomorrow/session` 能正常签发（重启后旧 token 仍有效）。

## ③ 手机实机截图

375×812 移动仿真截图存 `C:\todaycap\shots\tc\`（本卡验收第 3 项，见同批截图清单）。
