# Tomorrow 对话体验与逻辑重构 — CC 交接（2026-12-17 CST）

> 给接手推进的 CC / coding agent。先读本文件顶部的事实与约束，再读代码；不要把本文件里的“设计方向”当成已实现。用户最近反复强调：产品是服务人的，不能拿内部流程/问卷/模板替代理解；要从第一性原理解决，不能以点盖面，也不能生搬其他项目的多 agent 架构。

## 0. 核实时间与当前状态

- 核实时间：2026-12-17 约 10:15 CST（2026-12-16 约 18:15 PST）。
- 仓库：`D:\todaycap\wt-muse2`。
- 代码基线：`master`，`c9f46c6e70cf0b617957321c944e2423d63ef61a`，核实时工作树干净。本交接文档是后续 docs 提交；实际 HEAD 以 `git log` 为准，代码基线/当前部署仍是 c9f46c6e。
- 生产部署目录：`D:\chatgpt today验证路径\demo-acceptance`。
- 当前生产：c9f46c6e；本地 `http://127.0.0.1:3803/api/health` 最近核实为 `status=ok`。
- 部署日志：`C:\todaycap\logs\deploy-seconds-fix-c9f46c6e.out`；部署 smoke 4 pass / 0 fail / 1 skip（带会话 probe 当时未提供会话凭据而 skip）。
- 本次部署后尚未完成新的真实手机端最终验收；用户截图横跨部署前后（截图时间约为 09:07–09:23 CST，部署完成约 09:29 CST）。不要把旧截图直接当作当前线上行为，也不要把部署 smoke 当成端到端产品验收。
- 部署/巡检沿用现有流程（`D:\todaycap\sync-muse2.ps1 -CheckOnly` → `-Full`，按既有 runbook）；新 CC 不要未经用户确认自行部署或清理生产数据。

## 1. 已修复并部署：秒级相对提醒（仅这一项已上线）

用户原始问题：“十秒钟后提醒我睡觉”被设成 8:59–09:00（整分钟、虚假 1 分钟区间、提醒已到点/重复卡），实际是 `workTime.js` 的相对时长解析用 `Math.ceil(n/60)` 把秒向上凑成分钟。

本次已改并部署（PR #46）：

- `workTime.js`：秒级相对时长保留 `now + n*1000`（毫秒精度，不取整）；纯提醒不再生成 `end=start+1分钟` 的虚假区间；非提醒类相对事项仍保留默认 1 分钟时长；`humanWhen` 仅在秒非零时显示 `HH:mm:ss`；`shanghaiOf` 增加 `ss`。
- `application/workActions.js`：`clockText`/回执结束时间在秒非零时显示秒。
- 前端 `public/js/tomorrow-chat.js`、`public/tomorrow-notifications.js`、`public/tomorrow-v4.js`、`public/js/tomorrow-memory.js`：事件/提醒/时间卡在秒非零时显示秒，0 秒的整分钟时间不冗余显示 `:00`。
- 投递周期：`application/workDelivery.js` 的 `WORK_DELIVERY_INTERVAL_MS` 由 30s 改为 5s，`loopScheduler.cjs` 的兜底由 30000 改为 5000（env `TOMORROW_WORK_DELIVERY_INTERVAL_MS` 仍可覆盖且 >=1000ms）。
- 测试：`ask-policy.test.mjs` 新增 R8.8c（十秒后=now+10s，不虚构区间，humanWhen 显示到秒）；`scripts/p5-manifest.json` 计数 4962 → 4963；`server/tomorrow/archtest/layer-review.json` 的 `performEvent` evidenceLine 82 → 85（archtest 活证据行号）。
- 提交：`1f5f447f`（fix） + `36fc5ac0`（arch evidence） → merge `c9f46c6e`；PR #46 CI 全绿（含全量 P5、archtest、构建、性能预算、手机门禁）。
- 相关回归当时通过：47 条相关测试；`build-classic.mjs` 0；perf 预算通过；部署成功。

约束：后续改对话/记忆/建议时不要回退秒级解析、秒级显示、facts 精确时间；若拆 `workDelivery` 或改 tick 需保留可配置/可测试路径。不要把 `WORK_DELIVERY_INTERVAL_MS` 改回 30s 而仍在产品里承诺“十秒提醒”。

