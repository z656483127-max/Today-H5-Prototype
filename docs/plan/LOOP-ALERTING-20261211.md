# 回路告警出口与停用清理（2026-12-11，DSH 接 cc 交接 §9）

> 对应交接文档 `docs/plan/DSH-工程交接-20261211.md` §9 的三条「非开关」：
> ① `[loop-watch]` 错误日志接告警渠道；② 部署后看 `/api/health?detail=1` 的 loops；③ 停用回路时删 `loop-heartbeats.json` 那条。
> 基线：master `6d71867`（45 键已补完、F 线已合）。本文件只说明运维口径，不引入新开关清单变更。

## 1. 告警出口：`[loop-watch]` → 文件 + webhook + health

看门逻辑不变：`server.js` / `server-3803.js` 每 10 分钟调 `loopWatch.staleLoops()`，同一条回路 6 小时最多报一次。
每次「报」现在做三件事（`console.error` 保留，日志文本由 `loopWatch.alertLine()` 统一生成）：

1. **保留** `console.error('[loop-watch] …')`（原有日志/采集不受影响）；
2. **落盘** `data/loop-alerts.json`（滚动保留最近 N 条，原子写）；
3. **可选推送** 配了 `LOOP_ALERT_WEBHOOK` 时 POST 一条 JSON（5s 超时；失败只记录、不重试）。

### 1.1 环境变量（已登记 `docs/env-registry.json`）

| 变量 | 默认 | 说明 |
|---|---|---|
| `LOOP_ALERT_WEBHOOK` | 未设 | webhook URL（http/https）。设置后每次告警 POST 一条 JSON；health 只返回「是否配置」，不返回 URL |
| `LOOP_ALERT_PATH` | `STORE_DATA_DIR/loop-alerts.json`（否则 `cwd/data/loop-alerts.json`） | 告警滚动文件路径 |
| `LOOP_ALERT_MAX` | `200` | 滚动保留条数（钳 1..1000） |

### 1.2 `loop-alerts.json` 形状

```json
{
  "version": 1,
  "updatedAt": "2026-12-11T03:00:00.000Z",
  "alerts": [
    {
      "id": "brief_jobs@2026-12-11T03:00:00.000Z",
      "at": "2026-12-11T03:00:00.000Z",
      "name": "brief_jobs",
      "status": "stale",
      "message": "brief_jobs 45 分钟没跑（上限 20）",
      "ageMin": 45,
      "staleAfterMin": 20,
      "webhook": { "configured": true, "ok": true, "status": 202 }
    }
  ]
}
```

- `status=failing` 的条目用 `failures` + `note`（最多 160 字）代替 `ageMin/staleAfterMin`。
- `webhook` 只在配置了 `LOOP_ALERT_WEBHOOK` 时出现：`{configured, ok, status?, error?}`；`error` 为 `timeout` / `invalid-url` / 网络错误摘要。
- 写盘失败（目录不可写等）不会抛错、不影响回路本身；此时 `reportLoopAlert` 返回 `persisted:false`。
- 该文件是**历史审计**：删/停用回路不会清历史告警；只看「现在坏没坏」请用 `health.alerts.items` 的最新 `at` 或 `loops` 状态。

### 1.3 webhook 请求

```http
POST <LOOP_ALERT_WEBHOOK>
Content-Type: application/json

{"source":"today-loop-watch","text":"[loop-watch] brief_jobs 45 分钟没跑（上限 20）","alert":{ …同文件里的条目… }}
```

5 秒超时；HTTP 非 2xx 记 `ok:false`。没有重试——下一次告警在该回路 6 小时节流之后再发。Webhook 地址视为机密（可能含 token），health 不返回。

## 2. 健康检查：`GET /api/health?detail=1`

需登录（未登录 401）。在原有 `loops` 旁边新增 `alerts`：

```json
{
  "loops": [ { "name": "brief_jobs", "status": "ok", "ageMinutes": 3, … } ],
  "alerts": {
    "updatedAt": "2026-12-11T03:00:00.000Z",
    "cap": 200,
    "count": 1,
    "webhookConfigured": true,
    "items": [ { "name": "brief_jobs", "status": "stale", "message": "…", "at": "…", "webhook": {…} } ]
  }
}
```

- `items` 最新在前，最多 20 条；`count` 是滚动文件里保留的总数（≤ `cap`）。
- `webhookConfigured` 只看 `LOOP_ALERT_WEBHOOK` 是否非空，绝不回显 URL。
- 文件不存在/损坏时返回 `{updatedAt:null, count:0, items:[], …}`，不会让 health 500。

部署后复核（记录）：2026-12-11 部署后已由 cc/lead 实测 `loops` 各回路 `status=ok`；本轮为代码/测试线，未重复登录线上环境。

## 3. 停用回路：删掉心跳台账那条

开关（`BRIEF_JOBS=0`、`MANAGE_BYPASS=0` 等）只让回路停止打点，**旧台账记录仍在**，`/api/health?detail=1` 会一直把它报成 `stale`。停用后执行：

```bash
# 先看会删什么（不写盘）
node scripts/ops/loop-retire.cjs brief_jobs --dry-run

# 删掉 brief_jobs 那条；幂等（本来就不在 = 成功、无需处理）
node scripts/ops/loop-retire.cjs brief_jobs

# 看当前台账与状态
node scripts/ops/loop-retire.cjs --list
```

- 路径解析与 server 一致：`LOOP_HEARTBEAT_PATH` → `STORE_DATA_DIR/loop-heartbeats.json` → `cwd/data/loop-heartbeats.json`；脚本会尝试读取仓库 `.env/.env.local`，已有进程 env 优先。
- 删除后 `loopSnapshot` 里该回路是 `never`（never 不告警），不再报 stale。
- 已知 7 条回路名可直接删；台账里的自定义回路名需加 `--force`。未知名字默认拒绝，防手滑。
- **顺序**：先把开关关掉（否则下次打点会把条目写回来），再 retire。
- `--json` 只输出一行 JSON（退出码 0/1），便于脚本/PowerShell 调用。

## 4. 测试与门禁

- `server/tomorrow/loop-watch.test.mjs`：告警落盘 + 滚动 + 坏路径不抛；webhook 成功/失败/超时/未配置；`retireLoop` 删除（stale→never）/幂等/未知拒绝/dry-run，以及 `loop-retire.cjs --json` 实跑。
- `server/tomorrow/p1-health-initializing.test.mjs`：登录后 `detail=1` 的 `alerts` 字段（count/items/webhookConfigured/updatedAt）。
- `server/tomorrow/data-map.test.mjs`：`loop-alerts.json` 登记为 `system`（无个人内容）。
- 全量：`node scripts/run-p5.cjs`（清单 `scripts/p5-manifest.json` 已按实测用例数刷新）。

## 5. 部署检查清单

1. 需要外部告警时在部署环境设 `LOOP_ALERT_WEBHOOK=<url>`（可选 `LOOP_ALERT_PATH` / `LOOP_ALERT_MAX`）。
2. 重启后确认 `/api/health?detail=1` 返回 `alerts` 字段（登录态），`loops` 各条 `status=ok`。
3. 人为制造一次 stale（或等真实异常）后确认：`data/loop-alerts.json` 新增一条、webhook 收到 POST、health `alerts.items[0]` 可见、`console` 仍有 `[loop-watch]`。
4. 停用某回路后按 §3 retire，再查 health 该条从 `stale` 变 `never`。
