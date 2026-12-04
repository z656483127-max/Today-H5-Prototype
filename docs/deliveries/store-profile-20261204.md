# Issue 8 存储画像旁路 · 2026-12-04

分支 gpt/store-profile，基线3858e30。修改 memory.js（原 store 同锁事务、profiles CAS四哈希读写），
memory/profile.js（规则草稿、指纹撤下、过期、冲突），judge/storeContext.js（显式旁路读取），
store-profile.test.mjs、package挂载、archtest登记与本报告。

三层边界：原始tomorrow_events只消费；中间profiles仅挂现有memory.json；呈现batches/briefs未改。
生产者 buildProfiles 为规则占位，不调模型；summary.state=draft 直接串联事实原文，不冒充模型摘要。
消费者 withStoreProfile 仅显式调用，未接decide/chat。关闭不读写、不访问store，返回同一个context。

三轮复审：
1 契约/事务审查：复用createMemoryStore read/transaction/withFileLock/persistStateAtomic，CAS version+1、computeFourHashes。
2 证据/隔离审查：nightlySourceFingerprint复用含事实原文/证据时间；owner过滤；denied影子、过期、指纹变化均撤下；taboo只引用。
3 异常/回喂审查：unknown不正向回喂、矛盾key仅conflicts、摘要不覆盖userFacts；损坏profiles拒绝读取；GET字节不变。

验证命令：node --test server/tomorrow/store-profile.test.mjs（4组组合测试覆盖六反例）；
node scripts/run-p5.cjs；archtest三文件合计13/13；fiveLayers --target40 24/40·35/56。
主仓store.json SHA256不变：5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。
不改冻结反例、聊天、前端、原始/呈现库，未部署。

诚实边界：buildProfiles需要显式传state和nowMs，不自动调度；两个画像需各自saveProfile，非双记录原子事务。
profileId规则占位使用summary-/facts-actor稳定ID便于CAS刷新，未使用prof-uuid；生产采用前可统一ID契约。
未知字段通过profile.unknown撤下记录，不伪造value。未实现LLM合成、SQLite可选投影和真实判断采用。
契约末句不落地生成器/采用与验收闭环存在范围差异：本批提供规则draft与显式旁路，不接生产。

最终全量2365/2365 exit0（原始输出附同目录store-profile-full-20261204.txt）。
根复审补充：validProfileBody读写校验null项/指纹数组/来源ID/禁忌引用，显式clock范围校验。
