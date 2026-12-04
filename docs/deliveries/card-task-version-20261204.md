# 卡片API任务权威版本
基线ccfdb64；分支gpt/card-task-version。
POST /api/generate/v1/card 成功响应改为 {card,taskVersion}。前端必须renderCard(body.card)，将body.taskVersion绑定宿主hostContext供reportTargetVersion使用；不要把整个信封当卡片，也不把卡片迁移version=1当任务版本。
任务从与GET /api/tasks/[taskId]相同的storeForOwner(actor).tasks.get读取，版本优先级与report现有消费者一致：task.version ?? task.updatedAt ?? task.createdAt，保留数字/字符串类型。GET任务数据没有version时，明确返回同一数据行的updatedAt/createdAt，不造版本1。
生成前后重读，任务消失404；任务版本缺失或两次不同409（card_v2.task_version_unavailable/conflict）；刷新后再操作。它不能消除响应返回后任务再次变化的竞争，report写口仍会重验targetVersion。
三轮复核：①权威来源/owner与卡片版本分离②实际卡片及任务GET处理器复用同一读口替身，对照数字version/updatedAt/createdAt及读取竞争③卡片专项6/6、全量2435/2435 exit0、架构13/13及24/35、diffcheck通过。默认CARD_SCHEMA_V2关态仍404，不新增存储写入，不改前端/聊天/冻结反例。未真实HTTP/浏览器/生产数据验证。hostContext接线由DSH前端完成；本批不修renderer反馈协议。
受保护store哈希保持5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。③today批次流未开工。
