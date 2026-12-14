# 第七轮 Today-Align · 交叉验证矩阵（lead 汇总）

> 依据编排卡 §2：每条关键结论至少 2 个独立渠道；实现者自检不算最终验收。V1/V2 均未参与实现，V1 从登录页真实走查；V2 独立注入/探针/越权/变体。
> 证据索引：`docs/evidence/today-align-r7-20261214/`、`docs/handover/today-align-walk/`。最终判定：**Gate 未达（S0=0；S1 有残留）**。

| 标准 / 维度 | 渠道 1（自动审计/数据） | 渠道 2（独立验证） | 结果 / 残余 |
|---|---|---|---|
| T1 实时同源（brief/批次/任务/时区） | A1 `brief_consistency` before 7→after **0**；A5 brief 同源快照/`/api/tomorrow/brief` 200（after2） | V1 after2：hero/brief 同源「1 张卡/带豆包/28 件待处置」；V2 after 时区 4/4 PASS、SH/LA/UTC 三处一致 | 主体 PASS；V1 after2 仍见 Today 批次卡不渲染/28 vs 任务列表 20 → S1 残余 |
| T2 懂你层干净（facts 分型/过滤） | A1 `facts_hygiene` before 5→after **2**；A2 factKind/autoCommit/eligible 读过滤 + curate facts 152→95；A5 insights 19→0 | V1 after：画像/照见测试题清干净；V2 after：注入 10 污染，画像/insights/candidates 干净，S1-A（proactive 虚构事实）after2 修复后 0 污染 | 主体 PASS（A1 2 条：QA 金丝雀口径待裁 + 成就 raw system_outcome）；记忆页仍见「我替你办成了」→ V1 S1 残余 |
| T2/T5 测试/助手动作不进懂你 | A1 red-proofs R3/R4 必红；A2 curate 归档 57 facts；A5 insightQuality；V2 8 变体含换措辞必红 | V2 after2 注入新号 D：proactive/inbox 仅 2 真实、hot/bundles/candidates 0 污染；A1/R 红证 9/9 | PASS（proactive/hot 修复由 V2 独立复核） |
| T3 个性化真实（灵感/快捷/空态/TIPS/placeholder） | A1 `static_surfaces` 27→**0**、`routes` 2→0；A4 static-scan-after 0/6 豁免/0 rejected；suggestions API proof | V2 after：14/14 探针、建议随数据变/空号 starter/真实 refs、allowlist 7/7+变体 8/8；V1 after：灵感动态/换一批/点选只填不发、Today 快捷动态；S6 TIPS API/static 验 | PASS（S4 技能/S7 余项未做；V1 after2 未逐项点 TIPS；V1 见「最近常被提到」仍无主题名 S1） |
| T4 材料是活的 | A1 `materials_quality` before 14→after **6**（旧 3 产物：复读/无关源/dangling/manifest）；A3 probe hijack 0/10、新产物 0 gaps/template=null、tidy 0/0/3 | V2 after：14/14 探针全过（提案/周报/照护/客户版/可视化 AI 现写、gaps=0、无 raw 错）；V1 after 材料盲评：周报模板/待办计划/照护/今日安排好，提案偏准备稿 | **部分**：新路径 PASS；旧产物 3 条仍 S1/审计红；客户版 23 待补、星期时区、weekly 新版本未列 → V1 S1 残余 |
| T4/材料登记 R3 | A1 cross_reads origin/列表/trace；lead `c4323506` 列表保留 origin；A3 workPipeline 版本/源指纹；p5 R3 回归 | V2 after2：新产物 withOrigin 9/11；V2 after：材料登记/taskWork/trace/anchors PASS；V1 after：照护 10 来源入列表 | 新产物 PASS；旧产物 origin=null（2）+ weekly 新版本不入列表 → S2/S1 残余 |
| T5 诚实（动态/数据源/标签） | A1 `feed_truth` 2→**0**、`source_truth` 8→**0**；A5 x9 真按指示筛/collect 真 probe | V2 after：数据源不假 active、动态按指示 PASS；V1 after：数据源诚实标「未真实探测不标 active」 | 数据源 PASS；V1 仍见全景/动态「按你的指示筛的资讯」标签与通用 AI 资讯 → S1/S2 残余 |
| T6 可操作（路由/材料/探针） | A1 `routes` 2→0；A4 suggestions 逐条实跑 composerRoute/routeIntent 0 非法；A3 V2 两 S1 修复 | V2 after：14/14 探针 PASS（`给这件事列个待办计划`不落 task、`帮我写周报模板`无 raw 错）；V1 after：14 条 UI 真发无 pageerror/超时 | PASS（V1 S1：客户版 23 待补、重复任务无 UI 提示、U2 重要发现标点） |
| T7 可追溯（P0 全来源） | P0 coverage：before orphan 82/必达边 63%；副本回填 tasks 27+proposal 1→orphan 82 不变、390/617=63.3%；overview 单测 2 pass | A1 cross_reads after 7（旧产物 dangling/origin）；V2 after 越权 19 deny/22 列表/10 伪造全 PASS；V1 U2 越权拿 U1 task 404 | **Gate FAIL**：全来源未达（写侧 origin/存量/必达边）；owner 隔离 PASS |
| T8 可自动化验证 | A1 audit/red-proofs/run/审计测试 18/18；V2 8 变体必红；A2 curate 测试；P0 coverage/backfill | V2 独立复核 allowed list/红证/变体；V1 真实走查/材料盲评；lead 交叉整合 | PASS（审计规则未被改/未塞未修项；allowlist 3 条合规） |
| D3 用户实际体感（一票否决） | — | V1 before S0=0/S1=16，6 项 2/1/2/2/2/2 → after S0=0/S1=13，4/3/3/3/3/3 → after2 主体修 2 项但 S1 仍余 | **Gate 未达**（S1 未清零；不得宣称内测就绪） |
| D4 对抗/交叉（数据注入/越权/时区/实时） | A5/A2 读口过滤；A1 audit 域 | V2 before→after：主段 23/9→28/4；探针 12/14→14/14；越权全 PASS；时区 after 4/4；allowlist 7/7、红证 9/9、变体 8/8；after2 S1-A/B PASS | 无越权/无 S0；残余见 V1/V2 列表（weekly 新版本、旧产物、历史 tck GA26、验收过滤过宽、tck/today 新号不重生成、summary state none、admin/params） |
| D5 生成内容盲评（V1/V2） | A1 materials 规则 | V1 材料盲评（周报模板/待办/照护/今日安排/照护 visual 好；客户版/短周报/旧产物差）；V2 D5：提案 2→4、周报 2→4、照护 4→4、今日安排 2→4、灵感 2→4.5、照见 2→3（after2 修复 hot/bundles 后应≥4 待复评）、画像 2→4 | 部分通过；照见 after2 修复待 V1/V2 重打分；客户版/旧产物仍差 |
| D6 代码/架构/安全 | arch/fiveLayers/layerReview/env/data-map（新模块归层+重锚，arch 测试通过）；tsc 0；db-check PASS；owner 隔离测试 | V2 越权/伪造/旧产物 owner/anon/密钥全 PASS；A1 审计 allowlist 复核；V1 U2 隔离 404 | PASS（除 p5 见 §7/README；无越权/密钥泄漏） |
| D7 生产/运维（lead） | 只读 PEB/health；未写生产/未部署 | lead 后续：合并→备份→clean copy Gate→apply→部署→只读 smoke→恢复演练 | **未做（lead）**；当前交付为分支+副本证据 |

## 关键结论（独立渠道）
- `/api/tomorrow/brief` 404 修复：代码/middleware 实测 + V1 after2 登录走查截图（双证）。
- 照见 hot/bundles 污染修复：V2 after2 API 复读 0 污染 marker + V1 after2 页面词扫描 0 命中（双证）。
- S1-A 虚构事实：V2 注入 after2 0 命中 + A1 facts 残留仅 raw system/canary（不同渠道）；仍余记忆页 system_outcome（V1）。
- 模板截胡修复：A1 materials 审计/探针 + A3 probe + V2 14 探针 + V1 材料正文（多证）；但旧产物未重生成（A1/V1 双证）。
- P0 全来源：P0 coverage-scan + A1 cross_reads + A1 after coverage + P0 单测（均未达）；V2 仅验证越权/隔离，不替代 P0。
- 最终：**无 S0；S1/S2 与 Gate 未达以 V1/V2/A1 独立报告为准**；修复/复验清单见 `docs/evidence/today-align-r7-20261214/README.md` §8。
