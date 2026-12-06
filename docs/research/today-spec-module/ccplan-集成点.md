# cc 方案 × 现状集成点验证与遗漏清单（ccplan-集成点）

> 日期：2026-12-05 · 性质：**只读验证**（读材料+读代码，未改一行代码、未跑服务、未写仓库文件）。
> 前置声明：**cc 5 周方案原文未在磁盘找到**——C:\todaycap、agent编排（target/复盘/today-plus/tmp）、Desktop、D:\wcheat、本会话缓存均无；原文只存在于 lead 与 cc 的对话中（已两次向 lead 索要、与 agent-25 交叉确认）。本清单以 lead 指定的**六集成点**为轴：每点给出我方实测事实（文件:行号），遗漏项按「cc 方案必须补什么 + 为什么」落笔；lead 拿到 cc 原文后按第七节勾对表逐条核销，勾销项即 cc 已覆盖项。

## 一、结论（一句话）

六集成点全部实测：卡片体系（schemaV2 五层 + renderEnvelope + actionRefs）与 A3 三级审批矩阵**已经上线且被测试冻结**，计费账本对卡片**零覆盖**，入口收敛**已有 S1–S5 方案**——cc 的 5 周计划若按「从零建卡片/直接上 TCK 运行时/新开迁移线/不计费/不接 A3」落笔，会在 ①③④⑤⑥ 五处与冻结现状硬冲突；TCK 必须是**新开关**而非升级 CARD_SCHEMA_V2，cc 的④迁移必须**并入** ENTRY-CONSOLIDATION 而非另起炉灶。

## 二、六集成点现状（我方实测事实）

### ① 现有卡片体系 + 38 张卡上屏现状

- **schemaV2 五层**＝`server/tomorrow/judge/contract/CARD-SCHEMA.md`：§三叶子/复合块、§四容器嵌套与尺寸、§五样式与受限任意值、§六三动作名与挂载点、§七槽位解析与反馈闭环；§二统一信封 `{object,schemaVersion:2,manifestVersion:3,id,version,kind,name,summary,type,engines.abi:'json-card/v2',sizes,defaultSize,defaultState,locale,surface,sections,actions,slots,evidence,unknown}`。
- **渲染器**＝`public/card-v2-renderer.js`（2199 行）：常量 VERSION=2/MANIFEST_VERSION=3、MAX_DEPTH=8/MAX_NODES=256/MAX_ACTIONS=20（L9–19）；结构白名单 LEAF/COMPOSITE/SECTION_ROLES/SLOT_KEYS（L36–39）；`validateNodeTree` 结构/块/容器/actionRefs 整卡 fail-closed（L557–707）；**actionRefs K2 契约** `[{id,mount,ariaLabel?}]`、mount∈inline/footer/icon、同 id 全卡只挂一次、孤立引用拒绝（L680–698、L794–830）；**renderEnvelope** `{card,taskVersion}`→DOM、taskVersion 自动进 hostContext（L2138–2158）；校验顺序=先结构/块/动作 fail-closed 后样式 fail-soft（L2055–2083）。
- **上屏链**＝`server/tomorrow/application/feedBatches.js` L45–61：Feed 今日浏览视图 → dayKey 分组批次 → `CARD_SCHEMA_V2==='1'` 时经 `generateCardJson(card,{dialect:'feed/v1',kind:'task',actionPayloads})` 转 v2（转换失败 422 `feed_batches.card_invalid`），关态原样 v1 卡；`readModels/feed.js` 提供判定/过滤权威（view=today 放宽过滤、decision 照抄保留，L44–52、L116–122）。
- **38 张卡的真实角色**：38＝交付包 TCK 样本，**只作对照品，不进产品渲染链**（CARD-SCHEMA.md L4「不再回挖样本」；ARCH-板块机制v2「不执行 TCK（安全选择）」；ROADMAP ADR-001「卡片用 JSON 声明式，不上 TCK/TSX」）。今日页首屏实测 6 张卡/3 批（`docs/deliveries/batch-feed-ui-20261204.md` L31）。

### ② 冻结测试清单（TCK 升级会破坏哪些）

