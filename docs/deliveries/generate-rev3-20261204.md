# 生成层 rev3 补完交付 · 2026-12-04

分支 `gpt/generate-rev3`；基线本地 HEAD `ed0cc5f`。本批把 GPT 额度中断留下的未提交半成品（schemaV2/dialects/测试/service 接入点）审查、补齐并收口，未改主仓、未 push、未部署或启停服务。
契约基线：`server/tomorrow/judge/contract/CARD-SCHEMA.md`（v2：五层 + 五方言迁移表 + 三项损失 + 六组反例 + 旁路分步采用）。

## 结论

- 五层声明校验器与五方言显式适配器已在生成层落地；`CARD_SCHEMA_V2=1` 时生成入口 `generateArtifact` 能真实产出五层卡片 JSON（canonical JSON → SHA-384 内容寻址 → owner 目录落盘），默认关。
- 契约六组反例均有对应测试并补齐缺口；全量 p5 **2400/2400，fail 0，exit 0**；架构 **13/13**，fiveLayers **24/40、35/56** 无新增跨级边；`git diff --check` 通过。
- 仍是“生成层单层”交付：宿主渲染、动作桥、slots 注入、失败卡、反馈闭环与真实生产消费入口未实现（见“边界”），不能据此宣称卡片功能整体完成。

## 写域与改动

| 文件 | 性质 | 内容 |
|---|---|---|
| `server/tomorrow/generate/schemaV2.js`（新，GPT 半成品保留） | 五层声明校验器 | `CARD_KINDS`/`assertCardJson`/`validateStyle`/`validateCardV2`/`resolveCardSlots`；叶子+复合块、容器嵌套预算、样式白名单、三动作、槽位解析、反馈声明 |
| `server/tomorrow/generate/dialects.js`（新，本批补完） | 五方言显式适配 | `DIALECT_SOURCES` 冻结来源；五个旧方言+`card/v2` 入口；补 `cardgen` 图表/callout tone 显式迁移、真实 pipeline `local_` 假 hash 处理、cards/v1 规范化信封、身份/kind 缺失的明确拒绝；全部映射写入 `migration.notes` |
| `server/tomorrow/generate/service.js`（GPT 6 行接入点补完） | 生成入口接线 | v2 分支仅 `CARD_SCHEMA_V2=1` 且非文档格式时启用；v2/format 冲突明确拒绝；`cardId` 透传；v2 产物 meta 记录 `schemaVersion:2`；关态 v1 旧链字节级不变 |
| `server/tomorrow/generate/schemaV2.test.mjs`（重写） | 契约测试 | 6 组契约反例，使用真实源形状（cardgen 九生成器、pipeline buildBatch widget、feed presentCardContract、cards/v1 原始/规范化卡、generate/v1 载荷）与入口开关组合 |
| `package.json` | 挂载 | 新测试加入 `p5TestFiles`，进入全量门禁 |
| `server/tomorrow/archtest/fiveLayers.mjs` | 归层登记 | schemaV2/dialects 按生成层 L4 登记（仅被 service L4 与彼此引用，无跨层导入），否则架构门禁报“新增运行时模块需要归层” |
| 本报告 + `generate-rev3-20261204-evidence.txt` | 交付证据 | 命令与原始输出摘要 |

## 五层契约对照

- **第一层 叶子/复合块**：15 类叶子、7 类复合块、chart 九族在白名单内；共同字段 `{id,type,style?,actionRefs?,span?}`；卡内 ID 唯一；未知块整体拒载并返回 `unknownBlocks`（不静默丢块）；text/list/kv/timeline/table/chart/actions/payload 与图表点数预算按契约冻结（超限拒绝不截断）；inlines 仅结构化文本段；链接仅 http/https（拒 javascript/data/file）；图片要求 https+宿主批准来源注册表；progress 不伪造总量，progressGroup 保留 ratio 并对百分比展示值做一致性拒绝。
- **第二层 容器/嵌套/尺寸**：唯一容器结构 row/col/grid + children/gap/align/tracks；tracks ≤8 轨（auto 或 fr 1..12）；span 仅 grid 且有界；深度≤8、节点≤256、JSON≤256KiB、循环/重复 ID/嵌套 actionRefs 拒绝；sections 五 role 有序且至少一处非空可访问内容；sizes 限 fill-auto/1x1/2x1 且 defaultSize 必须在内；`defaultState` 强制空（不实施持久补丁）。
- **第三层 样式**：卡级与节点级同一白名单（accent/theme/density/tone/radius/spacing/typography/hover/transition + 7 个字段化逃生舱限值）；色板与动作色受控；theme 可声明 light/dark 两套 token 或 auto；surface.gradient 仅两色+angle(0..360)；`className`/`style` 字符串/url()/var()/calc()/任意 CSS 属性/raw SVG/未知属性整体拒绝；reduced-motion 不可由声明覆盖（宿主职责，测试固化“声明该字段即拒绝”）。
- **第四层 三动作**：`chat.composer.fill{text≤16000}` / `web.open{url,title?}` / `connector.navigate{connectorId 且必须在宿主注册表}`；描述符 variant primary/secondary、color 仅 sky/red；actionRefs 仅 footer/inline/icon（icon 必须 ariaLabel），同 actionId 二次挂载/嵌套点击区拒绝；旧 `card.dismiss` 不进桥三动作，迁入 `migration.feedbackActions`（not-interested）。
- **第五层 槽位/反馈**：`slots.actions.defaultValue` 与 `slots.updatedAt.defaultValue`（null 或带时区 ISO+label）；`resolveCardSlots` 优先级“已校验宿主注入（含显式 []/null 清空）> 声明默认”，未知 slot/动作拒绝，非法 timestamp 置 null+unknown，且解析不修改不可变卡片；反馈只做声明边界（adjust 2000/两条建议、report 两类，未知值拒绝），不执行用户请求、不伪造 owner/阈值权威。

