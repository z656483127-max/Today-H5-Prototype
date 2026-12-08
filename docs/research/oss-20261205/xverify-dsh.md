# 独立核验报告 · DSH 线

> 核验对象：`C:/todaycap/arch-dsh.md`
> 核验方式：**只读**。web_fetch GitHub raw 原始文件 + GitHub REST API 元数据 + 本机安装态只读读取。未改任何代码/profile。
> 核验时间：2026-12-05
> 核验人：agent-117（受 lead 委派）

## 0. 结论（一句话）

**机制命名准确**——`emit/waterfall/parallel/serial/bail` 五种分发模式、`effect/disposer` 可逆注册、`inject` 依赖驱动激活，**三者均为官方一手概念，逐字可对上**。共核 11 条断言：**属实 8、夸大 2、错误 1**。唯一硬错误是"guide 过时两代"这一数字口径；两处夸大均为"来源归属"层面（把自撰内容说成"官方原样"）。

---

## 1. 断言核验表

| # | 报告断言（摘） | 判定 | 原始证据 |
|---|---|---|---|
| 1 | `deepseek-ai/deepseek-harness` 存在，291,111★，MIT，TypeScript monorepo，topics `ai-agents`/`cordis`/`dsh`/`dsh-plugin`，2026-08-13 公开，`pushed_at` 2026-11-28 | **属实（微差）** | API：`stargazers_count=291116`（报告 291,111，差 5，快照漂移）；`license=MIT`；`language=TypeScript`；`topics` 四项完全一致；`created_at=2026-08-13T11:56:32Z`；`pushed_at=2026-11-28T12:36:09Z`；`description="DeepSeek Harness: Everything is a Plugin."` |
| 2 | Cordis **五种事件分发模式** `emit/waterfall/parallel/serial/bail` 是官方公共契约 | **属实** | `docs/cordis-primer.md` 原文："then dispatch them as `emit`, `waterfall`, `parallel`, `serial`, or `bail` depending on whether listeners observe, wrap, fan out, run in order, or stop at the first bail value." 并附完整 Dispatch Modes 表 |
| 3 | **可逆注册**：`ctx.effect()`/`ctx.on()` 返回 disposer，卸载按逆序撤销 | **属实** | 同上："**Registrations are reversible effects.** Prompt sections, tool schemas, adapters, providers, and listeners are installed through `ctx.effect()` or `ctx.on()` so reload and teardown unwind them predictably."；"Every registration should have a disposer... If teardown order matters, keep the related work in one effect so disposal unwinds in the intended sequence." |
| 4 | `inject` 依赖激活（缺则 PENDING，齐了自动激活），行顺序无加载语义 | **属实** | 同上："**Declare service dependency via `inject`.** A plugin that names required services waits until those services exist, so load order is expressed through service requirements rather than manual boot sequencing." |
| 5 | "There is no privileged core to patch."；agent loop 本身是插件、可配置替换 | **属实（逐字）** | `docs/architecture.md`："**There is no privileged core to patch**: you extend dsh by mounting a plugin beside the others, and registrations are effects that unwind when their plugin unloads."；"Every part of the product is a plugin, including the model adapter, the tool registry, the session log, and **the agent loop itself**" |
| 6 | 上游 master `apps/cli/package.json` = `0.2.3-alpha.3`；本机 = `0.2.2-rc.5` | **属实** | raw `apps/cli/package.json` → `"version": "0.2.3-alpha.3"`；本机 `D:\deepseek\resources\app.asar\dsh\package.json` → `"@deepseek-ai/dsh-desktop-runtime"`、`"version": "0.2.2-rc.5"`、`"@deepseek-ai/dsh": "0.2.2-rc.5"` |
| 7 | SessionEventMap master **14 类**；SurfaceEventType **5 种**；`surfaceOp` = `append` 或 `{op:'replace',startSeq,endSeq}`；`deriveMessages()` 是投影 | **属实（精确）** | `docs/subsystems/session.md` 逐条列举恰好 14 个核心成员（turn/start、turn/end、step/start、step/end、user/message、developer/message、system/message、assistant/message、assistant/attempt、tool/call、tool/result、request/header、request/context、session/end-seed）；`SurfaceEventType` 恰为 system·developer·user·assistant/message + tool/result 五种；`SurfaceOp` 定义与报告一字不差 |
| 8 | 本地是 V4；guide 讲的 `SESSION_FORMAT_VERSION=0` | **属实** | 本机 dependencies 含 `dsh-session-format-v0-to-v1`、`v1-to-v2`、`v2-to-v3`、`v3-to-v4` 四个迁移包；guide README 明写 "`SESSION_FORMAT_VERSION = 0`（pre-release，不做兼容承诺）" |
| 9 | ①版「guide 已过时**两代**」 | **错误** | 按报告自己列出的迁移链 `v0→v1→v2→v3→v4`，guide 的 v0 与本机 v4 相差**4 个格式代**（4 个迁移包，本机实测确认）。"两代"把差距缩小一半，会低估迁移/回滚成本 |
| 10 | 分发模式表"**文档表格原样**" | **夸大** | 官方表只有 4 列：`Mode / Awaited? / Dispatch Order / Has Return Value?`。报告的"典型用途"列（含 `session/event`、`agent/pre-step`、`session/flush`、`agent/turn-stopping` 等具体事件名）为**自撰推断**，不在该表内（虽可从 architecture.md 与 guide 佐证，但非"原样"） |
| 11 | "Cordis（5 个概念，`docs/cordis-primer.md`）"＋表列 Plugin/Context/Service/Fiber/Typed Events | **夸大（来源错位）** | 官方 primer 标题为 "**Cordis In Five Ideas**"，五条是：plugin-implements-Service / context-as-service-repository / **inject** / Typed Events / **reversible effects**（**不含 Fiber**）。报告的五概念框架实来自 **guide 仓 §4「Cordis 框架速成：五个概念」**，却标注为官方 primer——事实元素都在官方文档内，但框架与出处张冠李戴 |
| 12 | 生态：awesome-dsh-plugin 26,228★ / 10,643 fork / 523 open issues / CC0 | **属实（微差）** | API：`26229★ / 10645 forks / 526 open issues / license=cc0-1.0`（差 1/2/3，快照漂移） |

