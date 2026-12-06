# 原始材料提取报告（线 10）—— 交付包三份核心文档逐字提取

> 只读三份原始材料（完整读完，不跳读、不臆测）+ 仅对照 `复盘/CURRENT-STATE.md`（2026-12-05 版）做偏差判断。
> 材料：① `00_先读这一份.html`（下称【先读】）② `01_规格文档/01_全量数据总册.html`（下称【总册】）③ `01_规格文档/02_产品生成规格书_V2.html`（下称【V2】）。
> 出处标注格式：文件简称 + §章节。

---

## 一、交付包怎么读（作者原话）

### 1.1 读法：四层、按依赖顺序，不按文件名
【先读】§02 原文："**现在的文件名是按生成时间排的，不是按逻辑排的。** 直接按文件名读会乱。按下面四层读。"
- 第 0 层（先 20 分钟知全貌）：① 全量数据总册（"所有数据的汇总索引"）② 产品生成规格书 V2（"**21 章施工图，13 步实现顺序**"）。
- 第 1 层：七个架构层按 L0→L7：L0 证据底座（128 路由=81 页+47 API）→ L1 客户端外壳（Electron 进程、34 个 WebBridge、79 IPC）→ L2 PlatformHost（45 个本地工具 schema）→ L3 前端应用层（87 页+1,740 文案）→ L4 TCK 卡片层（7 文件格式/SHA-384/Shadow DOM）→ L5 接口层（**"判断层长什么样"**）→ L6 云端执行层 → L7 数据层（9 库/7 表/8 迁移）。
- 第 2 层（写代码时查）：L5b 数据模型 / L5c API 全量清单 / L5d Schema 绑定尝试。
- 第 3 层（复盘与边界）：复盘V2 / 复盘覆盖度 / 前期矛盾清单（5 已解决+4 未闭合）。
- 第 4 层（方法论，可选）：工程级蒸馏全册（最早，数字已修订）、蒸馏规范、工程量化规格书（"**已被 V2 取代，可跳过**"）。

### 1.2 给什么、不给什么
【先读】§01：该给约 22 MB = 19 份 H5(872KB) + 15 个核心数据文件 + TCK 包 227 文件(0.9MB) + 业务源码 81+126 文件(6.4MB) + 工具 schema(~100KB)。
三个错误做法（原文 ❌）：全部打包（255MB/12,631 文件，其中 98.7MB 是 1.26.0 旧版，"对 Codex 是纯噪音"）；只给 19 个 H5（"等于给了一堆没有数据的报告"）；给 `_unpacked/` 全部（12,067 文件大部分是第三方库，"Codex 不需要读库，需要读业务代码"）。
明确不给：1.26.0 双 asar(98.7MB)、platform_host(30.5MB，108 个 .NET 程序集 96 个是运行时库)、_inventory 调试文件、jsx_trees v1/v2（"v1 无层级，v2 testid 错误传播"）。

### 1.3 抄与不抄核心矩阵（作者原话）
【先读】§03 一句话原则："**照抄它的「管道」，不抄它的「判断」。** 管道 = 连接器/存储/呈现/执行——这些是基础设施，抄了省几个月。判断 = 推送筛选/记忆抽取/卡片生成——这些反正要换，抄了等于白做两遍。"
- ✅ 照抄 6 项：①TCK 卡片运行时（"它最扎实的工程创新……重做要几个月"）②连接器三层架构（连接器→技能→卡片）③存储分层（9 库/7 表/8 迁移/双槽凭证/离线队列，"v1→v8 八次迭代是踩过坑的"）④桌面端能力矩阵（18 个 windows_* + 30 个 ghost schema）⑤UI 设计规范（GitHub Primer+Phosphor+Radix+508 精确类名）⑥141 条 API 路径（"**只有路径，没有请求/响应体**。请求响应格式要自己设计"）。
- ⚠️ 半抄 2 项：①推送判断管道——**数据结构可抄**（候选事件/路由结果{route:fast|queue|refuse, confidence, reasonCode}/重要度/actOutcome 9 态/双阶段反馈），**判定逻辑自己写**（"什么算重要、何时该推、何时该沉默"）。②数据模型——2,657 个 schema 字段可抄，但"**不要试图去找这个绑定**"（已验证：api-client 方法体只有 url/security/headers，没有 .parse()；141 条路径里只有 68 条能找到域内候选，高置信只有 1 条；正确做法：按业务域手工配对，"约 2 天"）。
- ❌ 不抄 5 项：推送筛选算法、记忆抽取、卡片生成、任务编排、Prompt 组装（全在服务端）。

