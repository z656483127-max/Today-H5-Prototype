# 判断输入契约 rev3：现状、旁路与未来采用分开

本批只修离线评估，不改变生产 judge4/decide/Feed、聊天或前端。

## 1. 现有权威与全部输入

|输入|生产者及当前语义|消费者/优先级|
|---|---|---|
|imp|itemTags.ruleTag high/mid/low，未命中默认low；这是旧规则默认而非“不重要证据”|judge4.importanceOf及容量超出、情境不符、容量减量、时机延后分支均直接读取|
|cap|条目所需容量high/mid/low，默认low|CAP_RANK与用户容量比较；high重要度可能改为reform，而非统一defer|
|ctx|适用情境数组，默认工作|情境匹配；不等于用户此刻context|
|rel|自有任务恒core，其他标签有mid/low|引擎可能drop，decide产品层会重映射；不能将底层结果当最终裁决|
|用户capacity/context/relation/timing|显式头、场景选择、任务计数推断、状态提示和默认值；source/samples一起保留|resolveUserState/canFilter/judgeWithState；未确认状态不能任意筛信息|
|时间|task截止/结果事项时间，createdAt基准，nowMs，日期/精度/宽限|dueOfTask、windowOf(task, nowMs)、现有排序|
|外围门禁及修饰|见PERIPHERAL-INPUTS.md|不被五特征替代|

## 2. 五语义特征（离线features.v2）

|特征|枚举|当前旁路输入及边界|
|---|---|---|
|importance|important/not_important/unknown|有效explicitStance优先；文本否定/冲突/归属不明可unknown。关系本身不自动等于重要。规则命中属于rule，不能伪称user确认|
|urgency|overdue/due_soon/scheduled/no_deadline/unknown|绝对截止+固定nowMs；此版明确为滚动24h特征，非生产windowOf日历档位的同义映射。读取真实任务时复用dueOfTask的解析和宽限，不改变生产排序|
|novelty|first_seen/updated/duplicate/unknown|owner+identityKey关联，内容哈希比较，固定历史窗口和覆盖声明；SHA不同只是变化线索，不证明语义新颖|
|actionability|actionable/needs_info/unavailable/unknown|验证过的gaps.missing布尔与toolsAvailable布尔；不等于cap，不授予执行权限|
|evidenceStatus|provided/to_verify/missing/conflicting|复用现有证据链，经适配后判断记录/新鲜度/显式同范围claim冲突；provided不证明现实为真|

novelty：必须有当前contentHash才能做内容比较；历史行必须在[now-windowMs,now]内，按规范时间排序；同刻版本矛盾返回unknown。first_seen要求historyCoverage={owner,fromMs,throughMs,complete:true}覆盖整个窗口；一个无关历史行不等于覆盖。当前observationId不参与和自身比较。

urgency：明确null为无期限；缺失/非法值为unknown；到截止边界（有宽限则到宽限边界）为overdue。固定nowMs=0合法，NaN/无效时钟拒绝评估，不静默改成当前时间。

## 3. unknown传播与模拟边界

- 生产者未识别出依据->unknown，禁止解释成有依据的不重要。
- 适配器不将unknown映射为low；非法gaps/证据不得当已满足/新鲜。
- 当前生产judge4尚无完整第三态，本批不改它。模拟importance=unknown时不得仅因该特征覆盖基线；原有容量/情境/时间/门禁结果仍保留。
- 将来采用必须逐一为所有imp分支制定真值表；仅改importanceOf不足以完成采用。本批报告不声称已验证unknown经过全部生产分支。
- 排序：unknown不贡献重要性升降，仍受独立的时间、状态和稳定顺序影响。
- 对外judgment仍不得含score/confidence/percent/rank/streak等禁字段；离线报告不是Feed输出。

每特征带value、basis（rule/user/model来源）、reasons（理由数组）、evidenceRef、inputFingerprint、ruleVersion、evaluatedAt、validUntil。单一来源见semantics.js；无CLI实现副本。

## rev4 · P1c 显式三态采用（优先于以上rev3的“未来采用”说明）

因冻结 ds-batch1-fairness 明确锁定二态，新语义不能直接替换默认调用。judge4/importanceOf 第三/第二参数可显式传 importanceMode=tristate；生产由 JUDGE_IMPORTANCE_V2=1 启用，默认关闭。上下文、判断、绕过分支输出投影均传同一模式；关态原样回滚。版本标注 v2-tristate，旧模式仍 v1。

映射：无原文时 high→important、mid/low/缺失/非法→unknown；有原文时复用 importanceFeature 的否定/归属/冲突判定，只有有依据的明确负向才 not_important。low 旧默认不是负向证据；mid/low 不强行分别充当一个语义状态。当前原文规则推导不等同于人工确认。

|分支|important|not_important|unknown|
|---|---|---|---|
|关系超范围|drop|drop|drop|
|时机no|defer|defer|defer|
|所需容量超出|reform|defer|defer（独立容量约束）|
|情境不符|reform|defer|defer（独立情境约束）|
|容量tight/full但未超出|keep|reform|keep（不按未知重要性减量）|
|timing=later且前项通过|keep|reform|keep（不按未知重要性减量）|

产品层仍保留禁提/屏蔽/延期/显式状态门禁及A5；unknown不贡献重要性排序，原有截止/稳定顺序不变。不开模型、不写画像、不绕过门禁。冻结旧测试不改；新增采用模式用独立反例验收。