---

## 2. 重点问题：机制命名是否准确？

**结论：核心命名全部准确，可放心引用。**

- "五种事件分发"——官方原文用的正是这五个词，且官方明确它是**公共契约**（"The dispatch mode is part of the event's public contract"），报告附带说明的 JSDoc `@mode` 静态校验亦属实（"document it with an `@mode` tag so the generated catalog can check declarations against dispatch sites"）。
- "可逆注册"——官方原文即 "Registrations are reversible effects"，disposer/逆序卸载语义属实。
- `waterfall` 语义（listener 收 `(...args, next)`；不调 `next` 即短路；"只注解/观察者必须委托，决策所有者才短路"）——官方原句："A policy listener can return without `next()` when it owns the decision, while a listener that only annotates or observes must delegate." **逐字可对**。
- 唯一术语层面的偏差：官方叫 **dispatch modes（分发模式）**，不是"五种事件"；报告的正文其实一直写"五种分发模式"，只有总述句"五种事件分发"略松。**不构成错误**。

**建议改写的只有出处标注**（断言 10、11），事实不动。

---

## 3. 最严重的 3 个问题（本线）

1. **「过时两代」低估格式代差**（断言 9）：v0 与本地 v4 差 4 代。会直接影响"要不要读旧 session 文件/要不要回滚"的判断。
2. **「文档表格原样」把自撰列说成官方原表**（断言 10）：官方 4 列，报告 5 列。
3. **「Cordis 5 个概念出自 cordis-primer」张冠李戴**（断言 11）：该框架来自 guide；官方 Five Ideas 是另一组（含 inject、可逆 effect，不含 Fiber）。讽刺的是——**报告标为"过时"的 guide，正是这段框架的真实来源**。

---

## 4. 未覆盖 / 无法验证（不要当作"没问题"）

- 本机 `node_modules/@deepseek-ai/` **338 个包**、`docs/` 是否真被裁剪：未逐一计数/列目录，仅确认 `dsh/package.json` 版本与迁移包存在。
- 报告 §7（subagent 六后端、准入默认值 maxDepth=1/maxActiveSubagents=8）、§8（preset order 取值 -100/0/50/100–199）、§6（工具五段管线）未逐条比对 `docs/subsystems/*`，仅 architecture.md 层面吻合（architecture 确认 `agent/pre-step`、`agent/request`、`llm/stream`、三个 `tools/*` 为 waterfall，`agent/turn-stopping` 为 serial）。
- 报告对 `agent/request` 的使用描述与 master 一致，但 master 已将该 hook 标为 **deprecated**，报告未提，属时效性风险（非错误）。
- 生态清单里一长串第三方插件（`dsh-jev-plugin`、`dsh-equip-engine` 等）**未逐个核实存在性**。
