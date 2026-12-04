# 离线旁路评估契约 rev3

## 运行与隔离

单一实现semantics.js；bypassRunner.mjs、测试及compare.js均引用它。CLI只有FEATURE_BYPASS=1才启用，默认关时不读取快照、不写输出。

示例（PowerShell，输入仅虚构/已获授权的脱敏快照）：

```powershell
$env:FEATURE_BYPASS='1'
node server/tomorrow/judge/features/bypassRunner.mjs --tasks snapshot.json --owner fixture --now-ms 1796464800000 --out "$env:TEMP/tomorrow-feature-eval/run/report.json"
```

输入为tasks数组（需显式owner/clock）或{owner,nowMs,tasks,baseline?,candidate?,labels?,baselinePolicyVersion?,candidatePolicyVersion?}。必须明确固定nowMs；CLI不以当前时间偷偷补缺。输出只允许位于TEMP/tomorrow-feature-eval内；拒绝覆盖既有文件、输入文件及目录符号链接。输入数据由调用者提供，不自动打开生产数据库，不写任务/反馈/记忆/特征，不发送通知，不占业务配额。

无baseline/candidate时仅输出features_only_no_adoption_claim，不声称比较通过。提供的baseline/candidate是调用者冻结的策略输出，报告不得冒充已执行完整生产策略；两个策略输出需来自同一快照和clock，分别标明其策略版本。

## 对照计数

- 输入枚举严格验证：keep/reform/defer/drop和give_now/give_brief/later/skip显式归一化；非法值不当hide。
- 样本按baseline、candidate及labels的ID并集计数；重复ID拒绝；缺预测单列missing，不当hide。
- 两个策略各自输出tp/tn/fp/fn、errors、evaluated、missing、errorRate及coverage。
- 改善、退步、双对、双错单列；可见性不变时的full/one形态变化独立计数。新增/移除样本单列。
- unknown标签、未标注、只有标签无预测样本全部保留在分母说明。errorRate仅对实际有预测的已标注样本计算，缺预测使complete=false，不能借此过采用门槛。
- generatedAt使用固定快照clock；相同输入和版本应生成相同报告。

## 评估数据纪律

黄金六场景仅保护既有规格；现有holdout.json原31例33字段断言保持字节冻结（Windows工作树SHA256:76ac3780f1184d238839f7eae73ef7eff6f65f0eb6c6029c49061f9cea8598e5；Git blob/LF规范化SHA256:df90cef492aa64dfbf974a355561bda01ded3d75df2e9c0789e946df53076478）。它参与过开发校准，归为旧契约开发回归集，不作为独立效果证明。

用户已批准两项显式差异：ho-017缺当前contentHash，旧标签duplicate、新语义unknown；ho-019缺覆盖证明，旧标签first_seen、新语义unknown。JSON/标签不改；评估报告必须显示29例精确一致、2例契约差异，且不得出现未说明差异。非冻结测试校验这张差异表，不能写“31例全部正确”。

review-regressions.json在本批实现前建立，复现已知缺陷；这是独立文件中的修复回归集，已见样本不能包装成未见留出集。新增测试先红后绿，不以修改期望迎合实现。真正独立的未来评估集由DSH独立标注并冻结，测试前开发者不据此调参；本批不宣称判断准确率提高。

## 本批完成标准

进程级CLI报告生成/默认关/固定时间复算/安全输出测试通过；指标四组合及缺失新增样本通过；证据/未知/时钟/指纹回归通过；原冻结集差异显式；相关与全量测试、架构通过。生产回归13条由DSH收口执行，旁路未采用到生产。

show特指本轮主动呈现（keep/reform或give_now/give_brief）；defer/later/drop/skip映射为本轮不主动呈现，不表示任务被删除或永远不可读。报告以临时文件写完并同步后通过排他硬链接原子发布，不覆盖已有报告。相对时间使用报告记录的运行时区；提供不同timeZone的快照拒绝运行。

冻结内容的自动测试使用Git blob对应的LF规范化摘要，避免core.autocrlf导致Windows/Linux检出差异；本批原工作树字节摘要另行核对，未修改原文件。
