# 对象级 report 的唯一前端入口

选择复用新 manage API，不扩旧 /api/tomorrow/feedback 的 rating/down 语义。旧负评分不是举报，不得补猜 targetVersion。需要 MANAGE_BYPASS=1、登录会话和同源写请求。

POST /api/tomorrow/manage，JSON：
```json
{"action":"report","operationId":"client-unique-request-id","targetType":"task","targetId":"task-id","targetVersion":7}
```
owner 只来自服务端会话。targetVersion 必须取当前任务权威版本（task.version，否则 updatedAt，否则 createdAt，保持原类型），未知版本不提交。仅任务目标已支持，卡片artifact hash不能充当taskId/version。

202表示queued不是已生效。GET /api/tomorrow/manage 的operations按operationId查状态；queued后可用同账号POST {"type":"process","operationId":"..."}重试。applied才表明处理完成；version_conflict需刷新目标并由用户重新确认，用新operationId；其他失败明确展示。相同operationId同载荷幂等，异载荷冲突。

生效范围：仅本人、该目标、该版本；Feed完整呈现收窄为简版，自动推送暂停；不扩主题、不修改算法阈值。不绕过原有禁提/屏蔽。换版本重新判定。
撤回：applied操作中的feedbackId送既有DELETE /api/tomorrow/feedback，body {"id":"feedbackId"}，同源登录；撤回后下次读取恢复report限制之外的正常规则，不保证本来被禁提的项重新出现。

旧feedback接口继续用于旧反馈；前端report按钮必须调本文manage入口，不能用rating=down冒充。现有report不接受自由新增reportType字段，未定义字段会拒绝。真实浏览器联调由DSH执行。
