# 独立核验报告 · OpenClaw 线

> 核验对象：`C:/todaycap/arch-openclaw.md`
> 核验方式：**只读**。web_fetch GitHub raw 原始文件 + GitHub REST API 元数据 + `docs.nvidia.com` 官方 `.md` 端点。未改任何代码。
> 核验时间：2026-12-05
> 核验人：agent-117（受 lead 委派）

## 0. 结论（一句话）

**四个仓库全部真实存在，元数据基本逐项精确**（Mission Control 的 archived/star/fork/push 日期一字不差）；**OpenShell 确是真实安全运行时**；**"197 templates / 24 categories" 属实但是仓库自述、未独立计数（报告标"待核"是恰当的保守）**；**"SOUL.md 七段式"数字对，但报告自己的编号清单错列成 8 段，"两文件结构完全同构"也需限定**。共核 10 条断言：**属实 8、错误 1、无法验证 1**。

---

## 1. 断言核验表

| # | 报告断言（摘） | 判定 | 原始证据 |
|---|---|---|---|
| 1 | `NVIDIA/NemoClaw` 存在，Apache-2.0，**alpha 项目** | **属实** | API：`license=apache-2.0`、`stargazers_count=23152`、`language=TypeScript`、`topics` 含 `openshell`/`sandboxing`；README 原文："**NemoClaw is an alpha project**, so maintainers review issues... on a best effort basis without guaranteed response timelines." |
| 2 | README 顶部已转向 **Agent Configs（v1 分支）**，`main` 是旧体验；支持三 agent | **属实（逐条）** | README NOTE："**Agent Configs: the new way to run NemoClaw.** ... All future development will focus on Agent Configs"；"The existing experience ... remains available"（指向 `main`）；"Supported agents: OpenClaw (default) / Hermes / LangChain Deep Agents Code"——**恰好三个** |
| 3 | **OpenShell 是真实的安全运行时**，NemoClaw 只是在其上打包 | **属实** | `api.github.com/repos/NVIDIA/OpenShell` 解析到 `**ai-openshell/openshell**`："**OpenShell is the safe, private runtime for autonomous AI agents.**"，Apache-2.0、Rust、22,249★、homepage `docs.nvidia.com/openshell/latest/`。NemoClaw 页原句："**NemoClaw does not replace OpenShell or the selected agent runtime. It packages them as a repeatable setup**"，且锁定 `min_openshell_version: 0.0.116` / `max_openshell_version: 0.0.116`（报告"锁定 0.0.116"属实） |
| 4 | 四层保护表（Network/Filesystem/Process/Inference + 热更 vs 创建时锁定） | **属实（表格逐字）** | `.../about/how-it-works.md` Protection Layers 表：Network 拦未授权出网／**Hot-reloadable at runtime**；Filesystem 系统路径只读、`/sandbox`+`/tmp` 可写／**Locked at sandbox creation**；Process 拦提权与危险 syscall／Locked；Inference 改道受控后端／Hot-reloadable。报告的四行与原表一一对应 |
| 5 | **SOUL.md「七段式」** | **属实（7 段）／但枚举与"同构"有误，见 #6** | 实读两份原文，均为 **1 个 H1 + 6 个 H2 = 7 段** |
| 6 | 该节"**结构完全同构**"、并编号列出 **8** 段（含 `## <Domain Section>` 与 `## Communication Style` 两段） | **错误** | **Orion**（productivity/orion）：H1 + `## Core Identity`、`## Responsibilities`、`## Behavioral Guidelines`(含 `### Do:`/`### Don't:`)、**`## Communication Style`**、`## Example Interactions`、`## Integration Notes`；**无领域节**。**Lens**（development/code-reviewer）：H1 + Core Identity、Responsibilities、Behavioral Guidelines、**`## Severity Levels`**（领域节）、Example Interactions、Integration Notes；**无 Communication Style**。→ 二者是"6 个固定槽 + **1 个可变槽**"，不是 8 段；报告自列 8 项却叫"七段式"，内部自相矛盾 |
| 7 | `awesome-openclaw-agents`：**197 templates / 24 categories**（报告标"待核"） | **属实（仓库自述）** | 仓库 description 原文："**197 production-ready AI agent templates for OpenClaw. SOUL.md configs across 24 categories.**"；README 徽章同。属 GitHub 元数据级自述，未逐目录独立计数——**报告标"待核"是正确且克制的**（我亦未计数，维持待核） |
| 8 | `openclaw-mission-control`：**archived=true**、`pushed_at` 2026-08-06、4,099★、800 forks、迁移 Wardn AI | **属实（逐项精确）** | API：`archived: true`；`pushed_at=2026-08-06T07:03:57Z`；`stargazers_count=4099`；`forks_count=800`；`default_branch=master`——与报告 §14"4k stars、800 forks 却归档"完全一致 |
| 9 | 沙箱硬化：移除 `gcc/g++/make/netcat`、`ulimit -u 512`、`ulimit -n 65536`、`setpriv` 缺则 fail closed、Landlock `best_effort` 内核对不到静默跳过退 DAC、issue **#1452** | **属实（逐条）** | `.../review-sandbox-hardening.md`："explicitly purges build toolchains (`gcc`, `g++`, `make`) and network probes (`netcat`)"；"`ulimit -u 512`"；"`ulimit -n 65536`"；"fails closed if `setpriv` is missing"；"`compatibility: best_effort`, which means Landlock enforcement is **silently skipped** on kernels that do not support it... falls back to DAC"；"tracked upstream in **NVIDIA/OpenShell#1452**" |
| 10 | 报告列出的系统只读路径清单（`/usr /lib /etc /proc /dev/urandom /app /var/log /var/lib/dpkg`） | **无法验证** | 该页只写"System paths remain read-only"并给理念（防替系统二进制/改 DNS/TLS 信任库），**未列出这组具体路径**；`/sandbox/.nemoclaw` 的 `root:root 1755` + 仅 `state|migration|snapshots|staging|config.json` 可写、`blueprints/` root-owned 则**属实** |