### 1.4 ★ 判断层什么时候换（作者原话，全文）
【先读】§04 标题即答案："**什么时候融入 Tomorrow——这是最关键的顺序问题**"。
错误顺序（原文）："① 完整复刻 Today（含它的判断层）→② 跑通、验证→③ 拆掉判断层，换成 Tomorrow 的→④ 重跑一遍。**问题：判断层反正要换，先造一套再拆 = 做两遍。**而且第②步的"验证"验的是它的逻辑，不是我们的。"
正确顺序（原文）："**管道照抄，判断层从第一天就是我们的**：① 照抄管道（连接器/存储/TCK/执行）② **判断层留一个【空接口】，先填最简实现（比如"全都推"）** ③ 打通一条端到端深链，验证管道能用 ④ 把 Tomorrow 判断层填进那个接口 ⑤ 对比②和④的效果——**这时候才第一次验证了 Tomorrow 的价值**。关键差别：**第②步的空接口，从第一天就在等我们的判断层。管道建完不用动。**"
判断层接口（§4.1）：Today 输入 {candidate, history}；我们要加 user_state {capacity(它没有)/context(部分有)/relationship(它没有)/timing(它只事后标注)}；输出 {action: push|defer|**silent**|quarantine, reason, confidence 0~1}。原文结论："**它缺的核心只有一句：这条信息，对这个具体的人，此刻，意味着什么。**……有 9 种行动状态，没有一种叫「他现在接不住，别说」。"
第一步（§4.2 原文）："**不要先铺 81 个页面。**先做一条完整的深链"：一个连接器→存 IndexedDB+服务端→判断层(第一版全都显)→生成一张卡片(照抄 .tckb)→用户点「不感兴趣」→反馈落库→下次判断用上。"这一条链跑通 = 验证了管道能用 + 判断层能插 + 反馈能闭环。后面 80 个页面，都是这条链的变体。"

---

## 二、全量数据有什么（清单 + 关键数字）

### 2.1 关键数字（大数口径，以【先读】§06/复盘V2 为准）
【先读】§07 汇总卡：界面可还原 **89%** · 组件 **1,054** · 样式类 **2,812** · 数据模型 **2,657**（22,012 字段）· API 路径 **141** · 工具 schema **72**（45 本地+27 云端）· **5 项算法拿不到** · **0 可复制成品**。
【总册】header 十卡：2,812 className / 1,054 组件 / 8,157 JSX 节点(145 chunk) / 537 testid / 644 data-* / 1,775 i18n key / 242 枚举组 / 807 颜色 / 433 事件 / 131 API 调用点。
【先读】§06 关键口径（必须用大数）："L3 里报的「组件 129/className 562/i18n 352」是**只扫 81 个页面模块**得出的。后来扫全 376 个 chunk，真实数字是 1,054/2,812/1,775，差 5-8 倍。**用大的那组数**。"同理 JSX 节点：总册 8,157（145 chunk 当轮）→ 复盘V2 的 **11,410**（先读 §06 表"JSX 树（11,410 节点）"）。**V2 的 header 数字（129/562/352/822 token/2,755 模块）全部是旧口径。**
其他关键数：128 路由(81 页+47 接口)、141 契约(634 路径字面量)、1,736 枚举值、38 个 tckb 包(37 卡片)、9 个 IndexedDB 库(canonical-chat 7 表 v1→v8)、8 个实时事件、34 个 WebBridge 模块、79 IPC(44 调试)、6 种角色风格/6 种性格预设、7 个推送数据源、推送 9 态、任务 8 态、投递 4 态、反馈 2 段×3 维、24 次 `llm|human|rule` 枚举（【总册】§1.1："它明确区分三种判断主体"）。
版本差异（【总册】§07）：1.26.0→1.27.1：chunk 366→376(+10)；**共有 234 个 chunk 内容变化=0**（"整体替换式构建"）；testid 528→537；API 112→118(+6 全是 ongoing)；i18n 1,732→1,775(+50，40+ 条 ongoing)。新 API：/v1/ongoing-recommendations、/v1/ongoings、/{ongoingId}、/{ongoingId}/automations、/history、/lifecycle。

