# 对象级 report 的唯一前端入口（task-115 更新）

今日批次卡的「反馈问题」由渲染器调用**独立用户入口** `POST /api/tomorrow/feedback/card`，不依赖管理总开关（生产默认 `MANAGE_BYPASS=0` 下可用）。`GET /api/tomorrow/feedback/card` 返回当前偏好快照、`preferences.edit` 授权状态与本人卡片反馈操作。

POST `/api/tomorrow/feedback/card`，JSON：
```json
{"action":"report","operationId":"client-unique-request-id","targetType":"task","targetId":"task-id","targetVersion":7}
```
owner 只来自服务端会话；未知字段整体拒绝。`targetVersion` 必须取当前任务权威版本（`task.version`，缺版本时返回 409 `target_version_unavailable`，旧时间戳不得冒充版本）；版本失配返回 409 `version_conflict` + `currentVersion`，需刷新后重新确认。仅支持任务目标，卡片 artifact hash 不能充当 taskId/version。

响应：成功 **200 同步完成**，`{"ok":true,"object":"card-feedback","operationStatus":"applied","action":"report","operationId":"…","feedbackId":"…","operation":{…}}`；`operation.negativeSample=true`、`thresholdChanged=false`、`objectPolicy='narrow_current_version'`。失败为明确非 2xx + `{object:'error',code,message}`（400 参数、403 授权、404 目标、409 版本、503 存储）；`operationId` 同载荷重放幂等（返回同一 `feedbackId`，不重复落库/计学习信号），异载荷冲突。

异常恢复（task-120/123）：若进程在写入/入队后、`process` 前中断，操作会在本人 `GET /api/tomorrow/feedback/card` 的 `operations` 中以 `status:'queued'` 出现。用 `POST {"action":"recover","operationId":"…"}` 可独立恢复（只允许 `action`+`operationId` 两字段；仅本人四类卡片操作；内部复用同一权限/目标版本重验与回执），**不依赖 `/api/tomorrow/manage/recover` 或 `MANAGE_BYPASS=1`**；成功返回与普通提交相同的 `applied` 结构并带 `recovered:true`，重放幂等，不重复落库/计学习信号；未知/他人操作 404 `not_found`。渲染器在每次提交前自动恢复本人遗留 `queued` 操作；响应丢失/断网/5xx/202 时在本机记录 pending `{operationId, request}`，重试/刷新后用同一 `operationId` 重放或恢复（4xx 或 applied 后清理）。pending 含偏好文本，本机保留 2h（加载与保存均过滤过期，过期不重放/不沿用旧 operationId）；内存与本地键按 `tm-owner` 隔离，切号/退出清理旧 owner 记录。

生效范围：仅本人、该目标、该版本；Feed 完整呈现收窄为简版，自动推送暂停；不扩主题、不修改算法阈值。不绕过原有禁提/屏蔽。换版本重新判定。report 行带 `reportSource:'card-feedback'`：该来源在 `MANAGE_BYPASS=0` 下也参与对象级判定；旧 manage 入口写入的行保持仅在 `MANAGE_BYPASS=1` 生效的原口径。
撤回：响应中的 `feedbackId` 送既有 `DELETE /api/tomorrow/feedback`，body `{"id":"feedbackId"}`，同源登录；撤回后下次读取恢复 report 限制之外的正常规则，不保证本来被禁提的项重新出现。

## 兼容：旧 manage 入口（仅 MANAGE_BYPASS=1）

`POST /api/tomorrow/manage` 的 `{action:'report'|'useful'|'not-interested'|'adjust',...}` 及其 202/GET operations/`process` 语义保留供管理端与历史兼容；管理端点仍受 `MANAGE_BYPASS=1` 门禁，生产默认不暴露。旧 `POST /api/tomorrow/feedback` 继续用于旧反馈（rating/down 不算 report）。前端四类卡片按钮不再调用 manage，也不能用普通 downvote 冒充 report。
