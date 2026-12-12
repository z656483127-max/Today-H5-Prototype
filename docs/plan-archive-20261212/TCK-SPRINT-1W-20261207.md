# TCK 一周冲刺（2026-12-07 ～ 12-11）——取代 ROADMAP-20261207 中的 TCK 部分

依据：TCK-复刻技术方案-v2（用户提供）+ cc 对 38 个真包的复核。前端迁移、投递 9 态、任务 8 态顺延到冲刺之后。

## v2 方案复核结论
- 采纳：运行时极简、重点在 bundler + 生成规范；卡片由 LLM 按规范逐张生成（推翻 ADR 的"人工模板"路线）；根容器 className 锁死；选题与生成分两步、允许返回空。
- 修正：38 包实测用到 5 个运行时符号（Action 34 / defineManifest 37 / defineSlots 6 / useResolvedSlots 6 / useTheme 1），不是 2 个——全做，成本可忽略；manifestVersion 实测为 2(29)/3(6)，宿主两者都收。
- 补强（必须）：v2 一期不做沙箱，但我们的卡片代码由第三方模型生成、宿主不隔离 JS → 加编译期 AST 闸门：import 白名单（react / @tck/runtime / lucide-react）、禁 window/document/fetch/eval/Function/globalThis/import()，不过即降级。约半天。
- 复用现有：选题 = 现有判断层（keep/reform/defer/drop，drop 即"今天不说"）；失败兜底 = 现有 card-v2-renderer.js JSON 卡。
- 宿主做成不依赖框架的 ES 模块，直接嵌入 tomorrow.html，不等前端迁移。

## 日程
| 日 | cc | DSH |
|---|---|---|
| D1 | 运行时 5 符号 + 宿主加载器（校验/importmap/React 单例/Shadow DOM）；无头浏览器加载 38 真包，统计渲染成功数 | 重传完整交付包；完整环境装 esbuild/tailwindcss v4/archiver，验证构建 |
| D2 | bundler：esbuild + Tailwind v4 + :host 包装 + tck-coarse 变体 + SHA-384 + ZIP；3–5 个真包换 import 重建，截图对比 | 写 bundler/宿主单测：哈希不可变、篡改拒绝、format/abi 拒绝 |
| D3 | 生成：规范 SPEC + 生成 prompt（few-shot 正反例）+ AST 闸门 + 字段规则校验 + 重试 1 次 + JSON 卡兜底 | 整理 few-shot 样例（去个人信息）；规则校验器测试 |
| D4 | 接线：生成层出包 → 存储 → GET /api/widgets/v1/[hash]/bundle.tckb → batches 返回 hash+兜底；tomorrow.html 今天页挂宿主，开关 TOMORROW_TCK=1 默认关 | 动作桥：chat.composer.fill 接输入框；env 登记 + p5 清单 |
| D5 | 真实数据端到端演示、修问题 | 全量 p5 + archtest + 实机验收截图 |

验收：真实数据 → 自动生成卡片 → 通过闸门 → 今天页渲染；38 真包加载成功率；10 张生成卡根 className 全一致；任一卡抛错显示兜底不白屏。

## 合同范围扩展（采纳 DSH ccplan-集成点 12 项，2026-12-06）
D1 "定合同" 不只定 6 文件，同时定：
1. 定位：升级+并存，不是零起点。现有 schemaV2 JSON 卡（renderer 2199 行）保持原样，作为 TCK 的兜底与开关关闭时的唯一路径。
2. 开关：新开 `TCK_CARD`（默认 0，登记 env-registry），不复用 CARD_SCHEMA_V2；关态零读零渲染变化。
3. 信封：`{card,taskVersion}` 不改；TCK 产物以并列可选字段挂在批次项上（仅开态出现），批次流 生成→批次→渲染 同一步完成。
4. 动作：卡片内只允许三动作名，经现有 runCardAction 走 A3 三级矩阵；AST 闸门在构建期拒绝白名单外动作，运行期 A3 再拒一次（双闸）。可执行代码本身不是"动作"，由 AST 闸门管。
5. 计费：卡片生成的模型调用需新维度（拟 `card_generations`），涉及 CHECK 约束迁移 + billing.test，需用户批准。
6. 前端迁移并入 ENTRY-CONSOLIDATION S1–S5，不另开迁移线。
7. 冻结测试：先列"保持绿"清单（card-api/schemaV2/generate/feed-batches/card-actions-tiers/ds-wire-e1/env-registry），TCK 只新增不改动；确需改动逐条报批。
8. 证据分级：运行时 5 符号 = A 级（38 包 import 语句程序化统计：Action 34、defineManifest 37、defineSlots 6、useResolvedSlots 6、useTheme 1）；其余 65 个 API 为 D 级，不实现。
9. 已有决策冲突：旧口径"不执行 TCK（安全选择）"由用户 2026-12-06 推翻（TCK 为核心），以 AST 闸门 + A3 双闸 + 开关默认关 作为安全替代。
