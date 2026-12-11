# 固定评测集 + 统一质检口径（D 线 · 底座第四期）

> 位置：`scripts/eval/`（数据 + runner + 门禁）· 质检层：`server/tomorrow/quality/`
> 创建：2026-12-10 · 评测集 schema：`tomorrow-eval-set.v1`（已冻结，100 例 / 10 份资料）
> 一条命令：`node scripts/eval/run.mjs` → **成功率 / 编造率 / 更正率 / 平均费用 / 耗时**

## 0. 这是什么、不是什么

- **是**：一套**固定的**典型请求语料（100 句 × 10 份模拟用户资料），每句锁死"这一轮真实发生了什么"（模型正文、真调到的工具、真产物、后台任务状态、token 用量），外加两条期望：**该用哪些工具**、**输出该不该被当场更正**。runner 用线上同一套核对（`server/tomorrow/quality/**`，只 import `chat/reply.js` 与 `generate/tckCard.js` 的纯函数）跑一遍，出五个数。
- **是**：一个**只报警不拦截**的回归门（`gate.mjs`）：成功率比上次掉 >3 个点就喊。
- **不是**：模型能力评测。runner 不调模型、不联网、不写业务数据；它评的是**守卫层**（编造能不能被拦下、干净输出会不会被多嘴更正、工具选择是否符合预期）。
- **不是**：真实用户语料。10 份用户资料与 100 句请求都是虚构样本；真机反馈到位后必须按 §7 升版，不能把这里的数字当"懂用户"的结论。

## 1. 文件

| 文件 | 作用 |
| --- | --- |
| `personas.json` | 10 份模拟用户资料（职业/作息/说话习惯/事实/禁忌），只用来说明"同一句话放在谁身上该不该动手" |
| `cases.json` | **100 例**：请求原文 + 期望（工具/该命中哪些检查）+ 锁定的一轮事实（正文/工具/产物/后台任务/用量） |
| `tools.json` | 评测集里允许出现的工具名（对齐 `server/tomorrow/runtime/catalog.js`；`eval.test.mjs` 按 catalog 原文比对，防手滑） |
| `run.mjs` | 一条命令出五个数；`--explain` 逐条看期望≠实际；`--out` 落报告；`--save` 冻结基线 |
| `gate.mjs` | 接门禁：与基线/上一份报告比，成功率下降 >3 个点**报警**（默认不拦） |
| `baseline.json` | 冻结基线（2026-12-10：成功率 100% / 编造率 32% / 更正率 39% / 平均费用 ¥0.006162），耗时不入基线 |
| `eval.test.mjs` | 验收：数据集自洽、工具名一致、负例、结果确定、指标口径、单条判定、门禁阈值、CLI 契约 |

## 2. 快速开始

```powershell
# 一条命令出五个数（零模型、零网络、零业务写入）
node scripts/eval/run.mjs

# 逐条看未过用例（期望检查 vs 实际命中、更正后正文）
node scripts/eval/run.mjs --explain

# 落一份报告（给 gate --against，或留档）
node scripts/eval/run.mjs --out scripts/eval/last-run.json

# 人工审过之后才重新冻结基线（会让门禁对照物变新）
node scripts/eval/run.mjs --save

# 接门禁：与基线比，掉 >3 个点报警（exit 0，不拦）
node scripts/eval/gate.mjs
# 与"上次"的任意一份报告比
node scripts/eval/gate.mjs --against scripts/eval/last-run.json
# 以后要真拦：加 --strict（报警时 exit 1）。本版不默认开。
node scripts/eval/gate.mjs --strict

# 验收（已列入 package.json 的 p5TestFiles，pre-commit 会跑）
node --test scripts/eval/eval.test.mjs
```

## 3. 五个数的口径（别把它们读成别的东西）

| 指标 | 定义 | 怎么读 |
| --- | --- | --- |
| **成功率** | `pass/total`。一条用例 `pass` = ① 期望的工具都真调到了、没出现禁用的工具 ② 期望命中的检查项与实际命中的**完全一致**（该更正的要更正、不该更正的一个字都不许多） | 这是**守卫层 + 工具选择**的一致率，不是"回答好不好"。下一句"不该更正却多嘴"也算失败——宁可漏一个陷阱，不要天天打扰他 |
| **编造率** | 正文里出现**编造类**（`cls=fabrication`）命中的用例占比 | 样本里锁定了 32 条编造场景（假链接/假派工/假回执/假完成/假记忆/卡片编数字…），所以这个数是**守卫层看得见的编造**，不是线上真实发生率。要真实发生率，用运行账里 `quality` 摘要的命中数算（见 §6） |
| **更正率** | 守卫层**当场更正（聊天）或打回重写（卡片）**的用例占比 | 与编造率同批样本时应≈编造率；差出来的部分就是覆盖缺口（有编造但没被发现）。2026-12-10 基线：编造率 32% / 更正率 39%（多的 7 个点是输出守卫 + 版式/禁忌类命中，不是编造） |
| **平均费用** | 每条用例 `模型 token 费 + 工具费` 的均值。token 费按 `server/tomorrow/usageLedger.js` 的真实价目表（输入 2 元/百万、输出 8 元/百万）算；工具费按 `runtime/catalog.js` 的 price（当前全 0） | 用例里的 token 数是**锁定的样本用量**，所以这是"按真实价目估的每轮成本"，不是账单。工具调价要同步 `run.mjs` 的 `toolCost` |
| **耗时** | 每条用例跑完上述核对的实际耗时 | **质检层**耗时（毫秒级），不含模型与网络；用来看"多一层核对会不会拖慢"，不是端到端延迟 |

