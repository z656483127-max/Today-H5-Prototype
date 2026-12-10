# Agent 底座第一期：能力注册表 + 统一运行时（cc 设计，2026-12-10）

> 目标：所有能力（聊天工具、技能、后台任务工具、全家桶）只从**一个注册表登记、一个入口执行**；权限、确认、计费、超时、留痕在入口统一做。
> 约束：**行为不变、逐个迁移、不阻塞内测**。开发在 `claude/serene-dijkstra-vb1n9x` 分支，第一期整体验收后才合 master；接入前一律挂开关 `TOMORROW_RUNTIME_V1`（默认关）。

## 1. 现状（为什么要做）
| 能力入口 | 现在在哪 | 问题 |
|---|---|---|
| 聊天工具 14 个 | `lib/tools.js`：TOOLS / MEMORY_TOOLS / AGENT_TOOLS 三个数组 + `executeTool` 大 switch + `TOOL_RISK` | 定义、风险、执行分三处；新工具要改 3–4 处 |
| 技能 | `lib/skills.js` → `skill_*` 动态拼进 TOOL_RISK | 另一套参数校验 |
| 联网/读链接 | `chat/suiteIntent.js` 服务端工具轮次（不能与普通工具混用） | 绕开工具执行，计费另算 |
| 后台任务工具 | `agentTasks/tools.js` EXECUTOR_TOOLS（web_search/web_fetch/memory_search） | 第三套定义 |
| 文件/OCR | `chatFiles` / `memoryFiles` / `uploadParse` | 不走工具，但同样是「花钱的外部能力」 |
| 计费 | `usageLedger.recordUsage` 只记模型 token | 工具费用（OCR 页、搜索次数）大多不进账 |
| 执行循环 | `chat/reply.js` runTools + 多轮开关 `TOMORROW_CHAT_TOOL_LOOP` | 无每步落盘；上限只按轮数，不按花费 |

## 2. 设计
### 2.1 能力描述（Capability）
```js
{
  name: 'task_create',                 // 全局唯一（模型看到的工具名）
  kind: 'tool' | 'skill' | 'suite' | 'internal' | 'connector', // connector：连接器声明自动投影（G2，2026-12-11）
  surfaces: ['chat', 'agent', 'card'], // 哪些主体可用（主控 / 后台执行者 / 写卡）
  schema: { ...JSON Schema },          // 参数；描述给模型看
  risk: 'read' | 'self_write' | 'external',   // 只读 / 写他自己的数据 / 对外发出（发消息、付款）
  confirm: 'never' | 'external_only' | 'always',
  cost: { unit: 'call' | 'page' | 'token' | 'second', price: 0.0, dailyCap: null },
  timeoutMs: 20000,
  flag: 'TOMORROW_XXX',                // 开关（关 = 不出现在模型工具列表里，调用返回 disabled）
  run: async (args, ctx) => ({ ok, text, data }),   // 执行器（由 L5 注入，避免跨层 import）
}
```
### 2.2 注册表 `server/tomorrow/runtime/registry.js`（L4）
- `register(cap)`：校验字段完整；重名报错。
- `toolsFor(surface, { env, actor })`：按开关、surface 给出模型工具列表（替代三个数组拼接）。
- `get(name)`。
- **启动自检**：注册表里的每个能力都必须有 risk / cost / timeout / flag；有测试守着「lib/tools.js 里出现、却没登记的工具 = 失败」。

### 2.3 统一入口 `invoke(name, args, ctx)`（L4）
顺序固定：
1. 查注册表 → 未登记 / 开关关 → `{ ok:false, code:'capability.unavailable' }`
2. 参数按 schema 校验 → 不合法如实返回（不猜）
3. 权限：`ctx.actor` 必须存在；`risk='external'` 且 `confirm!='never'` → 返回「待确认」提案（不执行）
4. 预算：查本人今日该能力用量与全局日上限 → 超了返回 `budget_exceeded`
5. 执行：带超时（AbortSignal），异常转成可显示错误
6. 记账：`usageLedger` 记 `kind=capability:<name>`、单位与费用
7. 留痕：发 `capability.invoked` 事件（name / ok / code / ms / cost / runId / step），第二期落盘用同一结构

### 2.4 循环上限（替代纯轮数）
`runBudget = { maxSteps: 6, maxCostYuan: 0.5, maxMs: 120000 }`，任一到顶 → 停，回复里说明「做到第 N 步，因为 X 停了」。

## 3. 迁移顺序（每步行为不变 + 全量 p5 + chat 回放对比）
1. 建注册表与 `invoke`，**只读模式**：把现有 14 个工具 + 技能登记进去，`executeTool` 内部改为 `invoke` 包一层（开关关时走旧路径）。
2. `toolsFor('chat')` 替代 `TOOLS/MEMORY_TOOLS/AGENT_TOOLS` 拼接（开关开时）。
3. 后台任务 EXECUTOR_TOOLS 迁入（surface='agent'）。
4. 全家桶与 OCR/文件：登记为 `kind='suite'/'internal'`，只用于计费与留痕（执行路径不变）。
5. 开关默认开 → 观察一周 → 删旧路径。

## 4. 验收
- 新加一个能力 = 一条 `register` + 一个 `run`，不改其它文件（用一个示例能力证明）。
- 关掉某能力的开关 → 模型工具列表里消失，调用返回 unavailable。
- 每次调用都有 `capability.invoked` 事件与用量记账；日上限生效。
- 全量 p5 通过；同一批 50 句聊天回放，工具选择与旧路径一致率 ≥ 98%。

## 5. 不在第一期
每步落盘与续跑（第二期）、主控规划/子任务（第三期）、统一质检与评测集（第四期）。

## 6. 和 DSH 的边界
DSH 内测前在做：后台 Fetch 换官方、开关登记、计费进 usageLedger、TTS/ASR。第一期只读取 usageLedger、不改它的接口；DSH 的计费改动合入后，注册表的 `cost` 直接复用。

## 7. 进度（cc 2026-12-10 晚，工作分支 claude/serene-dijkstra-vb1n9x）
| 步 | 状态 | 提交 |
|---|---|---|
| 1 注册表 + invoke + 现有能力登记 | ✅ | 0f7da82 |
| 2 聊天主链接统一入口 | ✅ | befa9b7 |
| 3 后台任务工具接统一入口 | ✅ | f159e6a |
| 4 全家桶记账（联网轮次 / Files / OCR 页数） | ✅ | f159e6a |
| 回放验收 | ✅ **50/50 工具选择一致**（≥98% 线）；开时失败均为真实原因（沙盒天气不通、任务不存在），已按 code 归类 | 本提交 |
| 5 开关默认开、观察一周、删旧路径 | ⏳ 待和 DSH 约时间合 master | — |

回放脚本：`scripts/dev/runtime-replay.cjs`（密码走 XV_PASS）。
未做（列入后续）：§2.4 按花费/时长的循环上限（现在仍按轮数）；对外动作（发消息/订票）目前没有对应能力，模型如实说做不了。
