# 全量交接给 DSH（2026-12-08 晚，cc 额度恢复前）

> master @ 本文件所在提交。一页看全：做完了什么、开关怎么开、怎么测、DSH 接着做什么、cc 回来做什么。
> 开发经验、套路、踩坑、脚本与 Claude Code 工具（skill/子代理/MCP）见 `DEV-PLAYBOOK-cc-20261208.md`。
> 细节索引：工程总清单 `ENGINEERING-LIST-20261208.md`（A/B/C 三表 + 复盘 + 交叉验证）、上一份交接 `HANDOFF-DSH-20261208.md`（§3 A2、§3b A4、§5 复盘、§6 图谱）、角色方案 `AGENT-ROLES`（§6–§9）。

## 0. 一句话现状
主控大脑：调度内核、角色收敛、后台任务、主动开口影子、检查员、图谱自动生长**全部写完并测评过关**；除后台任务外**全部默认关**，等 DSH 线上复测后逐个打开。向量（B1/B2）与生产存储（C1–C5）未开工。

## 1. 已完成清单（代码 + 测评 + 状态）

| # | 能力 | 关键代码 | 测评（命令 → 结果） | 开关（默认） | 线上状态 |
|---|---|---|---|---|---|
| A0-1 | 调度内核：所有后台/定时/模型作业经 `runJob`（车道、并发、超时、预算、审计） | `kernel/scheduler.js` `kernel/jobs.js` | archtest kernel.test | — | 已上 |
| A0-2 | 角色收敛 4 个，默认 flash+思考；单次抽取并入记忆管家 | `judge/roleModel.js` | `run-extract-eval` 108/108；R1 97/100、R2 19/19（#13） | — | 已上 |
| A0-3 | 后台任务（主控派活 → 执行者联网查 → 结果回原对话） | `agentTasks/*` `application/agentTasks.js` `capabilities/web-fetch` | `run-task-agent-eval` think 12/12、flash 12/12；`run-delegate-eval` 28/28 | `TOMORROW_AGENT_TASKS`（0；DSH #14 已进部署清单=1） | DSH #14 已做导出+预算闸 |
| A2 | 主控主动开口·影子（只记日志不发） | `readModels/proactiveShadow.js` `application/proactiveShadow.js` | `run-proactive-eval` 模型 18/18 vs 规则 5/9，误发 0 | `TOMORROW_PROACTIVE_SHADOW`（0） | 待开 |
| A4 | 检查员（后台任务报告有无依据，只记录） | `readModels/verifier.js` | `run-verifier-eval` 12/12，误报 0 漏报 0 | `TOMORROW_VERIFIER`（0） | 待开 |
| 复盘 | web-fetch 按 charset 解码（gbk 站不乱码）；影子节流（无信号/输入未变不调模型，≤每小时重判） | 同上 | 单测 | — | 随上 |
| B0 | 漏召回归因 | — | 离线召回：无检索注 103/119 → 开检索注 115/119；真漏仅 2 题（腰椎=需推理/向量；9点开会=计算链），**基准里无图谱能救的题** | — | 结论已出 |
| B3 | 图谱自动生长：提到身边的人 → 记忆维护**同一次调用**抽「名字+关系叫法」写 relationGraph | `memory/relationExtract.js` `memory/maintenance.js` `chat/admission.js` | `run-relation-eval --k=2` **38/38**（该抽 20/20、不该抽 18/18、误连 0、检索注合并完好）；过时+关系合并 9/9 | `TOMORROW_RELATION_EXTRACT`（0） | 待开 |
| B4 | 检索 1 跳：名字或关系叫法（含亲属同义：我妈/老妈/母亲）带出相关事实，按贴近度取前 3 | `memory/retrieve.js` R1b、`chat/context.js` | 1 跳集 4/4，无图谱 0/4 | 随 B3（无边时不生效） | 待开 |
| 数据权利 | 导出加关系图谱；注销清除覆盖 relations / verifier / shadow / agent-tasks | `app/api/tomorrow/export/route.js` `application/ownerPurge.js` `application/admin.js` | export route.test 5/5 | — | 随上 |

