# TCK 往期简报接口契约（DSH → cc，2026-12-10 C2）

给明天页「往期简报」区用：`GET /api/tomorrow/tck/batches`（最近 N 批，按 dayKey+slot 分组成期）。
本文是**稳定契约**：字段只增不改，排序/分页语义不变。基线 `master 97acf0e`，分支 `feat/c1c2-batches`。

## 1. 接口

```
GET /api/tomorrow/tck/batches?limit=7&cursor=<不透明游标>
```

| 项 | 说明 |
|---|---|
| 开关 | `TCK_CARD` 关 = `404 {code:'tck.disabled'}`，零读（不碰会话/存储），与 `/tck/today` 同口径 |
| 权限 | owner 会话（`x-p5-session` 或 Cookie，同今天页）；未登录 `401`；中间件 `SCOPED_APIS` 已含 `tck`（无需另登记） |
| 缓存 | 响应 `Cache-Control: private, no-store`（随生成变化，不要 CDN 缓存） |

### 请求参数

| 参数 | 类型 | 缺省 | 约束 |
|---|---|---|---|
| `limit` | 整数 | `7` | 1..50；超过 50 按 50（响应里的 `limit` 是**实际生效值**）；`0`/负数/小数/非数字 → `400 tck.invalid_limit`；空串视为缺省 |
| `cursor` | 字符串 | 无 | 上一页返回的 `nextCursor` 原样回传（不透明 base64url）；非法 → `400 tck.invalid_cursor`；空串视为第一页 |

## 2. 响应（200）

```json
{
  "object": "tckBatches",
  "limit": 7,
  "total": 5,
  "hasMore": true,
  "nextCursor": "eyJkIjoiMjAyNi0xMi0zMSIsInMiOiJldmVuaW5nIiwidCI6IjIwMjYtMTItMzFUMTI6MTA6MDAuMDAwWiJ9",
  "items": [
    {
      "dayKey": "2026-12-31",
      "slot": "evening",
      "batchId": "9f2c4a1d8e6b4c0a",
      "at": "2026-12-31T12:10:00.000Z",
      "current": false,
      "count": 3,
      "cards": [
        {
          "hash": "AbCd…（64 位，取包 GET /api/tomorrow/tck/bundle/<hash>）",
          "cardId": "card.tck.2026-12-31.0",
          "title": "房租别再拖了",
          "why": "这周还没付，房东催过一次",
          "kind": "task",
          "createdAt": "2026-12-31T12:10:00.000Z",
          "hidden": false
        }
      ]
    }
  ]
}
```

### 字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `items[]` | 数组 | 一期 = 一个 `(dayKey, slot)` 批次，**最新一批在前** |
| `items[].dayKey` | `'YYYY-MM-DD'` | 业务日（Asia/Shanghai 切日，与今天页 `dayKey` 同一口径） |
| `items[].slot` | `'morning' \| 'evening' \| null` | 早/晚批；`null` = 更早版本写入、没有批次槽位 |
| `items[].batchId` | `string \| null` | 该期批次号（= 生成任务的 jobId）；`null` = 没有批次字段的旧记录 |
| `items[].at` | ISO 时间 | 该期**最新一张卡**的生成时间（排序键，也用于「昨天 20:15」这类展示） |
| `items[].current` | boolean | `true` = 这一期就是**今天页现在展示的那批**（见 §4） |
| `items[].count` | number | `cards.length`（该期卡片数） |
| `items[].cards[]` | 数组 | 卡片摘要，按**生成顺序**（旧→新） |
| `cards[].hash` | string | 取包指纹（今天页同一个口，本人才能取） |
| `cards[].cardId` | `string \| null` | 卡 manifest id |
| `cards[].title` | `string \| null` | 卡名（标题） |
| `cards[].why` | `string \| null` | 一句话依据（今天页同一字段，≤160 字） |
| `cards[].kind` | `string \| null` | 选题类型（`task`/`unresolved`/…，生成侧给什么就什么） |
| `cards[].createdAt` | ISO 时间 | 单卡写入时间 |
| `cards[].hidden` | boolean | 该卡当时被标「不想看 / 已处理」→ `true`（历史保留，见 §4） |
| `total` | number | 本人**全部期数**（不受 `limit`/`cursor` 影响，可展示「共 N 期」） |
| `hasMore` | boolean | 还有更早的期 |
| `nextCursor` | `string \| null` | 下一页游标；`hasMore:false` 时为 `null` |

