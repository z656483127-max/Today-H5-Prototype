# 证据与版本契约 rev3

## 权威和引用

复用evidenceChain.normalizeEvidence及judge/evidence的sourceText/quotes/refs/occurredAt/freshUntil与24h兜底策略。任务引用来自result.evidence，不能把任务列表上的缺失t.evidence当成缺证据。读取数组时明确其为离线已展开记录，不冒充真实库结构。

引用至少为{owner,objectType,objectId,quote,itemRef,occurredAt}；itemRef可以是item:0，但不能单独作为跨任务地址。没有owner/objectId或quote不能定位到sourceText时不生成“已解析引用”。匹配关键词不等于证明引用存在。人工合成的claimKey记录可用于特征单测，但不能宣称已完成生产证据溯源。

所有来源owner必须与快照owner一致；不从另一账号记录推断。provided仅表示当前有符合形状且在新鲜度内的证据记录，不表示事实已被证实。

## 三时间

- 截止：事情何时完成；到期不删除任务。
- freshUntil：证据新鲜度；失效停止沿用推断，任务仍存在。
- validUntil：特征有效期；null不代表永久有效。

全部时间函数接受同一固定nowMs。等于freshUntil即失效；缺失/非法freshUntil需核对，不当新鲜。时间状态无需模型重算，但必须以相同clock确定性重算。

真实任务日期解析复用dueOfTask使用的dueOf解析器（显式传入基准，绕过其epoch=0回退缺陷）。若createdAt缺失，离线适配器显式使用快照nowMs，避免其默认回落到真实Date.now。新urgency的滚动24h语义单独版本化，不声称等于windowOf的本地日历日规则。

## 指纹和失效

inputFingerprint为64位hex SHA-256，采用递归键排序的规范序列化；绑定输入依赖（含owner/object、原文/截止/处置、证据、立场、关系、历史覆盖、缺件及工具可用性），不是仅text/dueAt/disposition。nowMs独立记录在evaluatedAt；同输入不同clock可以有相同输入指纹但不同时间结果。

特征返回规则版本features.v2。本文只定义离线报告，不增加生产特征持久化读取器；任何未来复用已存特征的实现，必须同时检查依赖指纹、规则版本、引用freshUntil、特征validUntil、当前账号，不能仅检查validUntil。

上游模型推断放置约束：decide和Feed GET零模型/零写入；后台或入口按职责经既有模型端口编排并落库，不能把“在上游”误当“必须L1”。本批零模型，无模型调用或费用。

相对日期沿用现有解析器的运行时区；报告与依赖中记录timeZone。重放传入的timeZone若与运行时不符则拒绝，不能静默跨时区比较；跨机器评估优先导出绝对截止时间。
