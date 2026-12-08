# 管理实现阶段补强：新版CAS与账号简报覆盖

分支 gpt/manage-impl，前阶段提交d9a7005（基线e1662f6）。本阶段按用户明确批准扩展StorePort字段，不改旧写口。

## 新权威与旧口隔离

新增migration046，仅给既有owner_preferences增加nullable management_state_json；无新表、无新引擎。内部分区 __manage_v2__+sha256(actor)、id=state；真实owner旧list不暴露控制行，旧端口text/get/update代码不改。JSON在既有app.db.json的owner_preferences条目加同名字段。

新增StorePort.managementPreferences.read/compareAndSet，状态schemaVersion=manage/2，与第一阶段反馈JSON管理域明确分开，不将旧记录静默升级。MANAGE_BYPASS=1时管理grant/preferences/brief写统一走新版CAS；旧explicitPrefs/upsertPref不再参与管理新写。旧偏好API不删除、不兼容改写新权威。管理文本由新版API读面消费，尚未替换旧judge偏好读口，不能宣称旧判断已消费新版内容偏好。

SQLite在同一BEGIN IMMEDIATE事务内检查expectedVersion+expectedHash、改变内容/授权、version+1并保存operationId完整载荷摘要及原始snapshot回执。同请求重放返回原snapshot，不再次递增；不同请求复用ID拒绝。异步adjust将原始队列请求摘要绑定进receiptContext，反馈JSON只是队列/状态投影；偏好已提交但队列回执丢失，重试按原子回执证明，不以碰巧相同文本冒充成功。目标版本在首次执行前重验；已提交回执的合法重放不因后来目标变化重复应用。

JSON新CAS在独立单写隔离测试中复用原文件锁+persistStateAtomic、严格读损坏不重置；但旧JSON整体写口不遵守新锁，不能保证与旧写口并发。生产JSON新版CAS明确503 manage.sqlite_required；仅MANAGE_JSON_ISOLATED_TEST=1允许隔离测试，不得在生产启用。不存在“SQL/JSON全引擎并发已同等安全”的声明。

## 真实简报消费者

新增application/managedBriefs，接入已鉴权 /api/tomorrow/briefs 正常A3生成读路径，先解析账号enabled/schedule，再传composeBriefs的enabled条件，拒绝的模板函数不执行，不是生成后隐藏。owner覆盖优先，缺字段回退现有store.briefs全局只读配置。MANAGE_BYPASS关时不读新权威，原函数默认参数保持原行为。开态无owner覆盖时尊重全局enabled；旧compose原本忽略全局enabled，因此不能把开态称为与旧compose字节一致。

schedule只有显式trigger=scheduled请求才检查日程时区HH:mm（本刀只写daily，未知全局cadence保守不触发）；manual请求不受时间限制。执行前重验owner启用/日程授权：revoked enabled=true不继续启用，既有enabled=false仍保护；撤销owner schedule不回退全局绕过授权。

这是服务端生成请求的日程消费，不是已接入自动scheduler/通知投递；legacy lib/scheduler未改。view=batch提前返回的只读任务Feed批次不是命名的早晚brief生成入口，本阶段不对它宣称日程门禁。不改today-pages旧全局batch写口，避免混入跨账号写入。

## 三轮复审与最终验证

1. 核对新增权威、旧口不动和无新表；默认关闭零新端口调用；冷启动SQLiteensure仍会执行既有migration/seed，零写承诺限已初始化后的profile/管理读，不冒充cold-start无初始化写入。
2. 真实SQLite+隔离JSON双后端专项覆盖版本竞争、同ID回执、原始snapshot重放、旧口不夺新权威、跨owner、owner简报覆盖/全局回退、manual-vs-scheduled、撤权及adjust丢回执恢复。修复持久化空串被truthiness当空状态的P1；损坏空串现在报storage_error，两后端均测。
3. 根复审与独立agent只读复审：校验已有capability/brief/receipt形状，保存回执与源请求绑定，未知briefId在应用层拒绝；处理器身份边界替身测试202先返回、setImmediate后执行。专项8/8（替换前阶段6组）；全量2389/2389 exit0；架构13/13、跨级24/40·35/56。实际HTTP、浏览器、自动job和通知供应商均未实测。

完整原始输出见manage-stage-full-20261204.txt。受保护store.json哈希保持5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。无冻结反例/聊天/前端/生产进程改动。

## 阶段外未完成

report仍作为rating/down负证据进入既有反馈与事件投影，thresholdChanged=false，未发明自适应阈值消费者；memory.edit仍委托既有编辑通道，未接管其授权；setImmediate队列需显式process恢复，未添加启动扫队列worker。上述第一阶段缺口本阶段未获实现范围，不能宣称Issue11整体完成。新API/StorePort协议相较首版新增global expectedVersion/expectedHash及expectedCapabilityVersion，前端调用方尚未适配。