## 2. 用户已反馈、尚未修复的问题（均为已确认产品问题）

1. **“我想换辆车我喜欢法拉利”被弹“先问3件事”**
   - 期待：自然接话 + 只记稳定偏好；不要项目立项/问卷。
   - 实测：`routeIntent('我想换辆车我喜欢法拉利')` 返回 `memory`（`ak7-memory-statement`），`composerRoute` 为 `chat`；但 `screenGaps` 仍返回 6 个缺件（`standard/owner/need/problem/context/subtext`）。
   - 根因：`gapDetect.js` 的 `isTaskRequest`/决策/动作词把“想…换/买”当任务；`chat/reply.js` 在 `!taskRouted && !material && !hasAttachment` 时无条件运行 `screenGaps` 并注入“【任务缺件】只问下列澄清问题……输出仅为问题原文，一行一个，不加编号、寒暄或说明”，且 `style` 约束优先级低于缺件；于是 memory 路由也弹问卷。
   - **未修**。修时必须同时修：语义分类（别把愿望/偏好当任务）、缺件激发条件、回复提示词优先级；不能只改一句 prompt。

2. **记忆被污染**
   - 用户截图：记忆自测出现“做成pdf吧”“自己看”；建议区出现“默认都”。
   - 这些是一次性指令/口头碎片，不是稳定长期事实；它们被当作用户事实后污染自测、画像、建议。
   - 当前相关点：`lib/prompts.js` 的抽取规则、`memory/autoCommit.js`、`chat/admission.js` 自动直写、`application/suggestions.js` 对 facts 的读取；自动提交 + 质量门槛不足。**未修；现有脏数据尚未清理（不要未经备份/用户确认直接删）。**

3. **灵感/建议机械且乱抽取**
   - 截图出现：“基于《每天 9:00 推送…》帮我列个更新检查清单”“基于《今日 AI 动态…》…”“围绕「车将」…列下一步清单”“围绕「默认都」…列下一步清单”。
   - `server/tomorrow/application/suggestions.js` 是确定性规则服务（不是 agent）：从材料/记忆/项目/任务等库存取对象，再套固定模板，分数是类别/优先级硬编码；它有测试/敏感/路由等安全过滤，但没有“此刻是否真的值得推荐”的价值/相关性/时效评分。
   - **未修**。不要只是把模板改得更温柔；要加 `show/skip` 价值门，允许空结果，默认不要每个材料/记忆都生成下一步清单。

4. **“今天出行有什么安排”不够灵活**
   - 用户截图显示：任务/日程没有行程时，回复主要是“没查到…缺去哪儿和大概时间，给这两个我就能排”，并生成了“今日出行安排”文档；页面已有 `12月17日 星期四 / 晴 / -4°C`。
   - 用户明确：即使没有安排，也应结合天气、日期等上下文主动给有用反馈，不该只做数据查询/把缺项丢回去；简单问句也不该硬产文档。
   - 当前点：该句 `routeIntent` 为 `chat`（fallback）；提示词 `lib/prompts.js:41` 写“实时天气……你暂时够不着……不装不猜不编”，和页面/天气工具能力割裂；宽泛出行问句不会自动触发天气上下文。**未修。**

5. **未知词“车将”被猜着拆、生成整份清单**
   - 用户要求：不认识的词先确认一次，不猜、不拆、不执行；不要用猜测结果生成“换车下一步清单”等整份材料。**未修。**
   - 另：用户截图里“不够。刚才就有两处表现…”是**用户发的质问/要求**，不是我们的 assistant 自省，也不是现存 assistant 能力。不要把它当已实现的 critic/正确行为。

6. **同一张图重复解释**
   - 用户连发同一张图时，之前每轮都把“米黄墙/空调/器械架、跟车无关”重述；应该识别未变化的内容，简短说明不重复；不要把固定免责声明当每轮变量。**未修。**

