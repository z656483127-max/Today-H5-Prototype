# Today 复刻（H5 + 本地后端）

> 目标：按逆向证据重建 Today 的核心链路：**采集 → 卡片生成 → 批次呈现 → 反馈**。
> 原则：只实现 **A 级（100% 实测确定）** 字段与契约；B/C 级（推断/未知）只留 Port 且默认关闭。

## 快速开始
```bash
npm install
npm run dev          # http://localhost:3000
node scripts/smoke.mjs   # 冒烟测试（需 dev server 运行）
```

## 目录
```
app/                页面与 BFF（api/**/route.js）
components/         卡片渲染器（白名单块）
lib/                前端 API 封装
server/store/       数据层（SQLite 默认；STORE_BACKEND=json 可回退 JSON）
server/pipeline/    确定性卡片投影（S2）
server/domain/      判/分类 Port（B/C，默认关闭）
server/fixtures/    全部来自实测响应（A 级）
scripts/smoke.mjs   冒烟测试
data/app.sqlite     运行时数据库（WAL，git 忽略，可由 fixtures 重建）
```

> 架构注记（COUPLE S1）：采用「渲染不直连公网、同进程 BFF」模式（与 Today 同构）。
> 已知代价（材料警告对我们同样成立）：BFF 与渲染共享进程 = 共享崩溃域，BFF 内存态无法独立扩缩；
> 若未来需要独立部署/观测/限流，按 Today 架构评审建议拆独立 sidecar（交付包 11_架构评审:42-43）。

## 证据规范
- 代码注释标 `EVIDENCE: A|B|C`；A=实测、B=推导、C=未知
- 主链路禁止 import C 级模块
- 新契约必须附 fixture 来源（见 `server/fixtures/`）

## 当前状态（S1–S3）
- 强契约 BFF：batches / briefs / preferences / feature-flags / ws-ticket / feedback / generate
- 今日页读真实批次；生成早报走确定性投影；简报 enabled 有守卫
- 测试：冒烟脚本 `scripts/smoke.mjs`

## 数据层（SQLite）
- 默认后端：`node:sqlite`（`data/app.sqlite`，WAL 模式）；`STORE_BACKEND=json` 可回退 JSON。
- 迁移：`server/data/migrations/*.sql` + `schema_migrations` 表，幂等执行。
- 命令：
  - `node scripts/db-check.mjs` 自检（表/计数/迁移）
  - `node scripts/migrate-json-to-sqlite.mjs` 从 JSON 幂等迁移
  - `node scripts/smoke.mjs` 冒烟（契约 + 页面 + 生成 + 守卫 + parity，断言数随清单增长）
- 对照：`GET /api/diag/store-parity` 校验 SQLite 与 JSON 语义一致。


## 数据来源边界（2026-11-26 清理后）
- **真实契约（A 级）**：/api/today-pages/v2/* · /api/tasks · /api/diaries · /api/memories/overview · /api/health/overview · /api/connectors · /api/devices · /api/channels · /api/agent · /api/pricing/status · /api/config · /api/browser/sessions · /api/files · /api/agent-indicator
- **legacy 原型通道（非逆向）**：/api/chat · /api/state（仅 ChatPanel 使用，已标记 LEGACY-PROTOTYPE）
- **DEMO-ONLY（禁止在真实数据页引用）**：lib/fake.js · lib/demo.js（用于 demo/onboarding/share/settings(model,skills,layout)/routines/profile 的演示部分）
- 检查命令：`node scripts/check-boundaries.mjs`（基线 fake=5 / demo=5 / legacy=2，超基线告警）
