# Agent 角色化方案 v1（2026-12-08，cc）

## 0. 背景与结论
一个同步回复的模型撑不起 Today 的程度。Today 的结构（本仓库证据）：
- 主模型可选：真实账号下发 `deepseek-v4.1-flash / minimax-m31-flash / glm-5.3`（`docs/research/today-original-20261205/forensic-rest.md:2110-2115`）；
- 异步子 agent：`Agent` 工具建持久异步任务（subagent_type generic|research，chatNextStep await|continue），`SendMessageToAgent` / `AgentList` / `StopAgent`；`BrowserUse` 异步（`docs/research/today-spec-module/02_产品生成规格书_V2.md:857-861`）；
- 云电脑 + 沙箱（11 个办公 CLI、agent-browser、34 个技能目录）；
- 记忆由 agent 用 `Memory` 工具自己维护，用量 `memory_updates` 单独计量。

同类开源（`docs/research/oss-20261205/distill-agent-memory.md`、`arch-openclaw.md`）共识：前台一个快模型；记忆在后台用更强的模型整理（LangMem 热路径/后台双通道、Letta 睡眠时 agent、Mem0 抽取+更新判定、Honcho 后台推导）；长任务交给异步 agent；agent 之间经共享状态交接（目标板 + 任务契约），不互相聊天。

**结论**：不做前台多 agent 讨论，做「1 个前台 + 3 个后台角色 + 1 个检查员」，按角色分模型、分计量、分测评。

## 1. 角色
| 角色 | id | 默认模型 | 状态 | 职责 |
|---|---|---|---|---|
| 前台对话 | `chat` | 全局默认（deepseek-chat → 实际路由 deepseek-flash） | 在用 | 回复、工具循环、memory_search、明说记住 |
| 记忆管家 | `memory_steward` | deepseek-flash + 思考(high) | **P1 已上** | 过时判断、检索注、**敏感度标注**、**规则槽位复核**（同一次后台调用） |
| 候选抽取 | `memory_extract` | 全局默认（不改） | 在用 | 结构化抽取候选，等用户确认；之后视 A3 计量并入记忆管家 |
| 画像撰写 | `profile_writer` | deepseek-flash + 思考(high) | 在用 | 「我对你的了解」重写（每轮后预写、纠正后立刻写） |
| 任务 Agent | `task_agent` | v4-pro + 思考（待测） | P2 | 异步研究/通用任务，对齐 Today `Agent` 工具 |
| 主动判断 | `proactive_judge` | v4-pro + 思考（待测） | P3 | 推送「该不该开口」，先影子运行对比规则 |
| 检查员 | `verifier` | v4-pro + 思考（待测） | P4 | 编造/时间/数字核对；**只记录不拦截**（用户决定） |

## 2. 底座（P0，已上）
- **角色登记表** `server/tomorrow/judge/roleModel.js`（L2）：每个角色的 provider / model / thinking / effort / timeoutMs / 计量类别 / 状态；`roleComplete(role)` 给出与 `lib/llm.complete` 同契约的调用入口；`roleTable()` 列出当前实际配置。
- **覆盖**：`TOMORROW_ROLE_MODELS`（JSON，按角色覆盖，只认合法值，坏 JSON 当没配）。
- **供应商接口**（用户决定：只留接口）：`deepseek` 可用；`openai_compatible`（GLM / MiniMax / Qwen 等）登记为不可用，配置了会明确返回 `provider_not_configured`，不静默回落。接入时按密钥规定走代理注入，不进环境变量。
- **计量**：每个角色带 `usage`（对齐 Today 八类），A3 由 DSH 按角色记账。
- **测评**：每个角色一套题，换模型/改提示词前必跑（`evals/agents/`）。

## 3. 选型实测（2026-12-08）
DeepSeek 接口实际只有两个模型：`deepseek-flash`（V4.1-Flash，1M 上下文，可看图）、`deepseek-v4-pro`。**`deepseek-chat` 和 `deepseek-reasoner` 两个旧名都路由到 deepseek-flash**（看返回的 model 字段核实），即我们以为的「推理模型」其实就是 flash 开思考。

记忆管家测评（`evals/agents/run-steward-eval.mjs`，30 条敏感度 + 12 条规则复核 + 8 条过时难例，k=2）：

| 配置 | 敏感度 | 高敏判成普通 | 规则复核 | 放过误判 | 过时 | p50 / p90 | tokens |
|---|---|---|---|---|---|---|---|
| flash | 56/60 | 0 | 21/24 | 3 | 16/16 | 1.0s / 1.7s | 8.2k |
| **flash + 思考** | 56/60 | 0 | **24/24** | **0** | 16/16 | 1.9s / 3.9s | 15.8k |
| v4-pro | 56/60 | 0 | 22/24 | 2 | 16/16 | 1.6s / 2.8s | 8.7k |
| v4-pro + 思考 | 59/60 | 0 | 22/24 | 2 | 16/16 | 6.1s / 17.0s | 23.9k |

选 **flash + 思考**：唯一零危险错误，速度可接受。敏感度的错都是偏严（「最近在减肥」「工作压力有点大」判成健康），方向安全。公开资料也显示 V4.1 Flash 在 agent 类任务上不输 V4 Pro（见汇报来源）。

## 4. P1 记忆管家（已上）
- 每轮那次后台维护调用里，再带两件（不新增调用次数；都标过/复核过时 0 调用）：
  - **敏感度**：给未标的生效条目（全局+主题，最多 20 条/次）标 normal / health / finance / identity / others / intimate。标签写回条目（不改正文、不升版本、不影响画像指纹）；正文变了标签作废。`isSensitiveMemory`：有标签按标签，没标签按规则（T9 + 补充词）兜底。
  - **规则复核**：规则槽位按新说法判旧条目失效后，模型复核「是不是同一件事、是不是明确换了」；判错的恢复（留 `slotRestoredNote`，恢复原到期时间）。先规则（快、当场生效）、再模型（纠偏）。
- 开关 `TOMORROW_MEMORY_STEWARD`。
- 真机交叉验证（8 条事实）：「膝盖不好」「老婆怀孕」→ health、「同事闹离婚」→ others，都不进画像；「基金会的公益项目」规则误判高敏 → 模型判 normal，进画像；「我在阿里做产品」被规则当城市把「我在杭州工作」判失效 → 模型复核恢复，画像写「你在杭州工作，在阿里做产品」。

## 5. 后续
- **P2 任务 Agent**：`task_create` 之外加异步任务（创建 / 查状态 / 追加输入 / 停止），任务页进度，结果回对话；先接 web 搜索/抓取与已有技能。上线前做角色测评（flash+思考 vs v4-pro+思考）。
- **P3 主动判断**：接 `brakePolicy.judgeSpeakForSend` 已留的模型位，影子运行，与 DSH 观察期日志比一致率。
- **P4 检查员**：离线全量（基准已有判官）+ 线上抽检只记录。
- 候选抽取并入记忆管家：等 A3 计量与 DSH #8 复测结果。
