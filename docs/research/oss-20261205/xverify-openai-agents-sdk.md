# XVERIFY · openai-agents-sdk 线 —— 核验 `arch-openai-agents-sdk.md`

> 核验对象：`C:\todaycap\arch-openai-agents-sdk.md`（六模式仓 ksmin23 / 官方 SDK openai-agents-python / 参考实现 Yusra）
> 核验方式：**只读**。`web_fetch` 原始 README、`requirements.txt`、`02_handoffs/handoffs.py`、GitHub API `repos` + `contents`（`src/agents`、`run_internal` 文件 size）+ `git/trees`；**未改任何本地代码。**
> 核验日期：2026-12-05（环境时钟）。GitHub 数据取 `main` HEAD。

---

## 0. 结论

**重点的两条——"六模式命名/内容"与"对任务书的纠错"——都成立。** 11 条关键断言：**9 条属实、1 条夸大、1 条错误**。六模式的**名称、顺序、每个模式的核心流、每个模式对应的官方 examples 源文件**全部与 ksmin23 README 表格逐字吻合；"六模式不是 single agent/handoffs/guardrails，后三者是 SDK 原语"的纠错也站得住（SDK 官方 README 的 core concepts 正是 Agents / Handoffs / Guardrails / Sessions / Tracing / HITL 这一层）。报告真正的问题在**③ Yusra 仓的"实测体量"概括**（以 2 个模块推全体，且与仓库实际不符）和 **ksmin23 的 MIT 标注**。

---

## 1. 仓库元数据（GitHub API 实测，报告未给）

| 仓 | ★ | Fork | 创建 | 最后 push | License(API) | 备注 |
|---|---|---|---|---|---|---|
| ksmin23/agent-pattern-examples | 9 | 1 | 2026-09-11 | 2026-09-14 | **null（无 LICENSE 文件）** | 教程仓，已停更约 3 个月 |
| openai/openai-agents-python | **31,054** | 5,178 | 2025-03-11 | 2026-12-05 | MIT | 官方 SDK，日更 |
| Yusra-Saleem/openai-agent-sdk | **0** | 0 | 2025-09-18 | 2026-11-26 | MIT | 个人参考仓，0 star / 0 fork |

> 提示：报告未标注三仓权重。ksmin23 只有 9★ 且停更，Yusra 0★/0 fork——"六模式"结论的权威性其实来自**官方 examples + SDK 文档**（报告也写明了"源自官方 examples"），引用时建议把这两仓定位为"索引/示例"而非"规范"。

---

## 2. 断言核验表

| # | 断言（报告原文位置） | 判定 | 一句话证据 |
|---|---|---|---|
| O1 | 六模式 = **① Workflow planning ② Triage hand-off ③ Parallel execution ④ Retry or fallback ⑤ Evaluator-optimiser ⑥ Sandboxed agent**（§0.1/§8） | ✅ 属实 | ksmin23 README「패턴 목록」表格 6 行，**名称、连字符写法、顺序全部一致**（Triage hand-off / Evaluator-optimiser / Sandboxed agent 逐字吻合） |
| O2 | 六模式各自核心流 + 官方源文件映射（manager.py / routing.py / parallelization.py / retry.py / llm_as_a_judge.py / sandbox/basic.py） | ✅ 属实 | README 表格的"핵심 흐름"与报告 §8 的"核心流"逐条对应（计划→并行检索→报告；语言判定→委派专家；3 候选→选优；错误→退避→重试；草稿→评估→反馈→迭代；备文件→建沙箱→shell→应答）；"패턴별 원본 코드"表 6 个文件路径**全部命中** |
| O3 | **纠错：六模式不是 "single agent / handoffs / guardrails"；后三者是 SDK 原语**（§0.1） | ✅ 纠错正确 | openai-agents-python README「Core concepts」列 Agents / **Handoffs** / **Guardrails** / Sessions / Tracing / HITL 等——它们是框架原语；ksmin23 的六模式是**编排模式**，二者不同层。报告"原语 vs 模式"的定位准确 |
| O4 | "前 5 个是执行流模式，第 6 个是执行环境模式（repo 自己这么分类）"（§8 注） | ✅ 属实 | README 原文："앞의 5개는 주로 실행 흐름, Sandboxed agent는 실행 환경과 격리에 관한 패턴"（前 5 个主要关于执行流，Sandboxed agent 关于执行环境与隔离） |
| O5 | SDK 体量：run.py 158KB、run_loop.py 147KB、turn_resolution.py 173KB、run_state.py 248KB、session_persistence.py 87KB、tool_execution 111KB、tool_planning 49KB、tool_actions 43KB、guardrails 12KB、approvals 3KB（§1） | ✅ 属实（精确） | API contents size：158,989 / 147,663 / 173,633 / 248,138 / 87,248 / 111,694 / 49,265 / 43,354 / 12,674 / 3,365 B —— **10 项全部对得上**（KB 取十进制） |
| O6 | ksmin23 钉死上游 commit `25af629`、`openai-agents[docker]==0.22.1`（§0/§1） | ✅ 属实 | README 固定提交 `25af629b3c877ba3d0e95189141bb636b21167a5`；`requirements.txt` 原文第一行即 `openai-agents[docker]==0.22.1` |
| O7 | ksmin23 仓标注 **MIT**（§0 头部） | ⚠️ 夸大 | 根目录**无 LICENSE**（README/THIRD_PARTY_NOTICES/UPSTREAM.json 等 10 项，无 LICENSE）；GitHub API `license: null`。README 只说"复制的官方示例以 MIT 提供"，即**部分内容 MIT，不是仓库整体 MIT** |
| O8 | ③ Yusra "15 production-grade implementations"（README 自述）属实；用 Gemini 兼容端点 + `tracing_disabled=True`；`02_handoffs/handoffs.py` 2870B、`04_guardrails/guardrails.py` 3165B（§0.2） | ✅ 部分属实（端点/大小/自述精确） | README 首段确有 "15 production-grade implementations"；`handoffs.py` 实为 `AsyncOpenAI(base_url="https://generativelanguage.googleapis.com/v1beta/openai/")` + `RunConfig(tracing_disabled=True)`；两文件 size 2,870 / 3,165 B **精确** |
| O9 | 同段结论："**每个模块只有 1 个 ~3KB 的 .py + 1 个 ~7KB 的 .md**"（据此判"不是生产级"） | ❌ 错误 | 实际 **14 个模块目录（编号缺 12）**、README 表也仅 14 行；**11 个模块有 .py，其中 4 个是 0 字节**（06_exception_handling / 07_lifecycle_hooks / 09_output_types / 11_runner）；只有 4 个模块有内容 .md（02/03/04/05，各 6.9–7.9KB），14_pydantic、15_prompt_engineering 的 .md 也是 0 字节。"每模块 1 py + 1 md" 对 9/14 个模块不成立——**实际比报告描述更空**（结论方向对，数字失真且低估严重性） |
| O10 | "Retry 的备份模型切换未实现（README 自认）"、"沙箱状态保活/恢复超出示例范围（README 明写）"（§8 注/§8 行 4） | ✅ 属实 | README："현재 저장소의 Retry or fallback 예제는 재시도만 구현하며, 대체 모델 전환은 포함하지 않습니다"；"상태 보존·재개는 이 기본 예제의 범위 밖입니다" |
| O11 | ③ 仓 MIT 且 LICENSE 1069B（§12.7） | ✅ 属实 | tree 中 `LICENSE` size = **1,069 B**；API license MIT |