门禁基线（本提交）：**p5 3539 过 / 1 跳（Windows 专用）**；archtest 20/20；fiveLayers 20/31 无新跨层边；隔离 unchanged；TCK 0 问题；`public/tomorrow.html` 13634 行（上限）。

## 2. 开关打开顺序（DSH 按序，每步先测后开）

| 顺序 | 开关 | 开之前跑 | 过关线 | 开之后观察一周 |
|---|---|---|---|---|
| 1 | `TOMORROW_AGENT_TASKS=1`（#14 已在清单） | `run-task-agent-eval --k=2`、`run-delegate-eval --k=2` | 执行者 ≥11/12、派活 ≥26/28 | 失败/超时率、预算闸 `task.usage` 对账 |
| 2 | `TOMORROW_VERIFIER=1` | `run-verifier-eval --k=2` | 误报 0 | `verifier-log.json` 里 supported:false 人工复核 |
| 3 | `TOMORROW_PROACTIVE_SHADOW=1` | `run-proactive-eval --k=2` | 模型 ≥ 规则，误发 0 | `proactive-shadow.json`：model 与 rule 不一致抽 30 条判谁对（A3 依据） |
| 4 | `TOMORROW_RELATION_EXTRACT=1` | `run-relation-eval --k=2` + **R1/R2 全量** | 抽取 ≥36/38；R1 ≥97、R2 不退 | 关系页自动长出的人是否靠谱；记忆维护调用次数增幅（预估 +5% 句子） |

真模型测评环境：`REAL_MODEL_ENABLED=1 DEEPSEEK_API_KEY=…`；任务执行者在无本地 DNS 的沙箱加 `--proxy-dns`。测评前查 DeepSeek 余额。

## 3. DSH 待办（优先级）
1. 上表开关 1→4 逐个复测 + 打开，结果回填本文件 §2 右侧或 ENGINEERING-LIST。
2. **A1** 主控思考 vs 不思考（R1/R2 比准确率与首字延迟）——思考不更准就关。
3. **A5** 预算闸：#14 已覆盖 task.run；确认 `proactive.shadow`、`verify.check`、记忆维护多出的关系抽取都计入。
4. **C0** 存储盘点：线上 data/ 每个 JSON 域体积、条数、近 7 天增长（含新域 relations.json、agent-tasks.json、proactive-shadow.json、verifier-log.json）。
5. **B1 前置**：给 cc 的环境配 DashScope key（用户说晚点处理）；或 DSH 本地跑 `evals/memory/embed-cache.mjs` → `recall-offline.mjs --embed=… --vk=8`，看向量能否救「腰椎」类零词面题。
6. A2 影子一周数据 → 30 条人工判定（A3 依据）。

## 4. cc 额度恢复后接着做
1. **A3** 主动开口切换（看 DSH 影子数据；模型接管，静默时段/频率上限仍归规则）。
2. **B1/B2** 向量分路（影子 → 上线），等 key。
3. **C1→C2** messages/memory 迁 SQLite（存储端口 + 迁移工具 + 回滚）。
4. A4 第二版：检查员扩到主控回复与记忆写入。
5. 图谱已知限制（见 §5）按线上反馈决定修不修。

## 5. 已知限制（都已记录，非阻断）
- 后台任务：进程重启只标「中断」并回报，不自动重跑（防重复花额度）。
- 影子节流记忆在进程内，多进程（3701/3803）各算一次，最多重复判一次。
- 图谱：删单条记忆/说「忘掉某人」时边不联动失效（注销整人已清）；同一人换关系叫法按最新覆盖 label、不同层次的旧边不合并；`TOMORROW_MEMORY_POSTTURN_MERGED=0`（回退模式）下不抽关系；闸门是规则（约 5% 句子放行），漏掉无称谓直呼名字的情况（如只说「王丽明天来」）。
- 检查员只看后台任务报告。
- 向量测量工具已提交但未跑（无 DashScope key）。

