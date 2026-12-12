# 信息流三批断点全量修复报告（2026-12-09，DSH 全权接手）

> 依据：DSH 四线信息流审计（`C:/todaycap/infoflow-*.md`）+ 交叉验证（`infoflow-verify.md`）→ 6 agent worktree 并行修复 → Lead 合并收口。
> 代码基线：master `c03c958` → 修复后 `53b37b5`。用户睡觉期间自动完成。

## 一、最终门禁状态（全绿）

| 门禁 | 结果 |
|---|---|
| 全量 p5 | **3648 pass / 0 fail / 1 白名单 skip / exit=0** |
| 隔离检查 | **`unchanged:true` + `p5Status:0`**（p5 不再写主库） |
| 卡片场景 | 规则兜底 6 包 / 15 张卡 / **0 问题**（真模型基线 13 卡 0 问题） |
| 部署 | 3803/公网 200、banner `53b37b5`、11 键开关 PASS |

## 二、P0 修复（5 项）

| # | 断点 | 修复 | 状态 |
|---|---|---|---|
| P0-1 | 聊天/语音原文不进事件层（事件表 Δ=0、chat/voice 恒 0） | `judge/eventSource.js` 加 chat/voice 判型+`events/ingest.js` 第 8/9 写入器+`application/chat.js` 接线；事件墓碑（删原话） | ✅ |
| P0-2 | feed/push 候选只有 plan 任务 | 新增 L3 `readModels/infoCandidates.js`（记忆/关系/日历也进判断） | ✅ |
| P0-3 | 语音桥绕过判断+强 noTools | `scripts/voice-bridge/server.mjs` 默认路由先走 `/api/tomorrow/intent`（composerRoute）；SSE 非 delta 事件透出判断结果+失败播报 | ✅ |
| P0-4 | 判断超时静默+口径分叉 | `routeIntent` 的 task 直接=composerRoute 结果（结构性清零危险方向）；输入框与聊天层单一判断+超时显式提示 | ✅ |
| P0-5 | 分类 12 类没接 | `cardFeedbackReasons`/`judge/classify` 接进判断层 | ✅ |

## 三、P1 修复（10+ 项）

| # | 断点 | 修复 | 状态 |
|---|---|---|---|
| A2 | 会话索引双存储断链 | 会话列表从 messages.json 派生+合并显式索引（**统一取 163 的 conversationsIndex 实现**）；convos 进 purge | ✅ |
| INF-01 | gloss 检索注从未生成（阈值 30000 字不可达） | 阈值改为 `min(全量档一半, TOMORROW_MEMORY_GLOSS_MIN_CHARS=3000)` | ✅ |
| INF-02 | QA 多题只回注第 1 题 | `chat/context.js` 全题回注 | ✅ |
| INF-03 | TCK 6 源只跑 4 | `TCK_SOURCE_CALENDAR/RELATIONS/VOICENOTES` 进 env-registry+运行态开关（默认关保持） | ✅ |
| INF-04 | TCK AI 选题断（10/11 model_bad_json） | 根因：`DEEPSEEK_THINKING=1` 时 reasoning 吃满 max_tokens→content 空。修 `cardTopics.js`（thinking:false+maxTokens 1200），live 复验 basis=model 3 题 1.7s | ✅ |
| INF-06 | 推送观察期闸全量截停 | 观察期结束开关可运维 | ✅ |
| PF-01 | 主链无轮询 | 可见时 30s 轮询+focus/回前台重拉；TCK 区 45s 轻量比对；写入后同步刷新 | ✅ |
| PF-02 | 公网 502 静默不重试 | `feedbackThen` 对 5xx/网络错误 toast+幂等重试一次 | ✅ |
| PF-03 | "不对"不持久（候选重现） | 新增 L3 `extractNegative`（owner+文本指纹），抽取入队前过滤 | ✅ |
| PF-05 | 断流无中断标记 | messageStore 持久 `interrupted` 标记+刷新显示"传输中断·未确认完成" | ✅ |
| PF-06 | 红点不跨设备 | 红点随轮询/focus/visibility 刷新 | ✅ |
| PF-07 | 同 hash 复用旧反馈 | TCK store 新批复用同 hash 时清旧 feedback | ✅ |
| A1 | 全局遗留接口无 owner（三账号 sha 相同） | 账号模式下 `/api/diaries`、`/api/memories/overview`、`/api/today-pages/*`、`/api/feature-flags` 一律 404（middleware+路由自守卫）；demo 模式保持兼容 | ✅ |

## 四、P2 修复

- A3 双轨 47 表盘点（`docs/plan/dual-track-tables-20261209.json`+防腐测试）
- outdated 取代上限 3→默认不限（`TOMORROW_MEMORY_OUTDATED_MAX` 可配）

## 五、修复过程中的关键决策（诚实记录）

1. **两套并行实现冲突**：158/160 与 163 对"事件层/会话索引"各做了一套（6 agent 并行导致重复劳动）。合并时**统一取 163 的完整实现**（带自己的测试），删除 158/160 的 3 个重复测试（chat-voice-event-producers/a2-conversation-index/convos-index）。
2. **隔离门禁被破坏**：p5 测试曾写主库（hash 变化）。根因：`p5-integrity.cjs` 的 `environment()` 没设 `STORE_DATA_DIR`→测试默认落 `data/app.sqlite`。修复：environment() 统一给临时目录；`audit-test-integrity` 测试改为"允许 p5 临时目录、仍禁 live 值"。
3. **layer-review/env-registry**：新文件补登记、env 键并集去重、证据行用 cc 的 `fix-layer-evidence.mjs` 修。

## 六、遗留/待观察

- **真机验证待做**：事件层 chat/voice 写入、语音桥判断、卡片轮询/502 重试、A1 接口 404——需在公网真机复验（本报告为代码+单测+门禁级验证）
- **两套实现的残留痕迹**：158 的 `store/eventCommands` 与 163 的 `events/record` 两套事件写入器都在（application 层调用已删避免双写，但 API 文件保留）
- **agent 的测评数据**（执行者 12/12 等）未在本轮复跑（代码改动后应复跑相关 evals）
- 下次部署需再同步（本报告时已部署 53b37b5）

## 七、提交记录

- 合并提交链：`c03c958` → 6 个 agent 分支合并 → `0c59020`（修复合并）→ `692eff6`（voiceNotes 隔离）→ `53b37b5`（environment STORE_DATA_DIR 统一隔离）
- 分支：`dsh/fix-agent-158`~`163`（worktree `D:/chatgpt today验证路径/wt-agent-158`~`163`）

## 八、图谱（2026-12-09 巩固后）已知限制

1. **同名不同人会合并成一人**（exact 归一只按名字，Graphiti 官方口径）：两个"张总"若同名会被并成一个 persons 行。缓解：关系页支持编辑叫法；彻底区分需 L2 四表/上下文锚点（留待后续线）。
2. 删单条记忆不联动删关系（注销才清）——cc 已知限制。
3. 规则版与模型版共用同一 TOMORROW_RELATION_EXTRACT 闸（未单独实现 TOMORROW_RELATION_RULE，独立 RULE 闸留待后续线）。
4. 只昵称不带称谓（"王丽明天来"）不触发（闸门 5.07%）。
5. 存量噪声已清洗（relations.json 18→11 边：测试号/business/Rust 删除）；新噪声由 entityValidate 拦截。
