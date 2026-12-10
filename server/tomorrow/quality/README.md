# 统一质检层（D 线 · 底座第四期 D2）

> 位置：`server/tomorrow/quality/**`（L3）· 开关：`TOMORROW_QUALITY_V1`（默认**关**）
> 一句话：把此前散在三处的核对**登记成一张表**，每轮给运行账补一条 `quality` 摘要；**只登记与汇总，不改任何判定与正文**。

## 1. 为什么会有这一层

编造/越线的核对此前散在三个地方，各自为战、各自发生、没人能一次看全：

| 位置 | 核对 | 触发时机 |
| --- | --- | --- |
| `chat/reply.js#closeWith` | 假产物链接、假派工、任务回执、能力否认、空口完成、空口记忆（6 项） | 每轮聊天收尾，命中就当场补一句「（更正：…）」 |
| `chat/reply.js#createChatOutputGuard` | G7 输出守卫（敏感词/格式摘除） | 每一片 delta |
| `generate/tckCard.js#precheck` | 编数字、假原话、没记到说成没做、素材标签、禁忌、打点时间、彩色、眉题第 N 天、助手素材外泄（9 项） | 卡片生成前，命中就打回重写 |

被更正过几次、哪一项今天命中最频繁、这次上线有没有让某一项失效——没人能回答。本层把 16 项**登记**下来（`checks.js`），并给出两个可观测出口：单次核对（`measureChatOutput` / `measureCardOutput`）与每轮摘要（`createQualityTurn` / `qualityEmit`）。

## 2. 三个出口

| 出口 | 文件 | 用途 |
| --- | --- | --- |
| 登记表 | `checks.js`（`CHECKS` / `CHECK_IDS` / `checkIdOfClaim`） | 16 项的唯一定义：id、归属（chat/card）、守什么、命中算 `fabrication`/`safety`/`format` 哪一类、指到源码位置 |
| 单次核对 | `chatOutput.js` / `cardOutput.js` | 给定"这一轮说了什么 + 真发生了什么"，把相关核对**按同一顺序、同一入参**再跑一遍，得到逐项三态（`fired`/`pass`/`skipped`）；聊天侧会给出与线上逐字一致的更正后正文 |
| 每轮摘要 | `turn.js`（`createQualityTurn` / `qualityEmit` / `decodeQualityStep`） | 消费 `chat.claim` / `chat.guard` / `tool.result` / `turn.*` 事件，每轮给运行账补一条 `step.name='quality'` |

`index.js` 是出口聚合。离线评测（`scripts/eval/run.mjs`）直接用前两个出口打分。

## 3. 运行账里长这样

开 `TOMORROW_QUALITY_V1=1` 后，每轮聊天（`runId = turnId`）在收尾时多一条：

```
{ "n": 3, "name": "quality", "ok": true, "code": "quality.corrected:artifact_claim+task_receipt",
  "ms": 4, "units": 0, "costYuan": 0, "at": "2026-12-10T…" }
```

- `name` 恒为 `quality`；**每轮只一条**（`turn.failed` / `turn.cancelled` 也会落一条，`code = quality.aborted:<原因>`）。
- `ok` 恒 `true`：质检步骤不是"能力调用"，成败结论放在 `code` 里，**不污染**运行账的 `ok/fail` 聚合口径。
- `code` 三态：`quality.ok`（这轮没命中）/ `quality.corrected:<fired 检查 id 用 + 连>`（命中并更正）/ `quality.aborted:<失败码>`。
  事件里更长的原因（如 `chat.guard` 的 `guards/violations`）只进摘要详情，不进 `code`（运行账 code 截 64 字）。
- 解回可读形状：`decodeQualityStep(step)` → `{ verdict, fired, code }`。
- 管理员视图：`GET /api/admin/runs?owner=&run=` 里那条 run 的 `steps` 就能看到它（`application/runTrace.js`，未改）。

## 4. 不改行为（怎么保证）

- **不走 reply.js 回头路**：本层只 `import` `chat/reply.js` 与 `generate/tckCard.js` 已导出的纯函数，判定逻辑一行没抄、一字没改；`reply.js` 只读。
- **开关关着 = 一个字节都不变**：`qualityEmit` 在开关关时返回 `(next) => next`，`application/chat.js` 里 `quality(meter(emit))` 与原来的 `meter(emit)` 是**同一个函数对象**。测试 `quality.test.mjs` 用 `assert.equal(off(downstream), downstream)` 钉住这一点。
- **开着也不改事件**：包装器把每个事件与数据**原样**转给下游，并原样返回下游的返回值（同一组测试里钉住）。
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

7 例：登记表完整性、聊天正例（干净输出零命中）、聊天负例（6 项各自命中且更正正文按 reply.js 顺序追加）、`ran` 口径、卡片干净/命中、每轮摘要落账（每轮只一条）、开关关着原样返回 + 开着事件不变。
