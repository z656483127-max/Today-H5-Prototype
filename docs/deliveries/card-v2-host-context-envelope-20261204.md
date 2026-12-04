# 卡片渲染器宿主接入第二轮：信封 + hostContext 诊断（2026-12-04）

## 一、触发

任务 #6 联调细节（lead 裁定，无 bug 但需加固）：
- hostContext.taskVersion 提供后仍全灰 → 需区分“版本未知”与“缺 taskId”；
- 放宽/显式化 taskId 来源；
- 兼容宿主把 hostContext 直接当第二参（避免被当 hostSlots 整卡 reject）；
- 按新卡片 API 信封 `{card, taskVersion}` 适配（master 57ffe7a，GPT 交付）。

## 二、改动（`public/card-v2-renderer.js` + `public/card-v2-preview.html` + `docs/api/card-v2-host-integration.md`）

### 1. 禁用原因细分（P1-5 诊断）

新增 `feedbackTargetState(card, hostContext)`，返回 `{target, reason}`；`renderFeedback` 提示与按钮 `title` 按原因区分：

| reason | 场景 | 文案 |
|---|---|---|
| `host_context_missing` | 未传 hostContext | 未提供 hostContext：反馈已禁用（需 taskId + taskVersion） |
| `task_version_missing` | taskVersion 缺失 | 版本未知：反馈已禁用 |
| `task_version_invalid` | 版本非 number/非空字符串 | 任务版本不合法 |
| `task_id_missing` | 版本有、taskId 解析不到 | 缺少任务 id：需 hostContext.taskId 或 evidence.sources 带 taskId |

`onFeedback` 确认不参与启用判定。新增导出 `resolveFeedbackTargetState` / `resolveTaskId`（宿主自检用）。

### 2. taskId 来源放宽

`resolveTaskId`：优先 `hostContext.taskId`，其次 `hostContext.targetId`；再回退 `card.evidence.sources`：
支持数组、**单对象**、字符串；条目支持 `taskId`（string，number 转 String）、`{type:'task', id}`、`targetId`。
`evidence.sources` 单对象同时在 `renderEvidence` 中归一化展示。

### 3. 兼容 hostContext 直接当第二参

`renderCard(card, hostSlotsOrOptions, maybeHostContext)`：
- `{hostSlots, hostContext}` 包装（推荐）/ `(card, hostSlots, hostContext)` 旧签名不变；
- 第二参若含 `taskVersion/taskId/targetId/onFeedback/manageSnapshot` 键 → 按 hostContext 处理（不再当 hostSlots → 不再整卡拒绝），并 `console.warn` 一次接入提示；
- 旧 hostSlots 形状（actions/updatedAt）不受影响。

### 4. 卡片 API 信封 `{card, taskVersion}`

新增 `CardV2Renderer.renderEnvelope(envelope, {hostSlots, hostContext})`：
- `envelope.card` 渲染；`envelope.taskVersion` 自动并入 `hostContext.taskVersion`（宿主显式提供优先）；
- 非法信封返回受控失败卡「卡片信封不合法：缺少 card」，不抛异常；
- 409 语义（`card_v2.task_version_unavailable` / `task_version_conflict`）写在 `docs/api/card-v2-host-integration.md`：宿主 fetch 层处理，不渲染半张卡；
- 预览页 mock 全部改为信封 mount（`envelope(card, 3)`），并新增第九组“反馈禁用原因对照”（缺 taskVersion / 缺 taskId 两卡）。

### 5. 宿主接入 README

新增 `docs/api/card-v2-host-integration.md`：信封消费/渲染、hostContext 启用条件与 reason 表、反馈 202/applied 语义、adjust CAS、evidence、自检清单。

## 三、验证（Playwright 真实浏览器，静态服务）

| 用例 | 结果 |
|---|---|
| A 场景：信封 taskVersion=3 + evidence.sources[].taskId、hostContext 不传 taskId | 4 按钮启用 ✅ |
| 缺 taskVersion（信封无该字段） | 全灰 + “版本未知” ✅ |
| 有 taskVersion、卡 sources 清空且无 taskId | 全灰 + “缺少任务 id” ✅ |
| hostContext 直接当第二参 `{taskId,taskVersion}` | 不 reject、按钮启用、console.warn 一次 ✅ |
| `renderEnvelope({card,taskVersion:7})` | 启用；`resolveFeedbackTargetState` = `{taskId,taskVersion:7,reason:''}` ✅ |
| `resolveFeedbackTargetState` 四类 reason | 全部按预期 ✅ |
| evidence.sources 单对象 / `{type:'task',id}` / targetId 别名 | taskId 均解析成功 ✅ |
| 非法信封 | 受控失败卡 ✅ |
| 17 组变异抽检（软值/未知块/动作/容器/槽位/sections/children） | 全部原口径通过 ✅ |
| evidence 三区块 | 4 张卡渲染 evidence ✅ |
| 375/768/1280 | scrollWidth 360/753/1265 无横向溢出，2 列/3 列正常，0 console error ✅ |

证据截图：`C:\todaycap\shots\card-v2-envelope-{375,768,1280}.png`。

## 四、边界

- 渲染器不负责 fetch 卡片 API：信封获取与 409 处理在宿主页面（后续 today 页批次流接入），本批提供 `renderEnvelope` + README + 预览示例。
- `taskVersion` 合法域按 API 实现（number 或非空字符串）；其它类型判 invalid 并禁用反馈。
- 真实管线卡 A 场景用 evidence taskId 回退验证；宿主显式 taskId 路径同样验证。
