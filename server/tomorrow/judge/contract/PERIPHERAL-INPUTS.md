# 外围输入契约 rev3

此表是既有最终裁决的边界说明，不替代decide中的实际优先链，不在旁路修改这些记录。

|输入|现有来源/语义|旁路约束|
|---|---|---|
|执行状态|taskStore的queued/running/succeeded/failed/needs_reconciliation；done不是执行状态|同快照只读，不能用importance越过失败/未成功|
|处置状态|pending/done/deferred，由用户处置命令写入；decide不回写|完成与延期按现有规则；不暗中恢复|
|禁提/屏蔽/显式反馈|suppression/taskState/反馈快照|优先于特征，不得被模拟规则绕过|
|唤醒/人工覆盖|已有wake/协商覆盖|保留原有适用范围，不能把其理解成可越过禁提|
|简洁偏好/影子|用户偏好/反馈影子|同一快照，不作为新特征改进来源|
|关系增强|relation store经feedRelationAdvice|与条目rel及用户relation参数不同；core不一律增加篇幅|
|brake/协商|已有刹车审查|不能靠特征授权发送|
|时间/日历/source/samples|固定clock、日历/场景解析与来源/样本|两策略相同；只比较特征导致的差异|

模拟辅助函数仅为离线研究：识别快照中的muted/suppressed/taboo、deferred、未成功状态时不接受规则覆盖；importance=unknown不贡献升降。它不是完整生产门禁实现，不能代替既有decide及动作复验的集成测试。