7. **短提醒回复生硬（时间已修，文案未修）**
   - 当前“十秒后提醒我起床”会走确定性 event/reminder 落库并回固定模板/事实回执（如“已设提醒：今天 hh:mm:ss …（完整日期 hh:mm:ss）”），时间修好后仍像系统回执；缺少自然接话。
   - Today AI 是用户拿外部 app 做的对照，不是我们产品；它“十秒来不及走一遍设备，就直接在这句喊你”的说法自然，但它并没有真的等十秒（直接当下回应）。**不要照抄这种不真实执行逻辑**；目标是自然表达 + 真执行。
   - **未修**；需要事实胶囊 + 表达层，不是再硬编码一句。

## 3. 已核实的架构事实：我们的“4 个角色”是什么

`server/tomorrow/judge/roleModel.js` 的 `ROLES`：

- `chat` 主控：`live`；注释明确“对用户唯一的决策者：对话回复 / 主动开口 / 卡片与洞察产出”。
- `memory_steward` 记忆管家：`live`；后台候选抽取/维护/画像/夜间。
- `task_agent` 任务执行者：`live`，但**只由主控派发**。
- `verifier` 检查员：`observing`、`mode: log`，只记录，不拦截。

结论：

- 现在是**单主控 + 后台专家 + 只记录检查员**的固定层级流水线，不是 4 个 agent 共同判断/投票。默认同底层模型（多为 deepseek-flash，部分 thinking），差异在任务/提示词。
- `suggestions.js` 是确定性服务，不在 4 角色内；`gapDetect.js`、`intentRouter.js` 是规则层，也不是 agent。
- 多个坏体验来自规则/提示词/自动写入，并不来自“4 agent 协调失败”。不要靠加更多 agent/端口/投票解决；要修语义决策、权限与价值门。

## 4. 已达成的方向（设计，未实现；新 CC 先按此做）

用户要的 North Star：

> 用最少的用户成本（解释/点击/被打扰/隐私）提供可信且有用的帮助；宁可不问、不记、不推、不生成，也不要让系统为了产出而打扰人。

### 4.1 统一回应策略与单一主控

- 主控先产出内部 `ResponsePlan`（语义合约）；建议字段：`mode`（chat/answer/memory/action/deliver/complex）、`needs_action`、`needs_clarification`、`blocking_question`（最多 1 个）、`context_needed`、`memory_action`（skip/candidate/profile）、`suggestion_action`（skip/consider）、`artifact_allowed`、`confidence`、`reason`。
- 语义判断交给统一语义层/合约；**确定性程序读字段执行**。不要保留多个关键词规则各自决定“任务/缺件/建议”。
- 主控是唯一最终用户回应负责人；专家只返回结构化 proposal/evidence/fact capsule，不能直接往用户 prompt 塞要求或文案。
- 默认不提问、不产文档、不写长期记忆、不推建议；只有主控显式授权才发生。`memory/chat` 不触发任务缺件；只有 `action/deliver` 且“不问会做错”才可问 1 个关键问题。

### 4.2 记忆分层 + 质量门

参考外部手册《3.0架构完整手册_v2(2).html》（只取原则，不照搬基础设施）：

- 四层：画像/长期偏好（小而精、可改） / 当前窗口 / 阶段摘要 episodes（TTL） / 原始全量（只审计、按需检索，**不自动注入**）。
- 写入字段仿照其 `action=store/skip`、`domain`、`summary`、`priority`、`pinned`、`prompt_action`、`reason` + 来源/置信度/时间/作用域；**默认 skip**；不确定进 candidate。
- 只有高置信稳定、关于用户、未来可复用的偏好/身份可进入 profile；一次性指令/口头碎片/命令不得写入。`prompt_action` 不能由分类器单方面自动 append，要有质量门和用户控制。
- 清理现有垃圾记忆需先备份/用户确认；不要在未确认前删生产数据。
- 手册的四类记忆不等同于我们的四个 agent 角色。

### 4.3 灵感/建议

- 改成候选 → **建议价值判断（show/skip + 价值类型/置信度/来源/理由）→ 程序只展示高分 1–3 条**；
- 无高价值候选则空，不凑数；低质量记忆不能作来源；不要“有一条记忆→一定要列下一步清单”；
- “换一批/不感兴趣/别推这个”进入反馈/排序；
- 模板只渲染，不当灵感生成器。不要为它新增一个大而全的 agent 服务。

### 4.4 上下文、时间、天气