## 6. 工作规则（不变）
- 自己分支 → 合最新 master → 门禁（`npm run test:p5`、`node --test server/tomorrow/archtest/*.test.mjs`、`fiveLayers --target`、`p5-isolation-check`、`tck-scenarios`）→ 合回 master。
- 新文件登记 fiveLayers `additions` + layer-review；新开关进 `docs/env-registry.json`（按名字排序，flag 带 default）；新测试进 `p5TestFiles` 并改 manifest；新模型作业进 `kernel/jobs.js` + `MODEL_CALLERS`；新 JSON 域进注销清除与导出。
- 每步先测评、证明比现状好才上线；默认 flash+思考；DSH 管时间/时区、语音桥、部署。

## 7. 最后补漏（cc 2026-12-08）
- 部署清单（runtime-switches）**2026-12-09 更新：已扩至 28 键**——`TOMORROW_AGENT_TASKS` / `TOMORROW_VERIFIER` / `TOMORROW_PROACTIVE_SHADOW` / `TOMORROW_RELATION_EXTRACT` 均已并入受管清单（内测=1）；当前键数以 `scripts/ops/runtime-switches.json` 为准，改键数时必须同步 `docs/deployment-flags.md`、`docs/plan/内测开关值-20261207.md`、部署单 ⑥ 与测试 `EXPECTED`（防漂移用例）。原「按顺序开哪个才加哪个」的流程已不适用。
- B0 的 115/119 用的是检索注缓存，缓存文件没进仓库（含测评原话，且可再生）。复现：`node evals/memory/gloss-cache.mjs /tmp/gloss.json` → `node evals/memory/recall-offline.mjs --gloss=/tmp/gloss.json --v`（前一步调真模型；不带 --gloss 的 103/119 不花钱）。
- 18 个旧分支待删（见交接贴文）。

## 8. 最终全局交叉验证（cc 2026-12-08，真链路 E2E + 代码审读）
**修掉的断点**
1. **A2 影子日志「规则怎么做」一直记成 0（会让 A3 对比全错）**：`guardianTick` 返回的 `sent`/`skipped` 是数组，且判断层观察期（默认开）根本不真发、「规则想发」在 `observed[].wouldPush` 里；原 `ruleSummary` 用 `Number(数组)` 恒得 0。已改：`sent`=条数、新增 `wouldPush`（去重后）与 `dryRun`；A3 对比用 `sent>0 || wouldPush>0` 当「规则要说」。加测试。
2. **图谱两套写入并存**：真链路 E2E 发现除 B3 的模型抽取（from=「我」，to=王丽，label=老婆）外，早就有规则版抽取 `extractStore.extractRelations`（from=actor，to=「老婆/我妈/王总」）。**更正 B0 结论里「图谱从没被自动写过」——规则版一直在写，只是没名字、没接进检索人物分路**。已改：检索 1 跳同时认两套边（亲属同义互认，「我母亲」能对上规则版的「我妈」）。加测试。

**真链路 E2E（四个开关全开、真模型）**：说「我老婆王丽特别喜欢郁金香」→ 图谱出现 我→王丽（label 老婆）+ 规则版 demo→老婆；导出含 2 条关系；再问「我媳妇喜欢什么花来着」→ 答「郁金香，王丽喜欢郁金香」。

**确认无问题 / 已在待办里的**
- 预算闸目前只管 `task.run`；`proactive.shadow`、`verify.check`、关系抽取（随记忆维护）不计入 → 即 §3 A5，开开关 2–4 前请补。
- 影子只对**有推送订阅**的人跑（推送巡检只遍历订阅者），A3 对比口径一致，属预期。
- 规则版关系边与模型版对同一人会各有一个节点（「老婆」与「王丽」），检索结果按事实去重，不影响答案；关系页会显示两条——后续可在 B3 第二版合并。
- 服务启动日志里的 `ooxml.js` import 警告是导出 docx 依赖的老问题，与本轮无关。
