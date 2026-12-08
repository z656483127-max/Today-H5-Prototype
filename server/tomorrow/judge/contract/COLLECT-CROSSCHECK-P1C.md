# COLLECT-MAP v1 逐条复核（P1c）

| 契约 | 当前实现/证据 | 裁定 |
|---|---|---|
| 三类型信封及全部公共字段 | normalizeCollected 输出id/type/owner/occurredAt/source/identityKey/contentHash/payload/entityRefs/unknown | 对齐 |
| Event复用已有事件记录 | runCollectTypes开态Event→recordEvent→eventJournal；type位于既有tags_json.collection | 对齐；没有另建事件库/HTTP入口 |
| Sample为指标/时序 | 显式类型或metric+有限数值；同值不同完整时点身份不同 | 已修同日误去重 |
| Document为文件/长文本 | 显式Document或filename/mime；未知形状不强推Event | 对齐 |
| 别名字典只显式映射 | owner/source/alias/basis/entityId必须是自有字段；无依据或冲突→unknown+raw | 对齐；未推测王总=客户 |
| 角色别名归一 | 我妈/妈妈仅当字典显式共享entityId才合并；跨owner/source不合并 | 对齐（保守） |
| 时间不可解析不填现在 | occurredAt=null+unknown；坏recordedAt不造auditHash；未知Sample时间不分配可去重id | 对齐 |
| identityKey复用且跨type不误去重 | identityKeyOf/eventIdOf原语，type/source/内容键和Sample发生时点；同刻同内容稳定 | 对齐 |
| 四哈希复用 | computeFourHashes；audit=recordedAt；Sample/Document内容加类型前缀 | 第一期修复仍通过 |
| 同事件重复与冲突 | 同身份同正文回放保留权威回执；换正文在journal事务内、派生/计数之前拒绝 | 已修拒绝发生过晚的残留 |
| 类型不能静默改写 | 已有Event被声明为Sample/Document→collect.type_mismatch | 已修 |
| 落库后信封信息不丢失 | 新typed Event在既有tags_json附原来源/实体引用；读取恢复payload、source、entityRefs、hashes | 已修新写入读回损失 |
| 旧事件投影 | 原eventId/identityKey/四哈希不重算；原文/通道保留 | 对齐；旧无来源元数据的typed记录不能逆推出真实源，不假装已回填 |
| 类型路由 | 只有Event进入journal；Sample/Document当前只返回信封，未声明新增持久化 | 对齐本阶段旁路边界 |
| 默认关零行为 | COLLECT_TYPES未设不读取输入，不写库；独立反例验证 | 对齐 |

对应 COLLECT-MAP 六条反例均继续通过（原collect.test.mjs不变）；新增反例位于audit-p1c.test.mjs。

**边界**：这里的对齐是旁路模块/显式Event入口的契约对齐，不等于所有生产采集源已采用它。未新建存储引擎、实体字典持久化或采集HTTP路由；未搬迁/回填旧生产记录。调用方仍需从已验证会话绑定owner，不能把请求body的owner当授权依据。