## 开关与接线（实测行为）

| 环境 | 输入 | 行为 |
|---|---|---|
| `GENERATE_BYPASS`≠1 | 任意 | 返回 `{enabled:false}`，零读取零写入（Proxy 反例） |
| 仅 `CARD_SCHEMA_V2=1` | 任意 | 仍 `{enabled:false}`：开关不互相隐式开启 |
| `GENERATE_BYPASS=1` | 旧 v1 载荷 | v1 旧链保持（schemaVersion:1、字节/接口不变） |
| `GENERATE_BYPASS=1` | `dialect=card/v2` 或 `payload.schemaVersion=2` | 明确 `card_v2.disabled`，v2 不会静默按 v1 接收 |
| 两开关均开 | `dialect=card/v2` + 五层卡 | 校验→canonical JSON→SHA-384→owner 落盘；meta 记 `schemaVersion:2`/`card-v2.json`；同载荷幂等同 hash、跨 owner 隔离、篡改拒绝 |
| 两开关均开 | 显式 `generate/v1` 等旧方言 + 分类 kind | 迁移为五层卡后同样落盘（身份需显式 id/cardId，不发明 id） |
| 两开关均开 | 缺方言、分类 kind 与卡 kind 不一致、未知 kind | 明确失败（`card_v2.dialect_invalid` / `classification kind mismatch` / 校验错误），失败不建目录不落半卡 |
| 两开关均开 | v2 载荷 + `format` | 明确 `card_v2.format_conflict`，不让文档格式分支静默接收 v2 输入 |
| 任意 | hostSlots | 独立于内容寻址信封解析；显式 []/null 清空默认；不改写卡片字节与 hash |

说明：本分支**没有新增 HTTP 卡片生成入口**。现有 `app/api/tomorrow/documents/route.js` 只做 pdf/docx/pptx/xlsx 文档格式，不传方言；v2 接入点在服务层 `generateArtifact`。这是契约“本批只定契约/不改现有生产协议与渲染器”的边界内实现，不是全链路产品接线。

## 五方言迁移（来源核对基线 e1662f6 的代码形状）

| 方言 | 本批显式映射要点 |
|---|---|
| `cards/v1`（lib/cards.js） | body→sections body children；timeline.time→displayTime+at:null+unknown；`chat.fill` 字符串→`chat.composer.fill{text}`；`open.url`→`web.open{url 校验}`；`card.dismiss`→反馈记录；default/ghost→secondary 并记依据；custom 不猜：无分类 kind 待确认，有分类 kind 才采用；规范化存储卡 meta/feedback 信封只记 note 不冒充证据 |
| `cardgen/v1`（lib/cardgen.js） | timeline.time 同上；grid.items{n,k}→container(grid)+statTile(label:k,value:n)；progressCompare→progressGroup 保留 ratio、不反推 current/total；`chart{chart,data,label}`→v2 `chart{kind,series[{label,points:{x,y}}],ariaLabel}`（只保留有限数值与索引坐标，不补造数据点）；callout tone warn/info/success/error→amber/sky/green/red；accent→style.hexColor；tagLabel/meta/createdAt/feedback 只记信封未迁移 |
| `generate/v1`（generate/service.js v1 产物） | 数据 grid{columns,rows}→table（与布局容器不混名）；六块预算/时间校验复用；旧产物无 id 时要求调用方给 cardId，不补造身份 |
| `pipeline/v1`（server/pipeline/generate.js） | manifest 投影（schemaVersion1/manifestVersion3/abi v1 校验）；slots 声明 vs 运行时取值分开；summary→body text；`local_` 假 hash 不进入卡片（note 记录，产物寻址由生成服务真实 SHA-384 计算）；不宣称已完成编译型 widget 导入 |
| `feed/v1`（presentation/feed.js） | 七要素保持语义与来源；`uncertainty.recorded` 不丢；actions.type→三动作，payload 由调用方显式提供，`enabled===false` 不冒充授权（过滤并记 note）；taskId 保留目标关联、不当产物 hash |
| `card/v2` | 直接五层校验，不做迁移 |

迁移必须显式声明 dialect；混用旧/新字段默认拒绝（timeline 同时 time/at、grid 同时 items/columns/rows、chart 同时旧 chart 与 kind/series 等）；所有映射依据写入 `card.migration.notes`。