- 每轮给模型注入统一当前时间/时区/日期/天气（带来源/新鲜度），UI 时间戳保留；移除提示词里“天气够不着”与实际页面/天气工具的矛盾；
- 宽泛出行问题：先查真实安排；没有固定行程也结合天气/日期给简短建议；只有真要排行程才问关键信息；默认不生成文档；
- 上下文按模式读取最小相关集合，不全量注入。

### 4.5 动作与表达分离

- 保留 `workTime`/`workActions`/`scheduleEvents`/`workDelivery` 的确定性动作、时间解析、幂等、精确秒；
- 执行层返回事实胶囊（做了什么/没做/时间/成功失败/限制/来源）；回复层可以自然说话但不能改事实，不能声称未执行的成功；
- 短提醒回执模板可以自然化，但不要伪造延迟或假装“已经喊你”。

### 4.6 协调模式按任务动态选；不要生搬手册

- `chat` 主控类似手册的 B1：简单问答/闲聊**自己做**，不派单；
- 复杂、共享状态的任务才考虑 B2 式黑板 + 动态角度 + 限轮次/预算/收敛；**不固定 4 角，不每轮开**；
- 独立调研才用隔离上下文；
- 执行任务/高影响动作才派执行器/走审批；记忆/建议后台异步，不阻塞回复；
- `verifier` 应从 observing/log 升级为价值/事实守门员：能 `通过/删减/退回/阻断`；不是再写一份回复。先 shadow 校准、分权限（事实/动作可硬阻断；语气/价值只建议/高风险才阻断）；误杀可回退。
- 不新增 B2/B3/B4/B5 多套服务/端口/黑板基础设施；必要时用现有 `roleModel`/kernel jobs 扩展。

### 4.7 参考手册（外部文件）

路径：`D:\wcheat\xwechat_files\wxid_jnwc78q9bob922_ed38\msg\file\2026-12\3.0架构完整手册_v2(2).html`

相关原则/章节：
- “判归智能体、做归程序”；语义分类 AI 输出 JSON（action/domain/priority/pinned/prompt_action/reason 等），程序读字段机械执行、独立 try/except、互不阻塞。
- “四类记忆”：提示词 / 窗口 / 缓存 / 全量；“全量永不自动注入”；时间双通道注入；pinned/tagged cache。
- B2 工作组：不是固定 4 个 C 开会；按任务动态选角度；共享黑板用于共享状态任务，独立任务隔离；收敛由 owner 判断但需有限轮次。
- “任务决定架构”；B1 可自己做简单问答/查询，不必总派单；总控台是纯程序，不做语义；人类审批内置；上下文显式隔离。
- **不要照抄**：固定四角、每轮多 agent、分类器自动把一切 append 到永久 prompt（会放大垃圾记忆）、全量日志自动注入、为日常每句话开 UDIF/互校准/仲裁。

## 5. 建议新 CC 的落地顺序（先小步，不要大爆炸）

### Phase 0 — 先写行为契约 + 黄金用例（不先改动作链）
用用户截图建立验收集：十秒提醒、喜欢法拉利、车将、重复图片、今天出行、垃圾记忆/自测、机械灵感。明确期望结果与禁止行为。可以先把契约文档放在 `docs/plan/`；需要时可和现有测试接。

### Phase 1 — 最小门控，先止住最伤体验的行为
1. 统一语义决策入口/字段，至少覆盖 mode、needs_action、needs_clarification、memory_action、suggestion_action、artifact_allowed；
2. `gapDetect` / 缺件提示只在真正的 act/create 模式触发；`memory/chat` 不弹任务问卷；
3. 记忆默认 skip/收紧 autoCommit；低质量碎片停止直写（先不改/删生产已有数据）；
4. 建议默认 skip/show gate，无高价值则空；
5. 简单问题不自动产文档；统一时钟/天气上下文；
6. 未知词/低置信先确认；重复图片/内容不重复解释。
保持确定性提醒/任务动作链与现有 API/权限；不要同时重写所有流程。

### Phase 2 — 记忆分层与建议质量
四层记忆、清理（经确认）、建议价值门、自然文案（fact capsule + voice）。

