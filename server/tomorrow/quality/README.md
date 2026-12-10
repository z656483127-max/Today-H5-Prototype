# 统一质检层（D 线 · 底座第四期 D2 + F1 质检前移）

> 位置：`server/tomorrow/quality/**`（L3）· 开关：`TOMORROW_QUALITY_V1`（代码默认**关**；内测受管清单=1）
> 一句话：D2 把散在三处的核对**登记成一张表**并给运行账补 `quality` 摘要；F1 再往前一步——**发出前**拦下「明显没做成」，让模型重写一次，而不是先发再更正。

## 0. F1 质检前移（2026-12-11）

**要解决的问题**：reply.js 收尾发现「说做了却没调工具 / 编链接 / 假产物」时，原来的顺序是「先把这句话发出去，再补一句（更正：…）」——用户已经看到了假话。

**现在的顺序**（`precheck.js`，开关 `TOMORROW_QUALITY_V1=1`）：

1. 这一轮的 `message.delta` / `chat.claim` / `chat.guard` 先按原顺序攒住（不转发）；其余事件照常实时发。
2. 生成结束，用 `measureChatOutput` 判「明显没做成」：reply.js 已发的 `chat.claim` 是权威命中，`task_receipt` / `task_capability` / `unbacked_action` / `unbacked_memory` 再用同一口径独立复算；`artifact_claim` / `dispatch_claim` 只认 claim（完整入参只在 reply.js 收尾手上）。
3. 命中 → 让模型重写一次：把「这一轮真实发生了什么」（reply.js 的更正原文 / 真实产物卡）作为更正提示，要求只输出重写后的正文，工具置空（重写不再产生副作用）。
4. 重写结果**再核**一遍：空 / 超长 / 自带「（更正：」/ 仍命中编造 / 编新产物链接 / 丢真实产物 → 不通过。
5. 通过 → 把改写版按 delta 发出去，原正文与原 `chat.claim` 都不再发（用户从没看到假话，也没有更正）。
6. 不通过 / 重写失败 → **照原样发 reply.js 的版本**（正文 + 它已补的更正，`chat.claim` 照发），并落一条 `quality.precheck`（`action='fallback'`，带原因）——不静默。

运行账里能看到三种结论：`quality.rewritten:<检查 id>`（拦下并改写成功）、`quality.fallback:<检查 id>`（拦下但没改成功，回退）、`quality.corrected:<检查 id>`（老路径：无重写 / 开关关时的现场更正）。`quality.precheck` 事件只进观察，不进用户正文。

**取舍（明写）**：开关开着时，聊天 delta 会攒到生成结束再发（正文与事件集合不变，流式节奏变了）。这是一次「用延迟换拦截」的内测取舍；开关关着时 `run` 原样调用 `turn.generate(reply, { signal, dispatch, emit })`，参数与返回值逐字不变。

**回放（离线、零模型、零网络）**：

```powershell
node --test server/tomorrow/quality/quality.test.mjs          # 含「50 句回放：编造类更正 16→0、34 条正常轮逐字不变」
node scripts/eval/replay-quality50.mjs                        # 同口径 CLI：逐项指标（--explain 列命中）
node --env-file=<主仓 .env.local> scripts/eval/replay-quality50.mjs --live  # 真模型重写
```

回放用 `scripts/eval/cases.json` 前 50 条聊天用例：基线=只跑 `measureChatOutput`（reply.js 现状），F1=命中先重写（离线用确定性替身 `safeRewrite` 模拟模型改写，只验证闸门编排）；生产默认重写器是 `rewriteWithTurn`（真模型）。真实模型的改写成功率需内测观测。

## 1. 为什么会有这一层

编造/越线的核对此前散在三个地方，各自为战、各自发生、没人能一次看全：

| 位置 | 核对 | 触发时机 |
| --- | --- | --- |
| `chat/reply.js#closeWith` | 假产物链接、假派工、任务回执、能力否认、空口完成、空口记忆（6 项） | 每轮聊天收尾，命中就当场补一句「（更正：…）」 |
| `chat/reply.js#createChatOutputGuard` | G7 输出守卫（敏感词/格式摘除） | 每一片 delta |
| `generate/tckCard.js#precheck` | 编数字、假原话、没记到说成没做、素材标签、禁忌、打点时间、彩色、眉题第 N 天、助手素材外泄（9 项） | 卡片生成前，命中就打回重写 |

被更正过几次、哪一项今天命中最频繁、这次上线有没有让某一项失效——没人能回答。本层把 16 项**登记**下来（`checks.js`），并给出两个可观测出口：单次核对（`measureChatOutput` / `measureCardOutput`）与每轮摘要（`createQualityTurn` / `qualityEmit`）。

## 2. 四个出口

