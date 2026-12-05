# XVERIFY · hermes 线 —— 核验 `arch-hermes.md`

> 核验对象：`C:\todaycap\arch-hermes.md`（4 仓：hermes-go / hermes-financial / HermesAgent-MultiModel / agent-skills）
> 核验方式：**只读**。`web_fetch` 原始 README、源码文件、GitHub API `repos` + `git/trees?recursive=1` + `contents`；并用报告自己的留档 `C:\todaycap\arch-hermes-research\`（README/tree.json/源码 txt）做交叉复核。**未改任何本地代码。**
> 核验日期：2026-12-05（环境时钟）。GitHub 数据取 `main` HEAD。

---

## 0. 结论

**主干可信、数字糙。** 9 条关键断言中 **6 条属实、2 条夸大、1 条错误**。机制层面几乎全部与原始文件逐行吻合（fail-open 循环、handoff 拓扑、SharedState 桶名、Source/Evidence、event_sinks、MoA 配置语义、skill 规范与校验链），"能补哪根"的结论不受影响；问题集中在**规模类数字**：报告把 GitHub `tree` 的 **entry 数（含目录）当成"文件数"**，另外两处计数（`plugin.json`、③仓文件数）实错。引用这些数字前必须替换。

---

## 1. 仓库元数据（GitHub API 实测，报告未给）

| 仓 | ★ | Fork | 创建 | 最后 push | License | 备注 |
|---|---|---|---|---|---|---|
| Harsh-2909/hermes-go | 31 | 3 | 2025-02-27 | **2025-05-16** | MIT | 代码已停更约 19 个月（相对 2026-12-05） |
| schnetzlerjoe/hermes | 30 | 4 | 2026-02-25 | 2026-08-15 | MIT | 尚在维护（v0.2.0） |
| InfiniteWhispers/HermesAgent-MultiModel | 64 | 7 | 2026-06-28 | 2026-07-13 | MIT | 纯配置/文档 |
| magnus919/agent-skills | **205** | 25 | 2026-07-11 | 2026-12-05 | MIT | 日更，唯一高星仓 |

> 提示：报告未标注 star/维护状态。hermes-go 的 "Future Plans" 已挂 19 个月未动，反而**加强**了"空头支票"判断；但 31★ 的仓被当成"可运行内核库"引用时，读者容易高估其权威性，建议补一句维护状态。

---

## 2. 断言核验表

| # | 断言（报告原文位置） | 判定 | 一句话证据 |
|---|---|---|---|
| H1 | hermes-go = Model 接口 + Tool{JSON Schema} + tool_call 回填循环（§3.1） | ✅ 属实 | `models/base.go:13-18` 四方法一字不差；`tools/base.go:9-14` `Parameters map[string]interface{}` + `Execute(ctx,args string)`；`agent.go` `Run` 的 `for{}` 内 tool_call→执行→回填 tool 消息→再问 |
| H2 | **memory/knowledge 只在 README「Future Plans」，全树无对应包** | ✅ 属实 | README 原文两条："Database integration for persistent data storage (Memory Layer)"、"Built-in support for Knowledge structs"；全树 48 个文件**无** memory/knowledge/rag/session 包 |
| H3 | 工具失败写成 `"Error: ..."` 回喂模型 = **fail-open**；无审批/超时/护栏（§3.1/§4.1） | ✅ 属实 | `agent.go` `Run`/`RunStream` 均 `result = fmt.Sprintf("Error: %s", err)` 并 append tool 消息；`for {}` 无计数/无 deadline |
| H4 | hermes-go "**73 文件**（源码 ~9 个包）"（§1 表） | ⚠️ 夸大 | API tree = **73 entries**，其中 **48 个文件 + 25 个目录**；`.go` 39 个，**库包 6 个**（agent/models/models.anthropic/models.openai/tools/utils），含 examples 才 16 个包目录。"~9" 无口径 |
| H5 | hermes-financial：root⇄specialist handoff、shared `initial_state`、`Source/Evidence`、`ResearchRun/ResearchResult`、`event_sinks`、失败不抛异常（§3.2/§4.2/§5） | ✅ 属实 | `workflows/base.py`：`spec.can_handoff_to=[root.name]` + `_HANDOFF_BACK_SUFFIX` 强制交回；`_DEFAULT_INITIAL_STATE` 7 桶（sec_data/macro_data/market_data/news_data/model_outputs/report_outputs/research_notes）**逐一吻合**；`schemas/source.py` Source 字段与 `Evidence.locator`（free-form，注释明写 "kept as a free-form string on purpose"）吻合；README 的 `Hermes(event_sinks=[...])`（sync 阻塞/async 调度、异常只记日志）吻合 |
| H6 | hermes-financial "**126 文件**（hermes/ 34 个模块 + 340+ 测试）"（§1 表） | ⚠️ 夸大 | tree = **126 entries = 105 文件 + 21 目录**；`hermes/` 下 `.py` **49 个**（非 `__init__` 40 个）；"34 模块" 无对应口径；"340+ tests" 仅 README 自述（仓库 27 个 test 文件），未执行 |
| H7 | ③ 仓 = 配置/文档仓（无编排代码），MoA 本体在上游；README 称 MoA orchestration + 匿名化原话；config 45KB / guide 51KB；MoA `enabled:false`、两 preset、0.6/0.4/32768、顺序起草（§1/§8.2/§16） | ✅ 属实（"8 个文件"略夸） | tree = 8 entries = **5 文件**（README/LICENSE/CODEOWNERS/config.yaml/optimization-guide.md）+ 3 目录；config **45,898 B**、guide **51,318 B**；README 首句 "…with Mixture-of-Agents (MoA) orchestration"、"Responses from reference models are anonymized…" 原文；`config.yaml:957-999` 的 local（qwen3-14b-think+ornith-9b→gpt-oss-20b）、cloud（gpt-5.5+deepseek-v4-pro→claude-opus-4.8）、`enabled:false`、`reference_temperature:0.6`、`aggregator_temperature:0.4`、`max_tokens:32768`、"drafters run sequentially (Ollama unloads between)" 全部逐项吻合 |
| H8a | ④ 仓 **219 个 SKILL.md**；skill-triggers.md 156 行；校验脚本链均在（§1/§9.3/§9.4） | ✅ 属实 | tree 中 `*/SKILL.md` = **219**（精确）；`references/skill-triggers.md` = 42,023 B / **156 行**（报告 §9.3 路径写对，只是不在 `agent-skills/` 下）；`validate-skills.rb` 7,098B、`validate-skill-quality.rb` 9,669B、`validate-evals.py`、`eval-coverage.py` 13,599B、`check-skill-tests.py`、`skill_security_scan.py`、3 个生成器全部存在 |
| H8b | ④ 仓 "**5870 文件**"、`.codex-plugin/plugin.json`（**219 条 skills 路径**）（§1/§5 表） | ❌ 错误 | tree = **5870 entries = 4807 文件 + 1062 目录**（虚高 22%）；`plugin.json` 实际 **192 条** skills 路径（219 是 SKILL.md 数，不是 plugin 条目数）；`marketplace.json` = 130,371 B（"130KB" 属实） |

**计数**：✅属实 6 · ⚠️夸大 2 · ❌错误 1。

---

## 3. 三处最严重问题

1. **规模数字系统性算法错误（H4/H6/H8b）**：把 GitHub `tree` 的 entries（含目录）当文件数 —— hermes-go 73→实 48、hermes-financial 126→实 105、agent-skills 5870→实 4807；再加 hermes-go "~9 包"（实 6 个库包）、"34 模块"（实 49 个 py）。影响面在 §1 证据等级表与全文"规模感"，**不影响机制结论**，但所有规模数字需重取。
2. **`plugin.json` 219 条 → 实 192 条（H8b）**：与 SKILL.md=219 的巧合导致误记，§5 证据表该条不成立。
3. **两处"更该写却没写"的遗漏（不是错，但削弱报告）**：
   - hermes-go 的 **GitHub 仓库 description 也写 "…with RAG, Knowledge, Memory, Tools"**，即"名不副实"不只 README，标题级 tagline 同样虚标 —— 这是比 README 更强的证据，报告未用；
   - ③ 仓 `tool_loop_guardrails.hard_stop_enabled: false`（**硬停默认关**），报告 §7/§11 把 `hard_stop_after{7,10,7}` 当作既有能力列出，漏了"硬停默认禁用"这一层，照抄时容易误以为开箱即用；同段 `warnings_enabled: true` 属实。

---

## 4. 对报告结论的影响

- **"memory/knowledge 是路线图不是抽象"**：✔ 成立，且证据比报告写的更强（README Future Plans + 全树无包 + 标题级虚标 + 停更 19 个月）。
- **"③ 仓 MoA 只是配置语义、本体在上游"**：✔ 成立（仓内无任何编排代码，README 自认 MoA orchestration）。
- **"④ skill 机制可整段借鉴"**：✔ 成立（规范/渐进披露/五态/校验链全部可指认），只需把 219 与 5870 拆开表述。
- **"能补 ⑧ 工具执行"**：✔ 成立（tool_output 200000/8000/4000、guardrail 3/5/3 + 7/10/7、auxiliary 17 槽、tool_search 全部在 config 中逐项命中），唯一修正：**hard_stop_enabled 默认 false**。
- 引用前必改的数字：`73→48`、`126→105`、`5870→4807`、`plugin.json 219→192`、`~9 包→6 库包`、`34 模块→49 .py`。

---

## 5. 未覆盖 / 无法验证

- `hermes/agents/base.py` 与 `core.py` 只经报告留档与 README 交叉核对，未逐行重读全部方法（但关键字段/行为与 README 一致）。
- "340+ tests" 未执行 `pytest`，只确认存在 27 个 test 文件与 README 自述。
- ④ 仓 219 个 skill 只抽查 3 个（agent-skills / code-review / multi-agent-coordination），未做全量质量判定。
- Today 侧（lib/llm.js、四堆处置等）未复核，沿用报告口径。
- 报告未给 star/维护时间，本文以 API 补齐；API 数据为核验时点快照。
