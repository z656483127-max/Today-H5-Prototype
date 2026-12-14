# Codex 自动 review · PR#30 / PR#31 四条核对（2026-12-14）

> 来源：GitHub 仓库 `z656483127-max/Today-H5-Prototype` 的 `chatgpt-codex-connector[bot]` 自动 review（PR#30：2026-12-14T13:30Z；PR#31：14:24Z）；lead 用 git 凭据经 GitHub API 取回原文，并在 master `402d51bc` 上逐行核对。
> **结论：四条全部真实存在、都已在 master 上（PR 合并后才到/未跟进去）、全部是 `public/**` 前端问题，P2 级。** PR#29 的两条已在 PR#32 修掉（见验收记录）；PR#32 目前 0 条 review；PR#30 两条 + PR#31 两条 = 4 条待修。
> 关于"隔离副本里备好的补丁"：本机所有 worktree（wt-muse2/wt-*/verify-3804）、`C:\todaycap`、`D:\todaycap`、`D:\记忆工作台`、`.dsh`、桌面/D:\ 常见目录都查过，**没有找到包含这四条修改的副本/补丁文件**（`verify-3804` 的两个文件差异是 12-13 旧基线，不是本次补丁）；那份补丁应在对方自己的沙箱里。已把四条并入 Muse 的「前端补位」任务卡（`任务卡-Muse-前端补位-通知中心-追溯-历史回执-20261214.md` 的 **P0-R**），由 Muse 在 `public/**` 统一修；若对方随后推分支/patch，做对照 review 后再合，避免两份补丁冲突。

## 四条（原文要点 + master 核对）
| # | 来源 | 位置 | 问题（Codex 原文要点） | master 核对 |
|---|---|---|---|---|
| **R1** | PR#30 · P2 | `public/js/tomorrow-chat.js:4606` | **Rebind receipt actions when restoring conversation snapshots**：`persistConv()` 存 `chatBody.innerHTML`；重载/切会话后回执卡 DOM 从 `conv.html` 恢复但 `addEventListener` 不恢复；`rebindChat()` 重绑了其他控件、没处理回执卡；`loadConvHistory()` 保留已有完成消息节点 → 恢复出的「查看日程 / 提前提醒 / 删除 / 查看定时任务」等按钮看得见、点了没反应。 | ✅ 真实：`persistConv`（L2527–2536）`conv.html = chatBody.innerHTML`；`rebindChat`（L2537+）只处理 `[data-chip]/[data-vizchip]/反馈/反应` 等；回执卡用 `rcBtn(...).addEventListener` 直接绑（L4584/4601/4604/4615…），无委托/无恢复重绑；`switchConversation` 用 innerHTML 恢复。 |
| **R2** | PR#30 · P2 | `public/js/tomorrow-tasks.js:695` | **Invalidate material caches when chat creates an artifact**：`matCache` 命中即复用（空数组也算）；`generateTaskMaterial()` 才删缓存；`artifact.created` handler 只画回执 → 先打开任务材料、再从聊天生成产物、再开任务，仍是旧列表（要整页刷新）。 | ✅ 真实：`matCache` L664/695/701/706；删缓存只在 `generateTaskMaterial`（L777–778）与失败重试（L747）；`artifact.created`（`tomorrow-chat.js:4852`）未动 tasks 缓存。 |
| **R3** | PR#31 · P2 | `public/js/tomorrow-tasks.js:963` | **Invalidate cached project work after task and material changes**：`pwCache` 加载成功后一直复用；完成任务/移动任务/生成材料只清 `matCache`，不清 `pwCache` → 项目面板任务状态/完成数/材料陈旧；唯一清缓存是失败重试（成功时没有刷新入口）。 | ✅ 真实：`pwCache` L959/963/969/974；清 `pwCache` 只在项目面板**失败重试** `[data-pw-retry]`（L1090–1091）；任务 action 成功、`generateTaskMaterial` 成功、`artifact.created` 均不清 `pwCache`；`twCache`（taskWork 60s）也需一并考虑。 |
| **R4** | PR#31 · P2 | `public/tomorrow-memory-anchors.js:149` | **Navigate associated-work buttons to the referenced item**：依据里 `workRefs` 的 task/project 按钮点击只 `tab.click()` 切到 tasks tab，从不用 `r.id` 打开任务/选项目 → 每个关联按钮都落到同一个任务列表（还可能被无关项目筛选挡着）。 | ✅ 真实：L144–151 `b.addEventListener('click', ... closeDrawer(); var tab=document.querySelector('.tab[data-tab="tasks"]'); if(tab) tab.click(); })`；未用 `r.id`/未选项目。 |

## 影响/优先级
- 都是 Codex **P2**（不阻塞主链），但用户可见：
  - R1：刷新/切会话后回执卡按钮"死"——看起来能用、点了没反应；且关联 P1-C 历史回执重建；
  - R2/R3：材料/项目工作记忆缓存陈旧——用户会以为"没生成/没更新"（在我们真实数据本来就空的 W6 场景里更易混淆）；
  - R4：依据里"关联的工作"按钮不精确——无法跳到那件事。
- 四条全在 `public/**`，与创造模式 DSH 的后端 WIP **零文件冲突**；与 Muse 的补位卡正好同一批文件（`tomorrow-chat.js` / `tomorrow-tasks.js` / `tomorrow-memory-anchors.js`），已合并为 **P0-R**（先修、可单独 commit/push）。

## 建议修法（已写进 Muse 卡 P0-R）
- R1：回执卡数据持久化后按数据重建（幂等 `rcDone`），或 `chatBody` 事件委托读卡上 `data-*` 分派；与 P1-C 历史 `receipts` 合并设计更稳。验收：建日程/提醒/例程/产物 → 刷新/切会话再切回 → 点「查看日程/删除/查看定时任务/下载/分享」都能用、不重复。
- R2：`artifact.created` 时清 `matCache[task:*]/[project:*]`（暴露 `__tmInvalidateMaterials` 等）；或重开材料时 force/TTL 重拉。验收：材料先空→聊天生成→回任务/项目 → 立即出现。
- R3：任务 action 成功/`generateTaskMaterial` 成功/`artifact.created` 时清 `pwCache[pid]`（及 `twCache`）；或项目面板加刷新 + 打开时 revalidate。验收：项目面板加载→完成任务/生成材料→重开/自动刷新 → stats/材料/时间线更新。
- R4：task → 切 tasks 后清项目筛选并打开对应任务详情；project → 选该项目筛选并展开项目工作记忆；找不到给提示。验收：真实/构造 workRefs 点击后到具体任务/项目；390 无溢出。

## 证据
- 原文已存：`C:\todaycap\pr30-review-raw.json`（GitHub API 返回；含 PR#30 两条 + 汇总 + PR 列表）；PR#31 两条原文见本文件 §四条（脚本 `C:\todaycap\pr31-full.py`）。
- 代码读取：`C:\todaycap\pr30-f1-code.py`、`pr30-f2-code.py`、`pr31-full.py`。
- 相关验收记录：`docs/handover/今晚冲刺-验收记录-20261214.md` §9.1（PR#30 复验时未覆盖"刷新后回执卡按钮"）、§11（PR#31 W6 验收时未覆盖缓存失效/依据跳转）。
