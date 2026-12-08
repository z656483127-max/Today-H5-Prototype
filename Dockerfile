# 生产镜像：Node 24（node:sqlite 可用）+ Next.js build + 自定义 server.js
# 持久化：把平台持久卷挂到 /app/data（SQLite 与运行态 JSON 都在这里）
FROM node:24-alpine AS base
WORKDIR /app

ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_OPTIONS=--max-old-space-size=8192

# 依赖层
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev
# ⑩-① Alpine（musl）打包依赖校验：esbuild / @tailwindcss/node→lightningcss 的 linux-x64/musl
# 平台二进制必须真实可加载（lockfile 含 @esbuild/linux-x64、lightningcss-linux-x64-musl、
# @next/swc-linux-x64-musl）；缺失在构建期即失败（fail-fast，不留到运行期/打包期才炸）。
RUN node -e "require('esbuild')" \
 && node -e "require('@tailwindcss/node')" \
 && node -e "require('lightningcss')" \
 && test -f node_modules/lightningcss-linux-x64-musl/lightningcss.linux-x64-musl.node \
 && test -f node_modules/@next/swc-linux-x64-musl/swc.linux-x64-musl.node \
 && test -x node_modules/@esbuild/linux-x64/bin/esbuild

# 源码与构建
COPY . .
RUN npm run build

# 运行期数据目录（卷挂载点）
RUN mkdir -p /app/data /app/data/legacy

EXPOSE 3000

ENV PORT=3000 \
    HOST=0.0.0.0 \
    TZ=Asia/Shanghai \
    TOMORROW_DEMO_ALLOW_REMOTE=1 \
    TOMORROW_DEMO_SESSION=1 \
    STORE_BACKEND=sqlite \
    STORE_DATA_DIR=/app/data \
    LEGACY_STORE_DIR=/app/data/legacy \
    REAL_MODEL_ENABLED=0 \
    NEXT_TELEMETRY_DISABLED=1

# ⑩-② 会话密钥不硬编码：P5_SESSION_SECRET 由部署方注入（docker-compose / Railway 变量）。
# 未注入时启动脚本随机生成并告警——重启后所有既有会话失效；生产必须注入固定密钥。

# 语音桥与主服务同容器：桥监听 127.0.0.1:8091，由 server.js 反向代理 /api/voice/ws。
# VOICE_MAIN_API 必须指向平台注入的 PORT（Railway 默认 3701 会指向死端口）；
# TOMORROW_PUBLIC_ORIGIN 用于桥的 WS Origin 校验，未显式配置时取 Railway 公开域名。
# exec 让 node server.js 成为 PID 1，正确接收 SIGTERM。
CMD ["sh", "-c", "umask 077; if [ -z \"${P5_SESSION_SECRET}\" ]; then export P5_SESSION_SECRET=\"$(node -e \"console.log(require('crypto').randomBytes(16).toString('hex'))\")\"; echo \"[warn] P5_SESSION_SECRET 未设置：本次启动已随机生成，重启后所有会话失效；生产请注入固定密钥。\"; fi; export VOICE_MAIN_API=\"http://127.0.0.1:${PORT:-3000}\"; export TOMORROW_PUBLIC_ORIGIN=\"${TOMORROW_PUBLIC_ORIGIN:-https://$RAILWAY_PUBLIC_DOMAIN}\"; node scripts/voice-bridge/server.mjs & exec node server.js"]