补充：`docs.nvidia.com/nemoclaw/v0/...` 端点全部可用（HTTP 200），页面顶部确有 "**This page is for v0.**"——报告"架构文档自述版本 v0"属实。`dataelement/Clawith` 存在（Apache-2.0、Python、4,198★）。

---

## 2. 重点问题：SOUL.md 规范到底几段？

**是 7 段，但"七段"的构成与报告写的不一样。**

实际模板（两份样本一致的部分）：
```
1  # <Name> - <Archetype>        （H1 标题，含"powered by OpenClaw" 一句）
2  ## Core Identity              （Role / Personality / Communication 三行）
3  ## Responsibilities           （编号块）
4  ## Behavioral Guidelines      （### Do: / ### Don't:）
5  ## <可变领域节>               ← Orion=Communication Style；Lens=Severity Levels
6  ## Example Interactions       （few-shot）
7  ## Integration Notes          （依赖/协作声明）
```
报告的编号清单把第 5 槽拆成了"5 领域节 + 6 Communication Style"，于是列成 8 项；同时"两个类目逐行比对/结构完全同构"这一措辞掩盖了关键事实：**Communication Style 与领域节不是两个固定段，而是同一个可变槽位的两种取值**。这一偏差会直接影响其"根 5（persona/<value>.md 七段式）"落地时的模板设计——若照报告的 8 段写法去建模板，会多出一个并非所有 agent 都有的强制段。

**其余关于 SOUL.md 的判断均站得住**：不是 schema 而是 Markdown 约定、无校验器强制字段（README 仅提社区 `agent-validator`）、Mission Control 把它建模成 `soul_template`/`identity_template` 字段并可经 `souls-directory` 远程分发——方向正确。

---

## 3. 最严重的 3 个问题（本线）

1. **SOUL.md 段落结构描述自相矛盾且失真**（断言 6）：正文称"七段式"、编号列 8 段、并称两文件"完全同构"含 Communication Style 与领域节两段。实际两文件各 7 段，这两者共用一个可变槽位（Orion 无领域节、Lens 无 Communication Style）。该偏差会被下游当作模板规范照抄。
2. **系统只读路径清单无一手依据**（断言 10）：hardening 页未列 `/usr /lib /etc ...` 这组具体路径，属推断被写成实证口吻。
3. **"197 templates"仍为自述**（断言 7）：虽在仓库 description 与 README 双处出现，仍是作者自报，未见逐目录计数——报告标"待核"正确，但下游若直接引用为事实会带风险。

---

## 4. 未覆盖 / 无法验证（不要当作"没问题"）

- **197/24 未独立计数**（可数 `agents/*/*/SOUL.md`，本轮未做）。
- Mission Control 的 `models/*.py` 字段（`heartbeat_config`、`max_agents` 默认 1、`is_board_lead` 等）、`docs/reference/{api,security}.md` 的 1MB/60 req/定界符、Clawith 的 6 类 Trigger/15s tick/30s 去重/L1–L4——**均未逐字段比对**，仅确认仓库与分支存在。
- NemoClaw 网络策略档位（Restricted/Balanced/Open/Personal）、preset 清单、"`npm_registry` 只允许 `/usr/local/bin/openclaw`"的按二进制限定——未打开 `network-policies.md` 核实。
- NemoClaw 支持的 agent 数：README 明列 3 个（OpenClaw/Hermes/LangChain Deep Agents Code）；报告 §0 称"三 agent 支持"，属实，但需注意**报告正文其余处未再强调这是当前版本口径**。
