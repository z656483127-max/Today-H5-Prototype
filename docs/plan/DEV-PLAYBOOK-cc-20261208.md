# cc 开发经验手册（交接 DSH，2026-12-08）

> 配合 `HANDOFF-DSH-FULL-20261208.md` 看：那份讲「做什么」，这份讲「怎么做」——方法、套路、踩过的坑、趁手的工具（脚本 / Claude Code 的 skill、子代理、MCP）。

## 1. 方法论：先测评、再上线、再交叉验证

1. **先摸清缺在哪，再动手**。B0 就是例子：按计划本该上图谱救召回，逐题归因后发现基准里没有图谱能救的题——但顺手查代码发现「图谱从没被自动写过」才是真缺口。**动手前先跑基线 + 逐条看失败样本**，比读设计文档可靠。
2. **测评先于开关**。每个新能力：①写测评（正例 + 负例 + 基线对照）②真模型跑 `--k=2`（模型有随机性，k=1 不算数）③过关才把开关默认值/部署清单改成开。默认关上线，线上影子一周再切。
3. **一定要有负例和基线**。派活测评里「不该派的」6 题、关系抽取里「明星/泛称/假设/别人家亲戚」、主动开口里「深夜/他说过别打扰」——**模型最常错在不该做的时候做了**。基线（规则版 / 无新功能）给出「比现状好多少」，比如影子 18/18 vs 规则 5/9、1 跳 4/4 vs 0/4。
4. **测评走线上同一份代码路径**。直接 import 线上的 `prepareReply` / `maintenancePrompt` / `roleComplete`，不要在测评里另抄一份提示词——否则测的不是线上。
5. **交叉验证清单**（每做完一块过一遍，图谱这轮就是这么抓到 6 个问题的）：
   - 成本：闸门/触发在真实流量（干草堆 1500 句）上放行率多少？空闲用户会不会白调模型？
   - 合并：塞进同一次调用后，原任务还对吗（检索注 38/38、过时 9/9）？
   - 质量：一个人/一个主题条目很多时，排序和截断会不会挤掉真正相关的？
   - 叫法/边界：用户换个说法（我妈 vs 妈妈）还命中吗？单字会不会误连？
   - 误连：旧数据（手动建的节点）会被新逻辑误用吗？
   - 数据权利：新数据进**导出**和**注销清除**了吗？
   - 展示：页面/卡片能看懂吗？
   - 开关组合：回退开关打开时新功能怎么表现？
6. **复盘已完成的**：做完一批回头看一遍，常能抓到「当时测评覆盖不到」的问题（gbk 乱码、影子每 5 分钟每人一调）。

## 2. 写代码的套路（本仓库）

- **分层**：shared-contract（纯函数零依赖）→ L1 能力 → L2 判断 → L3 存储/读模型 → L4 应用 → L5 路由；**跨两层以上的 import 禁止**。L5 要用 L3 的东西，找/加一个 L4 门面（例：导出用 `application/relations` 而不是直接 import `relationGraph`）。
- **纯函数与 IO 分开**：提示词、解析、闸门、排序都放纯函数模块（好测、可在测评里复用），模型调用和写盘放编排层。
- **模型输出一律当不可信**：解析时白名单字段、截长度、去重、只认清单内编号（`parseRelations` / `parseOutdated` / `sanitizeResult`）。
- **能合并就不新增调用**：关系抽取挂在记忆维护那一次调用里；只有闸门放行才加任务。
- **后台作业一律走 `runJob`**（车道、并发、超时、预算闸、审计都在内核里），新作业登记 `kernel/jobs.js`，调用方登记 `kernel.test.mjs` 的 `MODEL_CALLERS`。
- **登记清单**（漏一个门禁就红）：新文件 → `fiveLayers.mjs` additions + `layer-review.json`；新开关 → `docs/env-registry.json`（**按名字排序**，flag 必带 default）；新测试 → `package.json p5TestFiles` + `node scripts/update-p5-manifest.cjs N`；新 JSON 域 → 注销清除（ownerPurge / admin）+ 导出；新 API → middleware `SCOPED_APIS`。
- **`public/tomorrow.html` 卡死 13634 行**：新前端逻辑放独立 js（例 `tomorrow-agent-tasks.js`），html 只加一个 script 标签、复用现有行。

## 3. 踩过的坑（别再踩）

