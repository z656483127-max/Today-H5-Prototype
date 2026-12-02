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
    P5_SESSION_SECRET=429f70163c8deab5 \
    STORE_BACKEND=sqlite \
    STORE_DATA_DIR=/app/data \
    LEGACY_STORE_DIR=/app/data/legacy \
    REAL_MODEL_ENABLED=0 \
    NEXT_TELEMETRY_DISABLED=1

# 语音桥与主服务同容器：桥监听 127.0.0.1:8091，由 server.js 反向代理 /api/voice/ws。
# VOICE_MAIN_API 必须指向平台注入的 PORT（Railway 默认 3701 会指向死端口）；
# TOMORROW_PUBLIC_ORIGIN 用于桥的 WS Origin 校验，未显式配置时取 Railway 公开域名。
# exec 让 node server.js 成为 PID 1，正确接收 SIGTERM。
CMD ["sh", "-c", "export VOICE_MAIN_API=\"http://127.0.0.1:${PORT:-3000}\"; export TOMORROW_PUBLIC_ORIGIN=\"${TOMORROW_PUBLIC_ORIGIN:-https://$RAILWAY_PUBLIC_DOMAIN}\"; node scripts/voice-bridge/server.mjs & exec node server.js"]