### 2.2 数据文件清单（三份材料各自的口径）
⚠ **"22 数据文件"在全部交付包 HTML 中检索不到**（唯一命中是 L1 §2.3 "22 个文件，9 个模块"，指 dist/app/modules，非数据文件）。原始材料只有三张不同清单，**待核**：
- 【总册】§0.2 "全部数据文件（**13 份**）"：all_classes.tsv(266KB,2,812条) / all_components.tsv(61KB,1,054) / all_i18n_keys.tsv(50KB,1,775) / all_data_attrs.tsv(16KB,644) / all_testids.tsv(14KB,537) / all_enums.tsv(14KB,242组) / all_events.tsv(13KB,433) / all_api_calls.tsv(10KB,131) / all_colors.tsv(8KB,807) / jsx_trees.json(1,112KB,145 chunk/8,157 节点) / version_diff_full.json(8KB) / all_hooks.tsv+all_tags.tsv(2KB,48 hooks/96 标签)。
- 【先读】§1.2 "必给的 15 个核心数据文件"（含优先级）：zod_full.json(6,293KB,2,657 模型·必给) / jsx_trees_v3.json(1,127KB,11,410 节点·必给) / all_classes.tsv / arbitrary_classes.tsv(508 精确像素类名) / api_paths.csv(634 条) / api_full.tsv(141 契约) / all_components.tsv / all_i18n_keys.tsv / i18n_zh.json(1,740 条) / all_enums.tsv / all_testids.tsv / css_variables.tsv(108) / event_handlers.tsv(676) / conditional_v2.tsv(420) / route_chunks.tsv(128 路由→chunk)。
- 【V2】§19 数据文件索引（18 行≈21 文件）：zod_full.json(6.44MB) / zod_fields.csv(973KB,22,012 行) / zod_enums.csv(1,736 枚举) / api_full.tsv / api_paths.csv(135KB) / route_chunks.tsv / modules.tsv(81 模块) / module_chunk_map.tsv / components.tsv(129 组件) / ui_classes.json(562) / module_ast.json / module_i18n.txt(352) / module_flags.tsv / module_features.tsv(2,755 模块特征) / chunk_graph.tsv(987 chunk) / tools_full.txt(27 云端工具) / i18n_zh·_en·_ja·_zh-Hant(1,740×4) / prod_inventory.tsv(3,964 文件)。
- 【总册】§10.1 给 Codex 的导入顺序（9 步）：zod_full → all_components(取前 60) → jsx_trees → all_classes → all_colors → all_i18n_keys → all_enums → all_api_calls+api_full → all_testids。§10.2 验收三法：testid 验页面、className 逐条 grep 验视觉、枚举验状态（"出现枚举外的值，就是错"）。

---

## 三、21 章施工图 + 13 步实现顺序（【V2】）

### 3.1 21 章（h2 编号 00–19 + 16b，恰好 21）
00 怎么用（A 级证据 94%/B 5%/C 1%；三条硬边界）｜01 实现顺序｜02 技术栈（Electron 28+/Next.js 16.4.5 App Router+Turbopack/zod v4/Dexie/zustand/TanStack Query；8 个 @todayai-labs 内部包）｜03 目录结构（app.asar 1,892 文件；主进程 index.js 10.70MB/289,565 行**未混淆**；prod.asar 62,452KB）｜04 路由全表 128 条（opal 30 页；page.js 统一形状 R.c()/R.m()；今日页三版本共存 V1/V2/V3）｜05 API 契约 141 条（三层：api-client→BFF 47 route.js→服务端黑箱；"**没有 .parse()**"）｜06 数据模型 2,657/22,012（推送判断管道最有价值；fact≤32KB/evidences≤100/gref 正则/幂等键 26 处/分页对象 81 个；业务域：未归类 2,067）｜07 工具清单 72（云端 27 全 schema；本地 45=ghost29+fs14+clipboard2+system4+screen2+battery1；文件/GUI 自动化硬限制原文）｜08 存储模型（三层存储；9 库；迁移链 v1→v8；记忆 4 文件内联机制原文）｜09 状态机与实时事件（8 事件；canonical-chat 事件处理实证）｜10 组件规格 129｜11 UI 设计系统（调色板/6 角色风格配色/精确尺寸/76 条 className 样本）｜12 界面文案（352 key；zh/zh-Hant/en/ja 各 1,740）｜13 Feature Flags（**确认的真实开关只有 2 个**：today_page_v3_enabled/profile_character_choice_enabled；三级回退实证）｜14 桌面外壳（契约双端生成；34 WebBridge 带版本号；同步参数硬编码 15s/60s/5s/300s/5s/60min/24h）｜15 云端执行环境（Debian12/阿里云内核/1.92GiB 无 swap/microsandbox/11 个办公 CLI/34 技能目录）｜16 构建与发布（build-info 原文：**生产包从 dev 分支构建**；双发行体系 todayai.cn/today.ai；发布主体新加坡 PTE）｜16b 今日页卡片客户端渲染（20 组件；token 键名映射 11 个；hue 三维控制；**修正了初版错误**）｜17 卡片运行时 TCK（7 文件 ZIP/SHA-384 只校验 3 文件/2 个 external(react+@todayai-labs/tck)/单卡 10-18KB/37 卡片/6 个带 slots 的卡片动作全是 composer.fill/A2UI_PROTOCOL_VERSION）｜18 未闭合项 8 条｜19 数据文件索引。