| 坑 | 现象 | 办法 |
|---|---|---|
| 用 python 做字符串替换时 old 为空 | 文件被重复写到 2MB | 替换前 `assert old in s`；改大段用编辑工具 |
| 搜索结果 URL 带 `#1` | 真来源被当编造删掉 | URL 归一化（去 fragment/协议/尾斜杠、host 小写）后再比对 |
| 网页一律 utf-8 解码 | gbk 站乱码 | 按响应头 / `<meta charset>` 解码（Node 自带 gbk） |
| 测评判分对空格敏感 | 「2015 年 5 月」判错 | 去空白再比 |
| Windows 上 `import(绝对路径)` | ERR_UNSUPPORTED_ESM_URL_SCHEME | 一律 `pathToFileURL(...).href` |
| 改了代码 layer-review 行号漂移 | archtest「stale evidence」 | `node scripts/dev/fix-layer-evidence.mjs`；evidence 那行本身改了要手工换 |
| evidence 用注释行 | 也算 stale | evidence 选一行稳定的**代码**（如 `const MAX_X = 5;`） |
| env-registry 新条目放错位置 | 「名字唯一有序」失败 | 按字典序插（注意 `_` 排在大写字母后） |
| 提示词把「称呼」当名字 | 「同事」「老同学」被记成人 | 负例里专门放泛称；提示词写明「无名泛称不记」 |
| 规则闸门「X总」 | 「我总是…」误触发 | 限定常见姓氏 + 称谓 |
| 每个定时巡检都调模型 | 空闲用户白烧额度 | 无信号跳过 + 输入不变不重判 |
| 把「测试全过」报成「门禁全绿」 | run-p5 其实 exit 1（cc 12-08 犯过，DSH 抓到） | **看退出码**：`npm run test:p5; echo $?`，非 0 就是红，不管 pass 多少 |
| 清单用例数按「通过数」记 | Windows 跳 POSIX-only、Linux 跳 Windows-only，通过数两边不同，一边定稿另一边恒红 | manifest.cases 记**用例总数**（TAP `# tests`），两平台的 skip 文件都进 allowedSkipFiles（cc 12-09） |
| 合并残留冲突标记（12-08 实际事故） | sync-demo.ps1 标记进 HEAD → PowerShell 15 语法错误；package.json 冲突尾巴 → JSON 不合法 | 合完先跑 `node scripts/ops/repo-syntax-check.mjs`：全仓 `*.json` 逐个 parse + 冲突标记扫描 + `*.ps1` 走 PowerShell Parser（p5 内 `scripts/ops/repo-syntax.test.mjs` 同一门；pre-commit 第一道，秒级） |
| 门只在一个平台验过 | 12-08~09 连续三次：Windows 定 cases 在 Linux 红、Node 22 JUnit 无 file 属性 skip 归属红、ps1 门在无 PowerShell 平台断言 checked≥1 红 | 新门禁/新断言写完，Windows 和云端 Linux 各跑一次 `npm run test:p5; echo $?`；平台相关分支写成「可用才断言」而不是先断言再判可用 |

## 4. 趁手的脚本（已进仓库 `scripts/dev/`）

- `node scripts/dev/one-test.cjs <file.test.mjs> [--full]`（已固定 TAP 输出，Node 24 也打印汇总，DSH I-09 指正）：单跑测试，环境与 p5 门禁一致，只打印汇总和失败行。改一处先跑相关测试，最后再跑全量 `npm run test:p5`。
- `node scripts/dev/fix-layer-evidence.mjs`：修 layer-review 行号漂移。
- `node scripts/dev/ui-shot.mjs <路径...> [--dark] [--only=phone|desktop] [--full] [--out=目录]`：同一页手机（390×844）/桌面 × 浅/深色各截一张，顺带收控制台报错和失败请求（report.json）；自动拿演示会话、跳过初次引导。前端重写时新旧并排看、改完自查都用它（要先起本地服务，见下）。
- 四道门禁一条龙：
  ```bash
  # 合并后先跑语法快检（秒级；pre-commit 第一道，p5 内同测试）：冲突标记/JSON 不合法/ps1 语法错误当场红
  node scripts/ops/repo-syntax-check.mjs
  npm run test:p5 && node --test server/tomorrow/archtest/*.test.mjs && node server/tomorrow/archtest/fiveLayers.mjs --target && node scripts/p5-isolation-check.mjs && node scripts/tck-scenarios.mjs
  ```
- 本地端到端（真页面、演示会话）：`P5_SESSION_SECRET=<随机> STORE_DATA_DIR=<临时目录> TOMORROW_DEMO_SESSION=1 PORT=3530 node server.js`，再 `POST /api/tomorrow/session` 拿 token、带 `x-p5-session` 头调接口；截图用 Playwright：**只有 Claude Code 云端环境预装**（`require('playwright')` 直接用）；本仓库 package.json 不含它，Windows 本机要自己装或用 Edge/Chrome 手工验（DSH I-10 指正）。
- 测评脚本都在 `evals/agents/`、`evals/memory/`，头部注释写了用法；离线召回 `evals/memory/recall-offline.mjs [--gloss=…] [--embed=…] --v` 不花钱，改检索先跑它。
- 提交前 `rm -f data/loop-heartbeats.json`（运行时心跳文件，别提交）。

## 5. Claude Code 里的手段（skill / 子代理 / MCP）

