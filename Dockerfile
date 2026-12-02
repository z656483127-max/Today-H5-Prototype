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
    TOMORROW_DEMO_ALLOW_REMOTE=1 \
    STORE_BACKEND=sqlite \
    STORE_DATA_DIR=/app/data \
    LEGACY_STORE_DIR=/app/data/legacy

CMD ["node", "server.js"]