## 3. 排序与分组口径（不要自己重排）

1. **分组**：同一 `(dayKey, slot)` 归一期。同一天早/晚是两期；跨天不合并（12-31 与 01-01 各一期）。
2. **同组多批**（同日同槽手动刷新、或预生成后又页面生成）：一期只给**该组最新一批**——与今天页「只展示最新一批」同口径，旧批不出现在往期里。
3. **排序**：`at` 倒序（最新在前）；`at` 相同时 `dayKey` 倒序，再 `slot` 晚→早（`evening` 在 `morning` 前）。稳定可复现。
4. **分页**：`cursor` 是 keyset 游标（`dayKey+slot+at`），不是偏移。翻页期间又生成了新批，旧游标**不会重复也不会漏**（新批只会出现在第一页）。
5. 无往期数据 = `200` + `items: []`（**不是 404**，不要当错误处理）。

## 4. 页面接线建议（cc）

- **别重复渲染今天这批**：过滤 `current === true` 即可——它正是今天页 `#tckToday` 已经显示的那批（含「今天 09:05 早批在晚上变成往期」的情况：那时今天页换成晚批，早批的 `current` 自动变 `false`，自然落到往期第一行）。
- **文案**：`slot==='morning'` → 早间简报 / `evening` → 晚间简报（参考 Today「昨天 晚间简报」）；`dayKey` 同日 → 「今天」、前一日 → 「昨天」，更早显示 `M月D日`。
- **`hidden: true` 的卡**：这人当时标了不想看/已处理。建议在往期里灰显或直接不渲染——后端保留历史是为了「昨天那期是什么」可回溯。
- **往下翻**：首屏 `limit=7`；滚到底再请求 `?limit=7&cursor=<nextCursor>`；`nextCursor===null` 到底，别再无脑轮询。
- **卡片点击**：`hash` 可直接喂给现有 `public/tck/host.mjs`（`GET /api/tomorrow/tck/bundle/<hash>`，本人 200 / 他人 403 / 不存在 404）。
- **不要做的事**：往期不做「任务已办结」结算（`/tck/today` 才有 `resolved`）。往期展示的是**当时那批**，历史不随任务状态变化。

## 5. 错误码

| HTTP | code | 何时 |
|---|---|---|
| 400 | `tck.invalid_limit` | `limit` 不是 1..50 的整数（0/负数/小数/`abc`） |
| 400 | `tck.invalid_cursor` | `cursor` 不是本接口发出的游标（被截断/手改/过期格式） |
| 401 | `demo.unauthorized` | 没带会话 |
| 404 | `tck.disabled` | `TCK_CARD` 关 |
| 503 | `tck.store_error` | 卡片索引读不出来（页面按「暂时没有往期」降级即可） |

## 6. 示例

```bash
# 第一页（最近 7 批）
curl -s -H "x-p5-session: $TOKEN" "http://127.0.0.1:3000/api/tomorrow/tck/batches?limit=7"
# 下一页
curl -s -H "x-p5-session: $TOKEN" "http://127.0.0.1:3000/api/tomorrow/tck/batches?limit=7&cursor=<nextCursor>"
```

## 7. 存储口径备注（DSH 侧）

- 读口 = `server/tck/store/index.mjs` 的 `batches({ ownerId, limit, cursor })`；路由 = `app/api/tomorrow/tck/batches/route.js`。
- 卡片记录保留期 30 天（`RETENTION_DAYS`，保存/清扫时顺手清理），所以往期最深约 30 天；更早返回空。
- 测试：`server/tck/store/store-batches.test.mjs`（正例多天多批 / 负例无数据、单批 / 边界跨天、跨月跨年、同毫秒早晚批 / 分页 keyset / 参数校验 / hidden、current）与 `server/tck/tck-batches-route.test.mjs`（开关、401、200 契约、分页、400/503）。
