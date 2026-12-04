# 管理层契约（MANAGE-MAP v1，待复审）

> 阶段⑥管理；依据：CLASSIFY-MAP rev2、GENERATE-MAP rev2、STORE-MAP v1、现有 ownerSession/偏好/反馈契约。本文是设计契约，不能将设计能力宣称为生产已接通。
> 铁律：管理层让用户纠正机器判断，不让用户配置算法。只表达意愿、授权与纠错，不暴露评分、权重、阈值或内部推断。

## 一、能力逐项授权

每项 {capabilityId, owner, state:unknown|granted|revoked, scope, version, updatedAt, basis}；默认 unknown，默认拒绝。授权绑定本人、具体能力、资源范围和用途，不能以总开关代替。浏览器权限不等于业务授权；业务授权不等于供应商成功。读取、执行前分别核验当前权限。撤销后阻断新动作，取消可取消的排队动作；已完成外部动作如实说明不可逆。请求不得从 body 指定可信 owner。

## 二、内容偏好版本

内容偏好只存用户明确选择：主题、频次意愿、呈现长短、禁提与恢复。现有偏好存储保持唯一权威，不新增算法配置库。
快照 {owner, schemaVersion:'manage/1', version, contentHash, content, updatedAt}。
contentHash=SHA-256(canonical JSON({schemaVersion,content}))；键递归排序，数组顺序保留，不含 owner/时间/version，不作授权凭证。不是产物 SHA-384 URL，不取代四哈希留痕。
写入提交 expectedVersion + expectedHash；同锁/事务内校验与更新，失败返回 version_conflict 和当前版本供用户刷新，绝不静默覆盖或自动重放旧意愿。合法更新 version+1，留审计；同 operationId 同载荷幂等，异载荷冲突。owner 不同即便哈希相同也不得互读互写。

## 三、反馈回流

统一输入 {owner由会话绑定,targetType,targetId,targetVersion,action,operationId,payload}；先验证对象归属与仍可见，再应用反馈。生产旧枚举由显式适配表接入，未核实映射返回 unsupported_action，不猜。

| action | 用户语义 | 允许效果 |
|---|---|---|
| useful | 这次有用 | 留对象级正反馈，不写人格/永久偏好 |
| not-interested | 此条不感兴趣 | 撤下当前项；扩大到主题须另行明确确认 |
| adjust | 内容/时机不合适 | 打开定向纠错编辑；提交前不改事实 |
| report | 内容存在问题 | 留举报状态与依据，不冒充人工已处理 |

反馈先落原有权威记录再派生投影；失败不得显示已成功。重试幂等；撤回反馈恢复可恢复的派生效果，不改写历史裁决。禁提/屏蔽/延期优先，useful 不得越权解除门禁。归因仅针对目标版本；目标已变返回冲突。

## 四、编辑通道

用户可查看原文、来源、当前版本并纠正事实/关系/偏好。修改走各域现有准入、CAS 与撤销链，管理层不直写事实文件。不把模型建议直接保存为本人确认。来源失效撤下相关画像/呈现读投影；保留必要审计，不将被删除私人正文复制到新审计库。撤销/删除范围、外部不可逆动作及失败均显式呈现。

## 五、unknown 与冲突

无依据授权=unknown→拒绝；未知能力/反馈/字段整体拒绝，不映射默认项。版本或哈希失配返回 version_conflict，不采用最后写赢。并发撤权以执行前重验为准。失效对象不继续回流；依据冲突进入待确认，不由用户配置算法权重解决。GET 零写入，无默认推断。

## 六、六类冻结前候选反例

1. A 账号不能授权/编辑/反馈 B 的目标，即使内容哈希一致。
2. 能力未知或已撤销，排队执行前重验拒绝；其他能力授权不能替代。
3. 两客户端同版本写入，仅一个成功；另一 version_conflict，不覆盖。
4. useful 不解除禁提；单条 not-interested 不升级全主题永久禁提。
5. adjust 未确认不写事实；report 仅受理不宣称已处置；未知 action 不降级。
6. 管理开关关不读写/不回流；开态重复 operationId 幂等，目标失效或写失败不伪造成功。

## 七、旁路开关与采用

MANAGE_BYPASS=1 显式开启，默认关。开关不授予权限，用户授权仍逐项检查。第一阶段只有契约与隔离测试，生产入口采用待复审另派。回滚停新增采用，保留用户已确认的有效数据与审计，不恢复已撤销授权。
验收需专项反例、全量、架构及真实入口记录分别报告；仅文件存在不得称管理闭环完成。未定枚举映射与现有端点接入点由实现前调研明确，不虚构现状。


---

## 八、DSH 复审补充（2026-12-04，定稿）

GPT 提案骨架通过，DSH 补 2 处后定稿：

1. **adjust 202 异步合并**（反馈回流关键机制）：
   - 用户 adjust（调整某判断/分类）→ 立即 202（Accepted）不阻塞
   - 异步合并到偏好/规则（幂等：同 adjust 重放不重复生效）
   - 合并冲突 → version_conflict 返回，不静默覆盖
2. **复用现有代码对齐**（不新建）：
   - 禁忌通道 = 复用现有 suppression/taboos（记忆移入「不再提」链路）
   - 编辑通道 = 复用现有 memory/editor + preferences 写口
   - 反馈四类（useful/not-interested/adjust/report）挂现有 feedback.js 的
     appendFeedbackEvent（report 为负样本，回流判断阈值）
   - 本契约不引入新的存储引擎/表
