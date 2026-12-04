# Issue13 卡片五层契约交付

分支gpt/card-schema-v2；基线本地主仓e1662f6。只新增CARD-SCHEMA.md及本报告，无运行时实现。
读取指定两份独立报告，未重新挖样本。源码核对lib/cards.js、lib/cardgen.js、components/ui.jsx、generate/service.js、pipeline/generate.js、presentation/feed.js。列五方言与显式迁移表；grid数据/布局分名、at/time时间unknown、progress与ratio不伪造原量、三动作与旧dismiss反馈分离。

三轮文档复审：①来源事实/五方言核对②五层职责、slot声明与runtime覆盖、身份/反馈版本/内容寻址边界③反证：拒混合方言/非法样式代码/越界资源/注入越权/202假成功；补旧checklist、callout与9图表族覆盖，三项损失声明明确。
文档结构断言与git diff --check通过。没有执行运行时专项/全量/架构，纯契约无运行时改动；不得引用另外两分支绿数当本分支验证。CARD_SCHEMA_V2默认关是待实现约定，不是已有环境开关已接通。

报告中的72%是旧方案有+部分的43项口径；85–90%是满足结构能力和损失前提后的54项可对齐估计，不是本产品完成率。限制预算是本项目设计提案，不冒充Today生产阈值。宿主渲染、slots、权限和模型生成均未实现。卡片反馈202重生成链为契约目标，不宣称Issue11已完成这些能力。

另外两件状态：store-feedback分支a15d6d5已交付；manage-impl分支d9a7005为部分实现，严格跨存储CAS、owner briefs、阈值消费者、编辑权限及重启调度仍有缺口，等待写域裁定，不在文档分支抢改。