### Phase 3 — verifier 否决权、指标、灰度
shadow → 小流量 → 全量；每块独立 flag/回滚。
复杂任务动态黑板/多角度**最后做**，不进日常闲聊主路径。

## 6. 关键约束 / 红线

- 用户现在最主要的诉求：**不反人类、从根因（决策/目标/权限/价值门）解决、系统不失调**；不要为了“智能”增加更多固定流程。
- 不要把“Today AI”（用户拿外部 app 截的图）当作我们系统；不要把用户批评（“不够。刚才就有两处表现…”）当成我们的 assistant 输出。
- 不要回退 PR #46 的秒级精度、显示、5s tick 默认与测试；不要弱化 P5、archtest、build、perf、手机门禁。
- 工作树保持干净；新改动走分支/PR/CI。涉及生产数据（尤其清理垃圾记忆/批量删除）先备份并取得用户同意。
- 不输出/提交密码、Secret、Cookie、token；不 force-push。
- 每次实现前先读当前文件（可能已被其他 CC 修改）；本文件是交接快照，不代替代码与 git 核实。

## 7. 当前文件线索（让接手者定位，不视为已改列表）

- `server/tomorrow/workTime.js`：相对秒解析 / humanWhen。
- `server/tomorrow/application/workActions.js`：回执/clockText。
- `server/tomorrow/application/workDelivery.js`、`server/tomorrow/loopScheduler.cjs`：5s 投递。
- `server/tomorrow/intentRouter.js`：routeIntent/composerRoute/isDirectReminderRequest...（保持规则信号，别让它做唯一语义）。
- `server/tomorrow/application/gapDetect.js`：六缺件与 `isTaskRequest`（Ferrari 误判来源之一）。
- `server/tomorrow/chat/reply.js`：prompt 装配、缺件注入、workAction、回复策略；`lib/prompts.js`：抽取/天气能力等通用提示。
- `server/tomorrow/application/suggestions.js`：确定性灵感模板/库存。
- `server/tomorrow/judge/roleModel.js`、`server/tomorrow/kernel/jobs.js`：四角色与后台 jobs。
- `server/tomorrow/memory/autoCommit.js`、`server/tomorrow/chat/admission.js`：记忆直写/准入。
- 测试/门禁：`server/tomorrow/ask-policy.test.mjs`、`server/tomorrow/archtest/layerReview.test.mjs`、`scripts/p5-manifest.json`（当前 4963）、`scripts/build-classic.mjs`、`npm run perf:frontend`。
- 本地干净验收 worktree：`D:\todaycap\wt-release-check`（真实 node_modules；mobile-gate 用，不用 junction）。

## 8. 待用户/产品确认（不要替用户决定）

- Tomorrow 想要多少人格/主观观点？（要 Today 的灵活感，还是中性但自然？）
- 哪些稳定偏好允许自动记、哪些先候选/问用户？现有垃圾记忆清理范围/时机。
- 天气数据来源与刷新/权限；位置是否可用。
- 语义策略分类/verifier 的延迟、成本预算；是否允许额外模型调用。
- 复杂任务黑板/多角度是否/何时需要。
- 部署窗口、生产数据清理和真实手机端验收安排。

## 9. 快速自检命令（按现有环境）

```powershell
cd D:\todaycap\wt-muse2
git status --short
D:\node.exe --test server/tomorrow/ask-policy.test.mjs
D:\node.exe --test server/tomorrow/archtest/layerReview.test.mjs
D:\node.exe scripts/build-classic.mjs
npm run perf:frontend
```

- 全量 P5、CI、mobile-gate 使用仓库既有脚本/工作流；加测试会增加 P5 manifest 计数，需按实际更新，不要手改错。
- 标准部署前先 `D:\todaycap\sync-muse2.ps1 -CheckOnly`；部署经用户确认后 `-Full`，并核对 release/smoke。

---

**交接一句话**：秒级提醒已修且已部署；接下来真正要解决的是“把一切当任务/库存”的默认逻辑，而不是继续修字句。先把决策合约、默认 skip、缺件门控、记忆质量、建议价值门和上下文做对，再谈 Today 级人格自然度；不要用更多 agent 或照搬外部手册的固定多角色流程来掩盖根因。