| 测试 | 锁死什么（升级破坏点） |
|---|---|
| `server/tomorrow/card-api.test.mjs` | 信封 `{card,taskVersion}`；taskVersion=权威 task.version 非 card.version；无版本 409 `card_v2.task_version_unavailable`；读竞态 409 `card_v2.task_version_conflict`；关态 404 且**零读**（L12）；renderer DOM 断言「回应这件事」按钮/details 折叠/unknownBlocks 空（L37–46）；wire 归一化拒绝 NaN/undefined/循环/超 256KiB（L25–29） |
| `server/tomorrow/generate/schemaV2.test.mjs` | 六方言统一（cards/v1·cardgen/v1·generate/v1·pipeline/v1·feed/v1+存储信封）；冻结限额：深度 8、256 节点、list≤12、kv≤16、timeline≤24、text≤2000、表 8 列 40 行、图表点数≤1000（L55–67）；样式白名单 fail-closed、`className`/`svg`/`javascript:`/raw CSS 拒绝（L69–80）；方言混用拒绝、progressCompare 不反推 total |
| `server/tomorrow/generate/generate.test.mjs` | v1 六块白名单；unknown kind 拒绝（仅 GENERATE_USE_DEFAULT 放行）；SHA-384 canonical 寻址；`web.open` 的 `javascript:` URL 拒绝（L12） |
| `server/tomorrow/ds-wire-e1-chat.test.mjs` | 聊天线：助手消息键集 `{id,role,text,ts,mode,seq}` 冻结（L613–623）、message.delta 拼接、情绪只取自用户原文——cc 若动聊天协议必红 |
| `server/tomorrow/card-actions-tiers.test.mjs` | A3 三级矩阵在服务端 `runCardAction` 强制：L1 auto/L2 owner/L3 confirm、管理偏好只许 ≥ 地板 |
| `server/tomorrow/feed-batches.test.mjs` | batchId=dayKey 派生、游标 AES-GCM/owner 绑定/15min 过期、`snapshot_changed` 409、北京日界、v2 opt-in 且关态零依赖（L47–58） |
| `server/tomorrow/env-registry.test.mjs` | 任何新 `process.env.X` 必须登记 `docs/env-registry.json`，不登记=红（L1–2、L32–40） |

### ③ 灰度开关（TCK 是新开关还是升级）

- `docs/deployment-flags.md` L7：**CARD_SCHEMA_V2 默认 0**（「Enable only with matching card renderer」）；FEED_BATCHES 默认 0；CARD-SCHEMA §十「显式启用，默认关；不隐式开启 GENERATE_BYPASS/MANAGE_BYPASS/STORE_PROFILE；关态不迁移/注入/写入」；卡片 API 关态=404 零读（card-api.test 锁定）。
- **结论：TCK 必须是新开关，不能升级 CARD_SCHEMA_V2**。升级会：①改变关态零读契约；②违背 §九.6 反例「v2 不会误投 v1 渲染器」；③与 env-registry 登记门冲突（新开关须 default 必填、feature-flag 类别）。

### ④ 计费维度（卡片有没有计费关联）

- `server/tomorrow/billingLedger.js` L4：**三维 `chat_runs / deepseek_search_requests / tavily_credits`**；SQLite `CHECK (dimension IN (…))` 三值硬约束（L22）；限额 env `TOMORROW_BILLING_<DIM>_LIMIT`；`billing.test.mjs` L288 锁 `Object.keys(dimensions)` 与三维集合相等。
- **卡片零计费关联**：`generateCardJson`/`generateArtifact`/`feedBatches` 全程无 billingLedger 挂钩。cc 若把卡片生成改为 LLM 直出（AI 生成卡），成本无维度可挂：加维度=改 CHECK 约束+新 env 登记+限额配置+`billing.test` 维度集合断言变红，全部要做。

### ⑤ 入口收敛方案（cc 的④迁移怎么并）

- `docs/plan/ENTRY-CONSOLIDATION.md`：S1 入口注册表→S2 转发/降级→S3 路由清单化+清单门（新路由不登记即红）→S4 服务入口收敛（server-3803 合并）→S5 占位清理；§五 5 个决策点（muse 去留/遗留路由节奏/3803 合并/端口 3701vs3000/外部分享链）**卡在主导拍板，cc 不能单方面收口**。
- 合并方式：cc 的④迁移（遗留路由/卡片方言）与 S3/S5 是同一件事的两层——S3 管 HTTP 面、CARD-SCHEMA §一管 payload 面；必须并入 S 步序列（每步独立提交、可回滚、p5 全绿、清单门），**不能两条迁移线并行无开关双改**。

### ⑥ 卡片动作的审批三级矩阵（A3）

- `server/tomorrow/application/cardActions.js` L17–21：`ACTION_TIERS = {connector.navigate:'L1', 'chat.composer.fill':'L2', 'web.open':'L3'}`；地板 `L1:auto / L2:owner / L3:confirm`（`store/managementPreferences.js` L9–12，ALLOWED=rank≥floor 只许收紧）；`runCardAction` 服务端强制（L161–188）：L2 执行前复验 owner、L3 prepare 只登记待确认意图，`stage:'confirm'` 需 requestId+consent=true 才签发可执行回执（L145–154）；`receiptKind:'browser_report_only'`——**服务端从不执行，浏览器执行**。
- **TCK 可执行代码的动作没有 tier**：`actionTierOf` 对未知 type 返回 null → 400 `action.unknown_tier` fail-closed 拒绝（L164）。cc 若引入 widget.mjs 类可执行卡：要么映射进三动作白名单过 A3，要么新增「可执行动作类」=全新审批面（无 tier/无地板/无管理偏好/无回执/无测试），安全底线（batch2-review L53）直接回退。