### 3.2 13 步实现顺序（§01，原文要点）
01 搭骨架：Next.js+Electron 双壳，跑通 128 路由骨架
02 建数据层：2,657 zod schema（优先级：推送判断管道→任务状态机→连接器绑定→定价→卡片）
03 建 API 客户端：141 契约薄封装（baseUrl https://api.todayai.cn，bearer）
04 建 BFF：47 条 route.js（只转发+鉴权+轻加工）
05 建设计系统：562 className+822 token（核心 token：底色 #ffffff/#1c1c1e、主色 #008aff、backdrop-blur-[25px]、rounded-[18px]/[34px]）
06 建布局壳：两层 _layout-client.tsx（外层管侧栏/导航/离线态，内层管 opal 容器）
07 逐页实现：**今日页→对话→记忆→任务→健康→档案→引导→定价**
08 接状态：**"7 个 feature flag"+28 状态机**（flag 走 useFeatureFlag(key,default)，值从 /api/feature-flags 拉）
09 接存储：9 个 IndexedDB 库（canonical-chat 7 表+v1→v8 完整；其余 8 个仅有库名按需补）
10 接实时：8 事件+WebSocket（chat.message_ready.v2 等；处理 needPull 分支）
11 接原生：45 个本地工具（net10.0 自包含单文件）
12 接云端：27 云端工具+沙箱（Debian12+microsandbox+11 CLI+agent-browser+34 技能目录）
13 接卡片：TCK 运行时（7 文件 ZIP+SHA-384+Shadow DOM+宿主 React 实例共享）
§01 原文关键提醒："**第 01–06 步不依赖服务端。第 07 步之后的页面能看能点，但数据是空壳。真正的数据流要等服务端配合——这部分本规格给不出。**"

---

## 四、作者标注的"做不到 / 边界"

1. 【先读】§0.2：5 项算法确定拿不到（服务端）：简报筛选(router 判定)/记忆抽取/卡片生成/任务编排/Prompt 组装。"但这 5 项恰好是我们本来就要换掉的部分……构成阻碍的是**顺序搞错**。"
2. 【先读】§05：**已知边界 8 项"不要再花时间找"**：①推送筛选算法②记忆抽取规则③卡片生成 prompt④任务编排逻辑⑤Prompt 组装(/v1/agents/default/context 需 admin)⑥API 请求/响应体绑定（编译期剥离→按业务域手工配对 2 天）⑦云端 34 个技能名（只有计数）⑧卡片 hue 枚举值（服务端传入，客户端只有默认值）。
3. 【先读】§5.1：**不要抓包**——启动参数 `--disable-features=LocalNetworkAccessChecks,NetworkServiceSandbox` + Electron 硬编码 proxy bypass，"**所有 HTTP(S) 代理都是失效的**"，"之前有人试过 mitmproxy，抓不到任何东西……不要重复。"
4. 【V2】§00.3 三条硬边界：①服务端算法"客户端二进制里**一个字节都没有**"②原始符号名已被压缩（128 个 .map 全是 53 字节空壳，无 source map）③接口级 schema 绑定不可确证（"第 06 章给出的是域级对应，不是点对点绑定"）。
5. 【总册】§9.2 材料硬边界 7 项：服务端 5 算法/API 响应 schema 绑定/云端 34 技能名/8 个 IndexedDB 库字段结构/DesktopAutomation.ps1 正文(.NET 资源未定位)/卡片 token 表(模块 243583，内联 vendor bundle)/动画时序。§9.3：其中第 6 项"可以再试"（搜 token 特征形状）——**注意：该建议基于的五个词 bold/light/dark/soft/deep 在【V2】§16b 被证伪为 Phosphor 图标权重，不是 hue；此建议是错假设产物，勿按此挖。**
6. 【V2】§18 未闭合 8 项：①API↔schema 点对点绑定②服务端 5 算法③8 个 IDB 库结构④云端 34 技能名⑤DesktopAutomation.ps1⑥**141 vs 375 API：静态扫描与运行时流量差 234 条（"需抓包"——但抓包被 5.1 阻断，构成闭环死结；替代路径：从 api-client 360KB chunk 找函数级绑定，"这条未做"）**⑦组件 JSX 嵌套树⑧动画时序。
7. 【先读】§06 可信度分级：高=JSX 树/className(业务元素覆盖 86-96%，缺失在 SVG 内部)/数据模型/组件 props/API 路径/工具 schema/文案；中高=状态机 242（"枚举值完整，转移条件部分缺失"）；中=IndexedDB（canonical-chat 100%，其余 8 库只有库名）；低=云端技能。