**内置工具用法**
- 找代码用 Grep/Glob（比 bash grep 快、结果可点），读文件指定行段；改代码用 Edit（精确替换，失败会报错，不会悄悄写坏）。
- 多个互不依赖的查询**放同一轮并发**（例如同时 grep 三处调用方）。
- 长任务（全量 p5、真模型测评）用后台运行或加 timeout，别干等。

**Skill（斜杠命令）**——这个仓库里实用的：
- `/code-review`：提交前审一遍当前 diff 找 bug（可指定强度 low/medium/high）；`--fix` 直接改。
- `/simplify`：做完功能后清理重复、简化写法。
- `/security-review`：动到鉴权、导出、联网抓取（web-fetch 的 SSRF 防护）时跑一次。
- `/run`：把应用跑起来看真效果（截图/点页面）。
- `engineering:debug`（复现 → 隔离 → 定位 → 修）、`engineering:testing-strategy`（设计测评/测试集）、`engineering:architecture`（写 ADR：比如 C1 存储选型）、`engineering:deploy-checklist`（开关上线前过清单）、`engineering:tech-debt`（盘点技术债）。
- `anthropic-skills:deep-research`：需要大范围调研（比如向量库/图谱方案对比）时用。
- `anthropic-skills:xlsx`：C0 存储盘点要出表时用。

**子代理（Agent）**
- `Explore`：大范围找「这个能力在哪些文件里」，只要结论不要整屏文件时用（不占主上下文）。
- `Plan` / `feature-dev:code-architect`：大功能动手前出实施方案（例：C1 存储端口）。
- `feature-dev:code-reviewer`：独立视角审代码，适合交叉验证。
- 原则：小事自己做，子代理是给「要扫很多文件」或「要独立第二意见」的。

**MCP（远程环境 / 外部服务）**
- 云端会话里需要 API key（如 DashScope）时，用环境的「请求凭据」走安全表单，**不要把 key 写进环境变量、脚本或聊天**；DeepSeek 在沙箱里走代理占位 `DEEPSEEK_API_KEY=sk-proxy-injected`。
- 网络被代理拦截（403 no rule allows host）是环境网络策略，需要在环境设置里加允许的域名，不是代码问题。
- 需要定时回来看结果（例如影子跑一周）可以用「稍后提醒 / 定时任务」，别在会话里轮询。
- 产出给人看的报告/表格可发布成 artifact 页面分享链接。

## 6. 协作约定（cc ↔ DSH）
- 每次更新：自己分支 → 合最新 master → 四道门禁 → 推分支 + 合回 master；不开 PR。
- 合并冲突常见在 `scripts/p5-manifest.json`、`layer-review.json`、`env-registry.json`：合完**重新跑门禁**，manifest 以实测 pass 数为准。
- 文档同步：做完一项就回填 `ENGINEERING-LIST` 状态列 + 交接文档，对方回来第一眼能看到。
- 汇报：中文、写清「测了什么、结果、还剩什么」，末尾大白话总结。

## 7. 从旧协作分支（gpt/* muse/*，12-04~05）提炼的经验
> 这 18 个分支的内容早已整体进 master（代码文件 master 全有且更新，文档全在），2026-12-08 打归档标签 `archive/<原分支名>` 后删除。以下是它们修复记录里值得记住的：
- **合并会把新版冲回旧版**：卡片渲染器曾因远端分支被旧提交覆盖、merge 拿到旧内容（「恢复 P1-4/5/6 渲染器内容」）。合并后对关键文件 diff 一眼新旧，别只看冲突标记。
- **冲突尾巴**：package.json 两次残留冲突标记导致 JSON 不合法；sync-demo.ps1 的冲突标记曾直接进 HEAD（PowerShell 解析 15 语法错误）。合完先跑 `node scripts/ops/repo-syntax-check.mjs`（全仓 *.json parse + 冲突标记 + ps1 Parser；p5 内同测试、pre-commit 第一道）再推。
- **跨层边靠「归层」消除**：collector/h5Sources 归 L4，让路由合法调用，不要为绕门禁硬拆。
- **去重身份要带时间维度**：同值不同日的采样被去重吞掉；`occurredAt`（内容时间）与 `recordedAt`（记录时间）分开。
- **写口一律 CAS + 返回快照**：偏好/资料/删除都改成带版本号的条件写，删除返回快照可撤回；「关态零变化」要有测试。
- **两套入口要逐字一致**：3803 部署入口漏了 manage.recover 轮询——同一逻辑两个入口（server.js / 部署入口）改一处必须同步另一处。
- **诚实计数**：五源计数里没有的来源报 0，不拿设备数虚增。
- **契约保守映射**：拿不准的取值映射到 unknown 待核，阈值未配置就不启用，不默认猜。
- **离线评估与生产裁决隔离**：特征层评估底座加固但「不接生产裁决」——测评工具不能顺手改线上行为。
- **评审打回流程**（docs/muse 协作模式）：生命周期 7 步、审核 4 条、打回机制——多人协作时交付物要带证据（delivery 记录）再合。