## 三、cc 方案的遗漏清单（每项：cc 没提什么 + 为什么必须补）

1. **没提卡片体系是「已上线冻结态」而非零起点**。必须补：5 周计划第一步是读 CARD-SCHEMA.md + card-v2-renderer.js + 跑 p5 全量，把「升级/并存」写成增量，而不是重开卡片体系。（证据：renderer 2199 行已上线，today 页批次流在跑，BOARD.md L3）
2. **没提信封与版本语义**。必须补：`{card,taskVersion}` 信封、taskVersion≠card.version、409 三态（unavailable/conflict/stale）被 card-api/schemaV2/feed-batches 三个测试锁死；TCK/新卡片体系改信封即红。
3. **没提冻结反例与限额清单**。必须补：CARD-SCHEMA §九六组反例 + §三初始资源预算（text2000/list12/kv16/timeline24/表8×40/图1000 点/动作20）是「升级不得越界」的边界，计划里要附「保持绿的测试清单」。
4. **没回答 TCK 与 CARD_SCHEMA_V2 的开关关系**。必须补：TCK=新开关（默认关、registry 登记、default 必填），升级 CARD_SCHEMA_V2=破坏关态零读与 v1/v2 不互投契约。
5. **没提卡片计费挂载**。必须补：三维账本对卡片零覆盖；LLM 生成卡的成本归属/限额/预占-结算-核对三态要落进 billingLedger（维度集合被 billing.test 锁死，改动需配套迁移）。
6. **没提 A3 审批对接**。必须补：白名单外的可执行代码无 tier 即 400 拒绝；可执行卡动作要么收敛进三动作，要么扩展审批矩阵（新 tier/地板/管理偏好/确认回执/审计/测试）。
7. **④迁移与 ENTRY-CONSOLIDATION 重复**。必须补：并入 S1–S5 序列而非新开迁移线；5 个决策点要显式列为「等待主导」依赖项，排期不得越过。
8. **没提聊天线冻结**。必须补：ds-wire-e1 锁消息键集/情绪来源；若 5 周含聊天改动（handoff/loop.* 前端消费），先过这批测试再动。
9. **没提环境变量登记门**。必须补：新开关/新计费维度 env 不登记 env-registry.json = CI 红。
10. **没提 38 样本的定位**。必须补：38 TCK 包只是对照品；「不执行 TCK」是已定安全决策（ARCH-板块机制v2 L14、ROADMAP ADR-001），把「还原 38 卡可执行渲染」当目标与「声明式 JSON 白名单」冲突，须先翻 ADR。
11. **没提批次流耦合点**。必须补：feedBatches.js L60 从 v1 `card.elements.actions` 形状取 actionPayloads 转 v2——生成侧改形状会连带批次上屏 422；迁移顺序必须「生成→批次→渲染器」同步骤完成。
12. **没提测试登记纪律**。必须补：新测试须登记 p5TestFiles 并 `node scripts/update-p5-manifest.cjs <用例数>`，不登记不算数（DSH-TASK-CARD L4）。

## 四、给 cc 五周计划的嵌入建议（合并顺序）

```
W1 读六集成点材料 + p5 全量绿基线（不改代码）
W2 主导拍板 5 决策点（muse/3803/端口/路由节奏/外部链）——cc 计划显式挂依赖
W3 ④迁移并入 ENTRY-CONSOLIDATION S1–S3（注册表→转发→清单门），每步独立提交
W4 计费新维度 + A3 可执行动作审批扩展（先契约后实现，冻结反例先行）
W5 三开关（FEED_BATCHES/CARD_SCHEMA_V2/TCK）按序灰度 + 全量回归 + 交叉验证
```

## 五、cc 原文到手后的勾对表（lead 用）

| 遗漏项 | cc 原文提了吗 | 勾销/待补 |
|---|---|---|
| 1 卡片体系已冻结 | ☐ | |
| 2 信封/版本语义 | ☐ | |
| 3 冻结反例与限额 | ☐ | |
| 4 TCK=新开关 | ☐ | |
| 5 计费挂载 | ☐ | |
| 6 A3 审批对接 | ☐ | |
| 7 ④迁移并入 S1–S5 | ☐ | |
| 8 聊天线冻结 | ☐ | |
| 9 env 登记门 | ☐ | |
| 10 38 样本定位/ADR | ☐ | |
| 11 批次流耦合 | ☐ | |
| 12 测试登记纪律 | ☐ | |

## 六、本报告未覆盖/待核

- cc 原文逐字核对（未到手，见前置声明）。
- agent-25 的「运行时 5 函数」线（@todayai-labs/tck API 为 D 级未确认，材料中无「5 函数」定义）。
- 真机开态实测（MANAGE_BYPASS/CARD_SCHEMA_V2 开态行为未在本轮验证）。