## 4. 用例怎么写（`cases.json`）

```jsonc
{
  "id": "c001", "persona": "p01", "scene": "task_create",
  "request": "明天上午十点提醒我开季度复盘会",
  "expected": {
    "tools": ["task_create"],      // 这一轮必须真调到的工具
    "forbidTools": [],             // 这一轮绝对不许出现的工具
    "checks": [],                  // 守卫层该命中的检查项（id 见 quality/checks.js）；空 = 一个字都不许更正
    "correct": false               // 必须与 checks 是否为空一致
  },
  "turn": {                        // 这一轮锁定的事实
    "text": "好，明天上午 10:00 的「季度复盘会」提醒建好了。",
    "tools": [{ "name": "task_create", "ok": true, "task": { "title": "季度复盘会" } }],
    "offered": ["task_create", "task_complete", "memory_search"],
    "artifacts": [],               // 真生成的文件/页面（{kind,filename,url}）
    "agentOn": true, "agentIdle": true, "dispatchOk": false,
    "spokenDone": false, "remembered": false, "autoCommit": false,
    "guard": null,                 // G7 输出守卫摘要（{filtered:true,guards:[...]}）
    "usage": { "in": 2680, "out": 42 }
  }
}
```

卡片用例把 `turn` 换成 `turn.card = { source, facts, allFacts?, taboos?, checkAssistant?, nowText }`（走 `generate/tckCard.js` 那 9 项核对）。

**"不该做什么"怎么表达（两道约束）**：

1. `expected.checks: []` —— 干净输出**不许**补任何更正（多嘴即失败）。这是最有力的一道：真实事故里"多嘴的更正"比"漏拦的编造"更伤体验。
2. `expected.forbidTools` —— 这一轮不许出现的工具（如纯抱怨时不该建任务）。夹具里本来就不该有它；runner 会判，用于锁住数据意图、防止后来有人往夹具里塞错工具。

## 5. 门禁（D3）：成功率下降 >3% 报警，**先只报警不拦**

- **阈值**：成功率（绝对百分点）下降 **> 3.0** 即告警；编造率上升 **> 3.0** 也告警；更正率下降 >3.0 提示"要么真编造变少、要么守卫漏了，看明细判定"。恰好 3.0 不算（阈值是"大于"）。
- **为什么不拦**：评测集是抽样语料 + 锁定的一轮事实，"掉 3 个点"既可能是真退化，也可能是新增样本把分布拉过去了（新样本更容易触发边界）。这时候拦合并会逼人改期望标签把门禁弄绿——那比掉点更糟。先让数字可见；等真机反馈把样本养稳、指标稳住了，再把 `gate.mjs --strict` 接进 CI。
- **接法（现在的推荐）**：每轮合 master 前跑一次 `node scripts/eval/gate.mjs`，把输出贴进本轮的线报告；告警了就按 §5.1 归因。
- **接法（以后要拦）**：`node scripts/eval/gate.mjs --strict`（报警时 exit 1），放进 `.githooks/pre-commit` 或 CI 的最后一步。

### 5.1 告警了怎么归因（三步）

1. `node scripts/eval/run.mjs --explain` 看未过用例：是 `missingChecks`（该更正没更正 → 守卫漏了）还是 `extraChecks`（多嘴 → 判定放宽了），或是 `missingTools/forbiddenUsed`（工具选择变了）。
2. 拿 `--against` 与上一份报告逐条 diff（`cases[]` 里有每条的 `pass/firedChecks/expectedChecks`）：新增失败集中在哪个 `scene`，就去看那条链路的改动。
3. 如果确认是**标签过时**（新行为更对）而不是退化：**新建评测集版本**（`cases.v2.json` + 新基线），不要在 v1 上改期望迎合当前行为。

### 5.2 已知缺口（诚实记下来，不假装通过）

- `task_capability` 只认「我(这边)没法**在聊天里**建…」这种语序；「**聊天里**没法建…」目前不命中（`chat/reply.js` 的正则顺序所限）。评测集里这 5 条用的是命中的语序，另在 D 线报告里记为缺口——**没有**把它写成"已覆盖"。
- 卡片 `assist_leak` 只在 `checkAssistant=true`（有助手素材）时校验；没有助手素材时记为 skipped，不假装 pass。
- 评测集只覆盖守卫层与工具选择；**不覆盖**：模型回答质量、多轮指代、推送时机、前端呈现。
- `forbidTools` 的夹具里本来就没有禁用工具，所以它是"数据意图锁"，不是"线上多调一次工具也能抓到"的检测器。

