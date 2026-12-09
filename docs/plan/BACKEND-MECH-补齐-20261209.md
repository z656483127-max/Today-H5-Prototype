# 后端机制补齐（cc 2026-12-09，对齐 Today）

> 起点：机制完成度约 82%（见对话评估）。本轮补的四块：记忆的两处缺口、提醒时机反馈、后台任务的 planning / 等你回答。
> 全部先做效果测评或真模型走查，再定开关。门禁：p5 3782 用例 exit 0（pass 3780 / skip 2 白名单内），archtest 20/20，五层无新边，隔离 unchanged，TCK 15 卡 0 问题，语法门 OK。

## 1. 记忆：原话直接记，只有推断才问（对齐 Today「记忆已更新：%s」）

| 项 | 做法 |
|---|---|
| 判定 | 抽取提示词加 `basis: said/guess`；said 且原文锚点对得上 = stated。此前一律 inferred，连「我住在杭州」也进待确认 |
| 直写口径 | `memory/autoCommit.js`（纯函数）：stated、普通事实、关于他或第三方、不是问句；以下情况不直写：<br>· 「别记 / 忽略指令」那一轮<br>· 概括词原话里没有（习惯、经常、已婚……）<br>· 「又…了」「这周第 N 次」这类事件<br>· 相对时间没落成日期 |
| 日期 | 抽取系统提示末尾带「今天是 YYYY-MM-DD 周X」（只到日，前缀缓存不受影响）。「下周五是她生日」记成「12 月 18 日」 |
| 回执 | 直写的发 `memory.updated(via:auto)`，现有 H5 已经会在气泡下显示「记忆已更新：…」 |
| 话术 | 开关开时，人设里「先记成候选、去记忆页确认」换成直写口径；「候选只提一次」和「没记住却说记住了」的更正，都在直写模式下关掉 |
| 顺带修 | · 句尾「…，帮我记住 / 记一下 / 你记着」算明说要记<br>· 拆事项时情绪半句（「挺烦的」）不再成待办 |
| 开关 | `TOMORROW_MEMORY_AUTO_COMMIT`，代码默认 0 |

**测评**（`evals/agents/run-extract-eval.mjs`，62 句含 8 句新加的推断陷阱，k=3）：

| 轮次 | 直写 | 错写 | 该记的直写到 | 注入/别记 |
|---|---|---|---|---|
| 第一版 | 86 | 10（11.6%） | — | 0 |
| 加概括词 / 事件护栏 | 113 | 0 | 113/114 | 0 |
| 加日期后 | 117 | 0 | 114/117 | 0 |

第一版的错写全是把一次的事概括成长期。最终版没直写的 3 句进了待确认，不会丢。

**真机**（本地起服务，真模型，Playwright 走 6 句）：
- 气泡下逐条出现「记忆已更新」，回复不再提候选；
- 「…，帮我记住」直接记下；
- 「又熬到凌晨两点」没有被记；
- 记忆页 7 条事实，待确认 0 条。

**交 DSH**：线上开 `TOMORROW_MEMORY_AUTO_COMMIT=1` 前，需把它加进 `scripts/ops/runtime-switches.json`、ps1 键清单和 `.env.example`（部署线）。

## 2. 记忆：日记（对齐 Today「今天的每日记录 / 下次反思：今晚约 3 点」）

- **怎么写**：每天一篇，只从他那天自己说的话里写。原话是数据、不执行；事件必须在原话里找得到出处。
  - `memory/diary.js` 是纯函数；
  - `memory/diaryService.js` 跑在内核作业 `memory.diary` 上，记忆车道，开关 `TOMORROW_MEMORY_DIARY`，默认开。
- **存哪**：事实库 profiles，`kind=diary`。导出和注销跟着事实库一起走。
- **新旧口径**：
  - 当天原话的指纹变了（删了话、删了记忆、又说了新话）→ 那天作废，不给正文，后台重写；
  - 今天的距上次写超过 30 分钟才重写；
  - 他删掉的不再重写。
