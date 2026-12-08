> 历史阶段报告：下列状态截至 d9a7005。新版CAS与账号简报补强见 manage-impl-stage2-20261204.md；未获本阶段实现的其他缺口仍保留。

# Issue 11 管理实现 · 部分实现交付（不得标全契约完成）

分支 gpt/manage-impl，基线 e1662f6。真实范围是默认关闭管理 API/编排、已有反馈存储扩展及现有偏好写口复用。

## 文件

- feedback.js：原文件新增 management 键；loadState 和每个原 commit 保留该键，沿用原文件锁和原子写；新增管理只读/事务接口，无新表/引擎。
- application/manage.js：逐项授权与 GET 状态，owner/target/version 校验；SHA256 canonical JSON 内容版本；持久化 queued 操作和幂等；既有 explicitPrefs/upsertPref 写口；四反馈显式映射。
- app/api/tomorrow/manage/route.js：MANAGE_BYPASS 非1直接404；GET ownerSession、POST ownerWriteSession；adjust/反馈先 durable accepted202，再 setImmediate 执行，POST type=process 支持崩溃后明确重试。
- 新增 manage-impl.test.mjs；package.json挂载；fiveLayers登记应用和路由L4；本报告及原始全量。

## 三轮复审和验证

1. 核对定稿契约、feedback/preferences/eventCommands 权威。纠正命名：feedback.js 并无 appendFeedbackEvent，现有链是 recordFeedback(project recordFeedbackSaved)→events/record→eventJournal；本批复用该链。
2. 反例：关态零依赖访问、跨owner目标拒绝、未知/撤销授权、版本冲突、202先接受不立刻写偏好、重复operationId不再执行、单条不感兴趣不升格主题、旧反馈写保留管理域；实际处理器用身份边界替身验证返回202时worker尚未执行。
3. 根复审补强：canonical递归排序和非JSON拒绝；adjust worker执行前重验目标版本和当前授权；删掉同内容绕过CAS的捷径；setImmediate替代微任务以免回包前执行；授权响应补依据和更新时间；损坏管理域fail-closed。专项6/6；最终全量2387/2387 exit0；架构13/13，跨级24/40、35/56；diffcheck通过。

主仓 .data/store.json SHA256保持5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。冻结反例、聊天、前端、decide/storeContext不改；未启停生产、未真实HTTP/浏览器实测。专项使用真实反馈文件锁/持久化与偏好/事件投影端口替身，不能声称已经真实SQLite/journal联合实测。

## 已实现的语义

capabilities按项保存granted/revoked/unknown，scope=self、version、updatedAt、basis；偏好执行前复验preferences.edit授权。默认unknown不放行。内容偏好文本由既有账号偏好端口持有，管理域仅保存版本、权限和操作，不保存另一套偏好快照。管理保存canonical内容哈希，expectedVersion/expectedHash失配显式version_conflict。
useful→rating/up，not-interested→not_interested（theme=null，仅目标任务），report→rating/down；通过既有feedback+event投影端口落地，调整保持queued→applied/拒绝/冲突的可读状态。只处理任务目标；版本未知拒绝，不猜。

## 未完成/必须由DSH裁定，不能藏在全绿数字中

1. **briefs逐项应用未实现**：现有 store.briefs 的 enabled/schedule 是全局legacy配置，没有owner语义。逐项授权可保存/下发，但返回applySupported=false及unsupported_owner_scope说明，绝不借此改其他账号共用配置。真正owner级briefs执行门禁需后续改造。
2. **report阈值自适应未接**：已按负反馈样本存rating/down，operation明确thresholdChanged=false；既有反馈影子只消费not_interested。未将report硬改成主题负偏好、未发明阈值/分数或新模型。负样本到阈值消费者仍缺。
3. **严格跨存储原子CAS未完成**：管理version/操作在反馈JSON锁内，真实偏好在现有store端口（SQLite/json）中。管理调用互斥，但非同一个数据库事务；旧偏好写口不受管理锁约束。崩溃可留下偏好已写、操作仍queued；重试保守返回version_conflict，不靠相同内容冒充本次写入回执。需要同事务CAS写端口/可验证receipt后才满足严格总原子性。
4. **编辑通道仅委托**：响应提供既有memory/preferences端点。memory.edit返回applySupported=false；未接管原memory/editor授权，不能称编辑全链已受管理授权保护。
5. **异步恢复边界**：setImmediate不是持久后台worker；操作本身持久化，进程退出后要显式POST process重试。无启动自动扫队列/内部调度入口，未宣称自恢复。
6. 未做真实身份HTTP、生产写入、浏览器展示或模型联调；三轮复审针对上述具体覆盖，不代表全系统无风险。

建议DSH按“基础管理旁路可复核，Issue11整体未完成”收口；核心剩项列为后续明确写域，不应把本分支直接标全绿生产完成。