## 反例覆盖（契约 §9 六组）

| 组 | 覆盖 | 未覆盖/说明 |
|---|---|---|
| ① 方言冲突 | 混合 columns/rows 与 items{n,k} 拒绝；progressCompare 不捏造 total/current；time 无日期不补今天（at=null+displayTime+unknown）；timeline time+at 混用拒绝 | 真实 Today 生产数据消费者未接（无调用点） |
| ② 递归与非法块 | 深度 8 接受/9 拒绝；256 节点接受/257 拒绝；循环、未知块（unknownBlocks）、重复 ID、越轨 span 整卡拒载 | — |
| ③ 样式注入 | className/url()/rawSVG/未知属性/javascript·data 链接/越界任意值拒绝；light/dark/coarse 合法组合验证；transition/hover/typography 边界；gradient 两色+angle；reduced-motion 不可声明覆盖 | “分别验证 light/dark/coarse 渲染”属宿主实现，本层只验证声明 |
| ④ 动作/slot | 未知动作拒绝；空 []/null 注入确实清空默认；同 ID 双挂载/嵌套挂载拒绝；icon 必须 ariaLabel；mount 白名单仅 footer/inline/icon（GPT 原实现多出的 `text` 已按契约删除）；填框 payload 多余字段拒绝；connector 必须注册表 | “填框不发送、导航不授予连接权”是宿主行为，本层只保证声明形状与注册表边界 |
| ⑤ 反馈/权限 | 反馈声明边界、未知建议/举报类型/阈值字段拒绝、owner 字段拒绝、dismiss→反馈而非动作、伪造 migration.feedbackActions 拒绝 | 跨 owner/旧版本 adjust、202 重生成、requestId 幂等/异载荷冲突属于反馈与存储分支（store-feedback/manage），本分支无这些 API，未做运行时验证 |
| ⑥ 开关/版本/寻址 | 默认关零读写；v1 关态拒绝 v2 输入；v2 产物 canonical JSON 与 SHA-384 寻址、四哈希独立（不把 bundle 假 hash/taskId 当产物 hash）；slots 运行时解析不改写旧 hash；不支持时结构化失败不落半卡；unknown kind 不默认 | “受控失败卡”渲染是宿主职责，本层返回结构化错误而非卡片 |

## 验证（本机实测）

- `node --test server/tomorrow/generate/schemaV2.test.mjs server/tomorrow/generate/generate.test.mjs server/tomorrow/generate-prod.test.mjs`：**19/19 pass**（含 6 组契约测试）。
- `node scripts/run-p5.cjs`（`p5TestFiles` 全量，含新测试）：**2400 tests / 2400 pass / 0 fail / exit 0**。
- `node --test server/tomorrow/archtest/dependencies.test.mjs server/tomorrow/archtest/p0.test.mjs server/tomorrow/archtest/fiveLayers.test.mjs`：**13/13 pass**；fiveLayers 原范围 24/40、完整运行时 35/56（无新增跨级边）。
- `git diff --check`：通过（无空白错误）。
- 环境：Node v24.14.0；本工作树内 `npm ci` 安装依赖后运行。曾用跨盘 `node_modules` junction 跑出 159 个与实现无关的 `next/server` 解析失败，换真实安装后全绿；该现象只作环境说明，不作为代码结论。
- 原始输出摘要见 `generate-rev3-20261204-evidence.txt`。

## 边界（没做什么/没验证什么，必须保留）

1. **无生产消费接线**：lib/cards.js、lib/cardgen.js、server/pipeline/generate.js、presentation/feed.js 均未改为调用 `adaptCardV2`；五方言迁移只在测试中与真实源形状验证，未有真实宿主入口迁移过卡。生成入口 v2 分支可由服务层调用，但当前唯一 HTTP 生成入口（documents 路由）只走文档格式。
2. **宿主侧未实现**：主题渲染、图标注册表、动作桥、slots 注入、失败卡、可访问性、内容隔离均未建设；契约三项损失（计算→预计算+宿主白名单格式化、无自定义 SVG、受限样式）只在声明侧限制，不等于宿主已完成。
3. **反馈闭环未接**：useful/not-interested/adjust/report 的 202、requestId 幂等、版本冲突、重生成新 hash 属其他分支，本分支未实现也未运行时验证。
4. **未运行**产品回归 13 条、真实 HTTP/浏览器、真实模型、生产 3803；未部署/重启/推送。
5. pipeline `local_` 假 hash 只做到“不进入卡片内容并记 note”，真实采用需由调用方用真实内容重算 SHA-384；v2 产物 hash 由生成服务计算。
6. 分类 kind 是权威输入：旧方言迁移时以 `labels.kind` 覆盖源卡 kind（无分类则拒绝），`custom` 不猜成 insight，无分类时显式待确认。
7. cardgen 旧 chart 迁移只覆盖 `{chart,data,label}` 数字序列形状；无法识别的旧图表结构仍拒绝，未做通用推断。
8. 未改主仓、未碰其他工作树；工作树内 `node_modules` 为本地安装（gitignored），不进入提交。
