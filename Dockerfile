# M5-4 生产镜像（Next.js build + start，Node 24 = node:sqlite 可用）
FROM node:24-alpine AS base
WORKDIR /app
ENV NODE_ENV=production

# 依赖层
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

# 源码与构建
COPY . .
RUN npm run build

EXPOSE 3000
ENV PORT=3000 HOSTNAME=0.0.0.0
CMD ["npm", "run", "start"]
