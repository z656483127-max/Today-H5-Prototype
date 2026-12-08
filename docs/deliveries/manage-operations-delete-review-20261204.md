# 管理页复核：操作新字段 + 删除路由加固（2026-12-04 第二轮）

## 一、触发

任务 #6 下轮范围（lead）：复核 GPT 已收口的偏好删除加固（master 57ffe7a / 52f5c8c）与管理页 feedback operation 新字段，
并确认管理页删除/写口与加固后契约一致；写进交付说明。

## 二、后端契约核对（只读复核，未改后端）

### 删除路由 `DELETE /api/tomorrow/preferences/{id}`（52f5c8c 后）

- `MANAGE_BYPASS=1` 时必须带 JSON body，**只允许** `{expectedVersion, expectedHash, operationId}`，多余字段 → 400 `demo.invalid_input`；
- 成功返回 `{object:'preference', removed:true, snapshot:{version,contentHash,content,updatedAt,…}}`（**新增 snapshot**）；
- 404 → `demo.not_found`（目标不存在/非本人）；409 → `version_required` / `version_conflict`（CAS 失败）；503 存储不可用；
- 同 operationId 重放由 CAS receipt 幂等，不会重复删除。

### manage operations 真实字段（application/manage.js）

- `operations[].input`: `action / targetType / targetId / targetVersion / operationId / content.text(adjust) / expectedVersion / expectedHash`；
- 顶层：`operationId / digest / authority / status(applied|queued|version_conflict…) / createdAt / updatedAt / feedbackId / receipt`，
  report 操作另有 `negativeSample / thresholdChanged / objectPolicy`（对象级收窄，不宣称阈值已改）。

## 三、页面修改（`public/manage.html`）

1. **CAS 严格化**：`casFields()` 在快照缺失/版本非安全整数/hash 非字符串时返回 `null`；编辑/新建/删除三处提交前检查，
   缺失直接显示“缺少管理快照，无法保存/删除，请刷新后重试”，**不再发出必然 409 的请求**。
2. **删除对齐加固后契约**：路由保持 `/api/tomorrow/preferences/{id}`；body 仅 `operationId + expectedVersion + expectedHash`；
   保持二次确认；**消费响应里的权威 `snapshot`** 前进本地快照（`renderStatus` 立即显示新版本，下一次写用新版本），
   不再额外 GET manage；404 文案改为“目标不存在或已删除，请刷新后重试”（移除与事实不符的“删除接口待接线”）；
   其余错误按 401/403/404/409/503 与 code/message 明确展示；409 同时刷新快照+冲突条。
3. **反馈历史消费 operation 新字段**：
   - 筛选与标题同源 `input.action`（已在前轮修，本轮复核仍正确）；
   - 行内展示 `input.targetType / targetId / targetVersion / operationId`（短哈希）；
   - adjust 展示 `input.content.text`；
   - report 展示 `negativeSample（负样本）/ thresholdChanged=false（阈值未改）/ objectPolicy（对象级：…）`；
   - 有 `feedbackId` 时展示短哈希。
4. 错误文案统一走 `manageErrorText(res)`，不再把失败显示成“暂无数据/保存失败请重试”单一文案。

## 四、验证（Playwright + mock 加固后真实形状，12/12 通过）

| # | 用例 | 结果 |
|---|---|---|
| 1 | 4 条 operation（useful/not-interested/adjust/report）渲染 4 行 | ✅ |
| 2 | 行内含 类型/目标/版本/操作 字段 | ✅ |
| 3 | adjust 行含「调整文本：希望更简洁」 | ✅ |
| 4 | report 行含 负样本 · 阈值未改 · 对象级：narrow_current_version | ✅ |
| 5 | feedbackId 短哈希展示（fb-1 / fb-r1） | ✅ |
| 6 | 四个筛选（useful/not-interested/adjust/report）+ all 每个 1/1/1/1/4 行 | ✅ |
| 7 | 删除请求 `DELETE /api/tomorrow/preferences/p1`，body 仅 CAS+operationId | ✅ |
| 8 | 删除成功消费返回 snapshot → 状态条 v7→v8，且不再额外 GET manage | ✅ |
| 9 | 删除后新建偏好使用新快照 `expectedVersion=8/expectedHash=b…` | ✅ |
| 10 | 删除 404 显示“目标不存在或已删除”，无“删除接口待接线” | ✅ |
| 11 | 缺快照时编辑保存被拦截（0 个 POST）并提示“缺少管理快照” | ✅ |
| 12 | inline script `node --check` 通过；页面 0 console error | ✅ |

证据截图：`C:\todaycap\shots\manage-operations-review-1280.png`。

## 五、未做 / 边界

- 本轮仍以“真实 API 形状 mock + 真实页面”验证，未在真实 `MANAGE_BYPASS=1` 会话下跑 HTTP 全链（按分工由 lead 实机联调）。
- 偏好文本上限沿页面既有 500 字；未改后端契约。
- 能力开关/简报开关的 CAS 逻辑沿用 82764f7（未在本轮改动范围）。