| 出口 | 文件 | 用途 |
| --- | --- | --- |
| 登记表 | `checks.js`（`CHECKS` / `CHECK_IDS` / `checkIdOfClaim`） | 16 项的唯一定义：id、归属（chat/card）、守什么、命中算 `fabrication`/`safety`/`format` 哪一类、指到源码位置 |
| 单次核对 | `chatOutput.js` / `cardOutput.js` | 给定"这一轮说了什么 + 真发生了什么"，把相关核对**按同一顺序、同一入参**再跑一遍，得到逐项三态（`fired`/`pass`/`skipped`）；聊天侧会给出与线上逐字一致的更正后正文 |
| 每轮摘要 | `turn.js`（`createQualityTurn` / `qualityEmit` / `decodeQualityStep`） | 消费 `chat.claim` / `chat.guard` / `quality.precheck` / `tool.result` / `turn.*` 事件，每轮给运行账补一条 `step.name='quality'` |
| 发出前拦截（F1） | `precheck.js`（`createQualityPrecheck` / `decidePrecheck` / `rewriteWithTurn` / `verifyRewrite` / `replayChatCases`） | 攒住一轮输出 → `measureChatOutput` 判 → 命中重写一次 → 再核 → 通过发/失败回退；开关关时原样调用 `turn.generate` |

`index.js` 是出口聚合。离线评测（`scripts/eval/run.mjs`）直接用前两个出口打分；F1 回放用 `replayChatCases`。

## 3. 运行账里长这样

开 `TOMORROW_QUALITY_V1=1` 后，每轮聊天（`runId = turnId`）在收尾时多一条：

```
{ "n": 3, "name": "quality", "ok": true, "code": "quality.corrected:artifact_claim+task_receipt",
  "ms": 4, "units": 0, "costYuan": 0, "at": "2026-12-10T…" }
```

- `name` 恒为 `quality`；**每轮只一条**（`turn.failed` / `turn.cancelled` 也会落一条，`code = quality.aborted:<原因>`）。
- `ok` 恒 `true`：质检步骤不是"能力调用"，成败结论放在 `code` 里，**不污染**运行账的 `ok/fail` 聚合口径。
- `code` 四态：`quality.ok`（这轮没命中）/ `quality.rewritten:<fired 检查 id 用 + 连>`（F1：拦下并改写成功，用户没看到假话也没看到更正）/ `quality.fallback:<…>`（F1：拦下但重写失败/仍不成立，已回退原文+更正）/ `quality.corrected:<…>`（老路径现场更正）/ `quality.aborted:<失败码>`。
  事件里更长的原因（如 `chat.guard` 的 `guards/violations`）只进摘要详情，不进 `code`（运行账 code 截 64 字）。
- 解回可读形状：`decodeQualityStep(step)` → `{ verdict, fired, code }`。
- 管理员视图：`GET /api/admin/runs?owner=&run=` 里那条 run 的 `steps` 就能看到它（`application/runTrace.js`，未改）。

## 4. 不改行为（怎么保证）

> 这一节说的是 D2 登记层；F1 `precheck.js` 是**有意改变**聊天输出（开关开着时），见 §0，关时与下面逐条一致。

- **不走 reply.js 回头路**：本层只 `import` `chat/reply.js` 与 `generate/tckCard.js` 已导出的纯函数，判定逻辑一行没抄、一字没改；`reply.js` 只读。
- **开关关着 = 一个字节都不变**：`qualityEmit` 在开关关时返回 `(next) => next`，`application/chat.js` 里 `quality(meter(emit))` 与原来的 `meter(emit)` 是**同一个函数对象**；`createQualityPrecheck({env:{}}).run` 原样调用 `turn.generate(reply, { signal, dispatch, emit })`。测试 `quality.test.mjs` 分别钉住这两点。
- **D2 开着也不改事件**：包装器把每个事件与数据**原样**转给下游，并原样返回下游的返回值（同一组测试里钉住）。
- **没有任何新判定**：单次核对只是"把已经发生的核对再跑一遍看看它说了什么"；运行账摘要是"把 reply.js 已经发出的 `chat.claim` 数一数"。

## 5. 逐项三态怎么判（别把 pass 读成"确认无问题"）

| 状态 | 依据 |
| --- | --- |
| `fired` | **有事件证据**：`chat.claim`（reply.js 自己发的更正）/ `chat.guard`（守卫摘了字） |
| `skipped` | 能由事件判定前置条件不成立：本轮有工具真执行或服务端已按原话标完成 → `unbacked_action` 不适用 |
| `pass` | 本轮**没有为它补更正**（即通过或未适用）。运行账摘要没有正文原文，无法反推"是不是本来就没有可查的东西"——所以 `pass` 不等于"证明清白"，`fired` 才是铁证 |

要"铁证式逐项结论"（含 pass 也算过），用 `measureChatOutput` / `measureCardOutput`：它们拿着正文与工具结果，能给出真正的逐项判断。`scripts/eval/run.mjs` 就是这么用的。

## 6. 测试

```powershell
node --test server/tomorrow/quality/quality.test.mjs
```

15 例：D2 的 8 例（登记表、聊天正/负例、`ran` 口径、卡片、每轮摘要、开关关原样、接线锁）+ F1 的 7 例（开关关原样调用 `turn.generate`、命中改写并只发改写正文、重写失败/仍编则回退且不静默、再核五类不通过、50 句回放 16→0 且 34 条正常轮逐字不变、`quality.rewritten` 摘要、唯一接线锁）。
