# 管理页接真实 manage/preferences API（PR#22 返修，2026-12-04）

## 一、触发

交叉验证报告（`C:\todaycap\verify-muse-prs-20261204.md`）P1-3/P1-4/P1-5：
反馈历史读错层级（`operations[].action` 不存在，真实在 `operations[].input.action`）→ 全显示“反馈”、筛选恒空；
偏好新建/编辑缺 `expectedVersion/expectedHash` → `MANAGE_BYPASS=1` 下 CAS 必拒；
删除调错路由（`DELETE /api/tomorrow/preferences`）且文案“后端暂无 DELETE 路由”与事实相反。

## 二、修复（`public/manage.html`）

### P1-3 反馈历史按真实 API 形状

- 新增 `feedbackActionOf(op)`：动作只读 `op.input.action`；筛选同源（useful / not-interested / adjust / report）；
- 行内容改为 `input.targetType / targetId / targetVersion` + `operationId` + `updatedAt||createdAt` + `status` 徽标；
- adjust 操作展示 `input.content.text`；有 `feedbackId` 时展示短哈希；
- 空态文案区分“暂无数据 / 暂无该类反馈”。

### P1-4 偏好写口接 CAS

- 新增 `casFields()`：从最新 `GET /api/tomorrow/manage` 的 `snapshot.{version,contentHash}` 取 CAS 字段；
- 新建、编辑 POST `/api/tomorrow/preferences` 均带 `expectedVersion + expectedHash + operationId`；
- 删除 DELETE `/api/tomorrow/preferences/{id}`，body 带同一组 CAS 字段（`app/api/tomorrow/preferences/[id]/route.js` 真实形状）；
- 缺快照时显式拒绝（“缺少管理快照，无法保存，请刷新后重试”），不盲提交；
- 写成功后 `refreshManage() + refreshPreferences()`，保证快照前进、下一次写不会用旧版本；
- 409 → 显示冲突条并刷新快照；`manageErrorText(res)` 按 401/403/404/409/503 与错误码给明确文案，不统一“保存失败”。

### P2-8 / P2-9

- 反馈历史空态补“重试”按钮（`feedbackRetryBtn`，与其他区块一致）；
- 删除加二次确认（`window.confirm`，不可恢复提示）；
- 删除失败按状态码给文案，删除“后端暂无 DELETE 路由/删除接口待接线”等与事实相反的旧文案。

## 三、验证（Playwright + mock 真实 manage API 形状，11/11 通过）

| # | 用例 | 结果 |
|---|---|---|
| 1 | operations 3 条（useful/not-interested/adjust）→ 反馈历史 3 行 | ✅ |
| 2 | 行内展示 `input.targetId/targetVersion/status`，adjust 展示调整文本 | ✅ |
| 3 | 筛选 useful → 1 行；report → 0 行 + “暂无该类反馈”+重试按钮 | ✅ |
| 4 | 编辑偏好 POST 带 `id/expectedVersion:7/expectedHash:'a'*64/operationId` | ✅ 捕获请求体 |
| 5 | 编辑成功后 GET manage 刷新快照 | ✅ 捕获第二次 GET |
| 6 | 新建偏好 POST 带 CAS 字段 | ✅ |
| 7 | 删除走 `DELETE /api/tomorrow/preferences/p1` + CAS body | ✅ |
| 8 | 删除二次确认（confirm=true 放行） | ✅ |
| 9 | 页面不再出现“后端暂无 DELETE 路由/删除接口待接线” | ✅ |
| 10 | 反馈空态重试按钮存在且绑定 init | ✅ |
| 11 | 语法：inline script `node --check` 通过；页面 0 console error | ✅ |

证据截图：`C:\todaycap\shots\manage-api-wiring-1280.png`（mock 数据态）。

## 四、未做 / 边界

- 未在真实 `MANAGE_BYPASS=1` 服务 + 登录会话下跑 HTTP 全链（本批用真实 API 形状 mock 验证请求体/路由/刷新链）；真实联调由 DSH 执行。
- P2-7（管理接口失败时偏好区独立错误态、禁用依赖表单）未纳入本批：偏好读口 `GET /api/tomorrow/preferences` 与 manage 开关相互独立（`MANAGE_BYPASS` 关时旧写口仍可用），强行按 manage 404 禁用会误伤既有可用路径。
- 偏好文本上限沿 UI 既有 500 字（服务端 `managementPreferences` 校验同一上限）；未改后端。
- 未改 `tomorrow.html` 的旧反馈入口（旧接口继续用于旧反馈；新卡片渲染器走 manage API）。
