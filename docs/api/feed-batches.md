# 日期批次流 API（Issue24）

GET /api/tomorrow/feed/batches?limit=5，FEED_BATCHES=1才启用，关闭404。使用同域登录会话，响应private,no-store。
成功body：{object:'feed-batches',batches:[{batchId,dayKey,label,items,count,hasMore}],nextCursor,hasMore,serverTime}。

- limit是每日期分片卡数，默认5，1..10；每页至多3个日期分片。3–7是设计目标，不补假数据，少于3照实返回。一个日期过多会续页返回新batchId的下一片。
- 分组时间是任务createdAt，默认timeZone=Asia/Shanghai；可显式传合法Intl时区。label服务端给：今天/昨天/更早，异常未来日期标未来，无法解析日期dayKey='unknown'/日期待确认，不猜今天。
- 日期倒序，日期内沿用当前Feed排名；batchId是当前快照日期分片ID，不是已持久化历史日报ID。
- 保留现有Feed item结构，并附任务权威taskVersion/suppressed。禁提/屏蔽/skip/later不进入可呈现批次。taskVersion按version??updatedAt??createdAt；不冒充卡片迁移版本。
- 默认card仍为现有Feed v1合同；同时CARD_SCHEMA_V2=1时，复用generateCardJson输出v2，前端可renderCard(item.card)，hostContext.taskVersion=item.taskVersion。不会暗中打开GENERATE_BYPASS或写产物。任一卡转换不合法显式422，不伪造成功卡。

翻页：原样保留nextCursor，不解析不拼接；下一页携cursor，同账号、同timeZone及同状态头。可省limit沿用游标值；显式不同limit拒绝。每批hasMore指该日期尚余卡片，顶层hasMore指整体还有片。即使日期续片，也不会重复上页batchId或taskId。
游标AES-256-GCM加密且绑定owner/时区/状态/页大小/内容快照，15分钟过期。数据或门禁变化409 feed_batches.snapshot_changed，前端刷新首页，不自动把新旧快照拼接；过期410、损坏/不匹配400。游标无内部ID明文。
部署建议设置FEED_BATCHES_CURSOR_SECRET（至少32字符，各实例同值）。未配置使用进程临时密钥，重启/HMR/跨进程会使游标失效，需刷新；这是可用性限制，不会降级绕过鉴权。没有服务端游标存储。

当前实现每页重读全量可准入历史及重判，消除旧50条窗口，但O(N)读/计算，未做大规模压测或数据库seek分页。启用候选管线时仍只读原候选队列，不扫描任务回填被拒对象。
这是当前允许呈现任务的日期投影，不是不可变归档、已推送批次或新调度器。旧/api/tomorrow/feed默认50条行为不变；新history选项仅批次调用。