**计数**：✅属实 9（O1–O6、O8、O10、O11）· ⚠️夸大 1（O7）· ❌错误 1（O9）。

---

## 3. 三处最严重问题

1. **O9 —— Yusra 仓"实测"概括失真（唯一实质错误）**：报告自己承认只读了 2 个模块（§12.3），却把"1 个 ~3KB py + 1 个 ~7KB md"写成"每个模块"的实测结论。真实情况是 **14 个模块、4 个 0 字节 py、9 个模块没有 .md**，比报告描述更空。**结论（"不是生产级、只当能力面清单"）成立且应更严厉**，但"实测"二字与数字不成立，属以偏概全。
2. **O7 —— ksmin23 标 MIT 不实**：仓库无根 LICENSE、API license=null，MIT 只覆盖"复制自官方 examples 的部分"（见 THIRD_PARTY_NOTICES.md）。若下游据此复用仓库中非复制部分，会有许可风险；至少应写成"仅复制示例为 MIT，仓库整体未声明许可"。
3. **可复核性缺口**：报告 §0 的核心动作是"纠正任务书说的 single agent/handoffs/guardrails"，但**任务书原文未在 C:\todaycap 留存**（本地仅有本报告），无法独立比对任务书措辞。对 repo 与 SDK 的事实核对无误（报告对），但"谁对"的链条缺任务书这一环，建议把任务书原句摘录进报告或附录。

---

## 4. 对报告结论的影响

- **"六模式命名/内容准确"**：✔ 完全成立（6/6 名称、6/6 核心流、6/6 源文件）。这是本报告最有价值的部分，可直接引用。
- **"对任务书的纠错正确"**：✔ 成立（原语 vs 模式的层级区分是对的；官方 SDK README 可背书）。唯一保留：任务书原文不可复核。
- **"六模式前 5 执行流 + 第 6 执行环境（repo 自述）"**：✔ 成立。
- **"③ 仓不是生产级"**：✔ 成立，且应加一句"14 模块中 4 个 .py 为 0 字节"，比报告现有措辞更有说服力。
- 引用前必改：`每个模块 ~3KB py+~7KB md` → "仅 4 个模块有内容 md，4 个 py 为空"；`15 个模块` → "14 个模块目录（README 自述 15）"；`ksmin23 MIT` → "复制示例为 MIT，仓库无整体许可"。

---

## 5. 未覆盖 / 无法验证

- 未运行 `openai-agents` 0.22.1，全部行为结论沿用报告（报告 §12.2 也自认未执行）——本文只核**来源事实**，不核运行时行为。
- `run_loop.py` / `turn_resolution.py` / `run_state.py` / `session_persistence.py` 只核了 size 与目录定位，未逐行读源码，报告对"turn 内裁决顺序""RunState 字段完整性"的文档口径结论仍未源码复核。
- ksmin23 六模式的各 pattern README/notebook 未逐个核，只核了根 README 与来源映射表。
- `arch-openai-agents-sdk.md` 中大量"Today 现状"引用（reply.js/runService/intentRouter 等）不在本线核验范围，未复验。
- 任务书原文缺失（见 §3.3）。