---

## 五、材料内部矛盾与数字演进（影响照抄正确性）

| 项 | 旧口径（勿用） | 新口径（用这个） | 出处 |
| --- | --- | --- | --- |
| 组件/className/i18n | 129 / 562 / 352（只扫 81 模块） | 1,054 / 2,812 / 1,775（全量 376 chunk，差 5-8 倍） | 先读 §06、总册 §9.1 |
| JSX 节点 | 8,157（145 chunk） | 11,410（jsx_trees_v3） | 总册 §0.2/§04 vs 先读 §1.2/§06 |
| 状态机 | 28 状态机（V2 第 8 步） | 242 枚举组 | V2 §01 vs 总册 §01 |
| feature flag | "7 个"（第 8 步） | 实证只有 2 个 | V2 §01 vs §13 |
| hue 枚举 | 初版"bold/light/dark/soft/deep" | 已修正=Phosphor 图标权重；hue 枚举在服务端 | V2 §16b |
| 数据文件份数 | 13（总册）/15（先读）/≈21（V2 §19） | 无"22"的原始出处 | 待核 |
| 云端技能 | 34 个目录 | 只有计数，无名称 | 先读 §05 #7 |

---

## 六、与我们实现的偏差（对照 复盘/CURRENT-STATE.md 2026-12-05）

> 只做"原材料 vs 现状"的事实对照；原型代码未读，代码级偏差待核。

1. **与作者正确顺序一致**：我们自建判断层（热度+RRF+置信度、labelProducer、三级审批 A3 等，见 CURRENT-STATE 拼接计划 17/21），符合【先读】§04"判断层从第一天就是我们的"、§03"不抄 5 项算法"。未发现"先复刻 Today 判断层"的逆行。
2. **深链 vs 全面铺开**：作者明确"不要先铺 81 个页面，先做一条端到端深链"（§4.2）。现状未记载页面数与深链打通状态——**待核**：我们是否已打通"连接器→存储→判断→卡片→反馈闭环"再铺页面。
3. **数字口径风险**：若我们的 SPEC/复盘引用了 V2 header 的 129/562/352 或总册 8,157，属于旧口径，与【先读】§06"用大的那组数"冲突——建议按 1,054/2,812/1,775/11,410 复核 target/ 文档。
4. **API 数量风险**：原始静态只有 141 契约，运行时 375 条（差 234，【V2】§18 #6），且抓包路径被 proxy bypass 堵死（【先读】§5.1）。我们公网实测 3803 200（CURRENT-STATE）说明已有自己的 API 面——但"与 Today 真实 API 面差多少"无材料可对照，**待核**。
5. **卡片层**：作者要求 TCK 照抄（7 文件 ZIP/SHA-384/Shadow DOM/仅 2 个 external，【V2】§17）。现状未提及 TCK 格式实现——**待核**是否照抄了包格式。
6. **hue/技能名等边界**：作者 8 项边界里 hue 枚举、云端 34 技能名拿不到（【先读】§05 #7/#8）——若我们文档声称"已还原 hue 枚举/技能全名"，即为越界声明，**待核**。
7. **数据文件口径**：任务书称"22 数据文件"，原始材料无此数（13/15/21 三套并存）——需要 lead 给出 22 的来源，否则以【先读】§1.2 的 15 个必给为准。

## 七、本报告局限
- 仅读 3 个 HTML + CURRENT-STATE；L0–L7 其余 14 份规格、复盘V2、prototype 代码未读，§六中标注"待核"项需他线补。
- 报告文件名按现有 `orig-<线名>` 约定取名 `orig-00.md`（本线 = 先读 + 全量数据总册 + 产品生成规格书 V2；任务书 `<线>` 未指明取值，如 lead 另有命名请改名）。