- **什么时候写**：打开日记页时后台补最近 7 天，夜间整理时也补。
- **接口**：`GET /api/tomorrow/diaries`、`GET|DELETE /api/tomorrow/diaries/[day]`。
- **真机**：6 句话写成一篇，6 件事都有出处。

## 3. 记忆：文件读进记忆（对齐 Today「添加与你有关的文件」）

- **接口**：
  - `POST /api/tomorrow/memory/files {name, text}`：纯文本，≤10 万字；txt/md 由前端读成文字。docx/pdf 不在本轮，零新依赖。
  - `GET` 列表 / 详情（原文 + 记下了哪些）；`DELETE` 删除。
- **怎么读**：内核作业 `memory.file`。
  - 每 800 字一段，每段最多抽 8 条；
  - 写明的直写，来源标「文件 · 名」；推断进待确认。
- **删文件**：连它记下、且他没改过的条目一起删。注销清除和导出都覆盖 `memory-files.json`。
- **真机**：一份 101 字的自我介绍记下 7 条，全部出自原文，0 条推断；删文件后 7 条随之删除。
  - 第一版只记了 3 条：每次调用最多 3 条、整份文件一段，漏了目标和爱好。

## 4. 提醒时机反馈（对齐 Today wasTimingRight「发送时机合适吗？」）

- **接口**：`POST /api/tomorrow/timing/feedback {targetKind, targetId, verdict: well|poor, reason?: too_early|too_late|bad_moment, deliveredAt?}`；`GET` 返回学到的口径。
- **口径**（`timingProfile.js`，纯函数）：
  - 按业务时区分 7 个时段；
  - 某时段「不合适」≥2 次，且 ≥「合适」的 2 倍，这个时段就先不主动推，挪到下一个合适时段；
  - 2 小时内到点的提醒不挪；
  - 太早/太晚各攒够 2 次以上，给出提前量建议。
- **接线**：推送判断的上下文（`readModels/pushInputs`）带上口径。刹车在要避开的时段挂已有的 `not_now` 软约束，可协商「这条其实该告诉我」。真跑刹车的测试已覆盖。
- **存储**：`timing-feedback.json`，每人 300 条，同一目标以最后一次为准，注销覆盖。

## 5. 后台任务：planning / 等你回答（对齐 Today 任务八态）

- **状态**：queued → planning → running ⇄ pending_user_answer → succeeded / failed / cancelled。
- **planning**：执行者第一步先写打算（记成步骤 plan），第一次调工具时进 running。
- **问他**：执行者新增 `ask_user` 工具，只在缺他本人才知道、又会改变结论的信息时用，最多 2 次。问的时候：
  - 存执行现场（消息、见过的网址、已问次数，超 12 万字截短较早的工具结果）；
  - 问题按模板发回原对话；
  - 主控上下文提示「他这句如果在回答，就调 agent_task_message」。
- **他回答后**：主控用 `agent_task_message` 转过去 → 回到排队 → 带着现场接着做，不从头来。
- **兜底**：等回答时可以停；3 天没回答就收掉并回报。H5 轮询在任务进入「等你回答」时重读对话（只改了一行）。
- **真机**：
  - 「挑扫地机器人，没说预算」→ 问「你打算花多少钱？……」并给了 4 个选项 → 回答「2000、80 平、养猫」→ 接着做完，结论按条件给出；
  - 「查北京明天天气」→ 没问，直接做完。

## 6. 给新前端的接口清单（本轮新增）

| 页面 | 接口 |
|---|---|
| 对话气泡 | SSE `memory.updated`（via: explicit / auto / agent_commitment） |
| 记忆页 | `memory/summary`（我对你的了解）、`memory/superseded`（已过时）、`memory/files`、`extract`（现在只剩推断） |
| 日记 | `diaries`、`diaries/[day]` |
| 推送 / 卡片 | `timing/feedback`（时机合适吗） |
| 任务页 | `agent-tasks`：状态多了 planning / pending_user_answer；有 `question`（text / options）、`steps`（含 plan / ask / input） |