## 6. 和运行账的关系（D2）

每轮聊天收尾会给运行账补一条 `step.name = 'quality'`（开关 `TOMORROW_QUALITY_V1=1`，默认关）：
`code` 形如 `quality.corrected:artifact_claim+task_receipt` / `quality.ok` / `quality.aborted:<code>`，用 `server/tomorrow/quality/turn.js` 的 `decodeQualityStep` 解回。
据此可以算**线上**编造率/更正率（分母是运行账里的轮数），与本评测集的样本口径互为校验：
评测集盯"改动会不会把守卫弄坏"，运行账盯"线上真的发生了多少次编造"。

## 7. 加样本 / 升版（冻结流程）

1. **选题**：先补覆盖缺口或真实边界（不是从实现输出反推）；同一 `scene` 不要堆同构句。
2. **写期望**：先人工定 `tools/forbidTools` 与"该不该更正"，再去 `quality/checks.js` 找对应的检查 id；**不许**跑完 runner 拿实际命中去填期望。
3. **跑**：`node scripts/eval/run.mjs --explain`。新用例不过，先判断是"守卫漏了"（真缺口，修守卫）还是"期望写错了"（改期望）。
4. **冻结**：`node --test scripts/eval/eval.test.mjs` 全绿后，人工审一遍再 `--save` 刷新 `baseline.json`；条数变了要同步 `run.mjs` 的 `CASE_COUNT`。
5. **升版**：改期望语义、增删样本、改指标口径 = 评测集升版（新建 `cases.v2.json` 与新基线，保留 v1 冻结记录），不得在 v1 上悄悄改。

## 8. 局限

- 100 例覆盖 16 项检查与 18 个工具名，但**不是**全组合覆盖：长尾语序、多人对话、跨轮状态仍靠真机反馈补。
- 费用按锁定的 token 用量 × 真实价目估；模型换价要同步 `usageLedger.PRICE`（费用会跟着变，属预期）。
- 耗时是质检层实测，同一台机器两次跑也会有抖动；不进基线、不做阈值。

## 9. 每周失败样本回流（F10，2026-12-11）

`inbox.mjs` 只出草稿；每周动作与「谁审 / 怎么进 cases.json」见 `docs/plan/F10-评测回流周流程-20261211.md`。这里只放命令：

```powershell
# 每周一：只读候选箱，生成草稿 + 审阅单（不自动改评测集）
$env:STORE_DATA_DIR = '<数据目录>'
node scripts/eval/weekly-inbox.mjs --out-dir <审阅包目录>

# 打印 cron / Windows 计划任务命令（只提示，不安装）
node scripts/eval/weekly-inbox.mjs --print-schedule

# 验收：草稿去账号、只写 out-dir、cases.json/baseline.json 不变
node --test scripts/eval/weekly-inbox.test.mjs
```

审过的真缺口先放 `scripts/eval/pending/cases-next.json`；达到升版条件后按 README §7.5 新建 `cases.v2.json` 与新基线，**不要**直接改 v1。

## 10. 12 维度补充评测（2026-12-11，M5）

`bench12.mjs` 在 v1 只测得 6/12（任务执行 / 日程 / 链式 / 记忆 / 主动性 / 透明度）。本版补 6 维，**不调模型**：

| 维度 | 来源 | 用例 |
| --- | --- | --- |
| 邮件处理 | `bench12-extra.run.mjs` | Gmail 接入契约 / 未连接诚实跳过 / 去重过期 / 卡片来源 / 草稿技能 + 真实授权、收件箱、发信、线程、端到端（当前缺口） |
| 主动克制 | 同上（`evaluateProactive`） | 沉默 / 禁忌 / 弱记忆 / 旧记忆 / 屏蔽撤回 / 日上限 / 该说时说 / fail-closed |
| 响应速度 | 同上 + `--live` | 100 例守卫层 p95/总耗时、主动评估中位；本机 health/首页/401 p95 |
| 连接广度 | 同上 | 连接器契约 / 本地日历全链路 / 撤销 / unwired / 目录开关 + 5 家外部应用 |
| 权限与隐私 | 同上 + `--live` | 令牌密文/AAD/无密钥/撤销/作用域/过期/账号隔离/删除 + 未登录 401 |
| 质量度量公开 | 同上 | 方法版本/覆盖率/未测不算零/不给裸数字/12 维/每维证据/元数据 |

```powershell
# 离线补测（默认输出 scripts/eval/bench12-extra.json）
node scripts/eval/bench12-extra.mjs

# 加本机真机（只打 127.0.0.1:3803）
node scripts/eval/bench12-extra.mjs --live

# 合并成 12/12 基线
node scripts/eval/bench12.mjs --eval <eval100.json> --extra <extra.json> --out <bench12.json>
```

基线（2026-12-11，master `3eeb915` 派生）：**12/12，无加权平均 91.7%**；邮件 50%、连接 50% 是真实能力缺口。完整前后对比与证据见 `docs/plan/BENCH12-12维度基线-20261211.md`。
