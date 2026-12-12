# 创造模式：对齐 Today 能力清单（2026-12-09，DSH）

> 用途：之后用「创造模式 + superagent」开发时，按这份清单逐项对齐 Today 能力。
> 依据：`C:/todaycap/today-feat-功能清单.md`（593 行，Today 1.28.0 真实 Web 编译产物 128 路由/38 个 .tckb 包实测）+ `today-feat-可视化专项.md`（493 行）+ 我们现状盘点。
> 原则：**对齐能力，不照抄界面/不堆叠功能**；每项给"我们现状/要创造什么/及格线/工作量"。

## 一、对齐原则

```
1. 只对齐【能力】（用户能感知到的功能），不照抄 Today 的界面/命名/素材
2. 已有能力不重做（我们很多比 Today 强：记忆/图谱/任务/卡片/推送/导出）
3. 缺的按"用户价值×演示/内测需要"排序
4. 每项有及格线（Today 有 → 我们做到"能用"）
5. 工具属性优先（模型能自主调用——这是 Today 的核心差异）
```

## 二、Today 能力域 × 我们现状 × 创造任务

| # | 域 | Today 有什么 | 我们现状 | 要创造什么 | 优先级 |
|---|---|---|---|---|---|
| 1 | **今日页/简报** | Briefs/Batches/Widgets/卡片 | ✅ 今天页+TCK 卡+简报（briefs） | 对齐 widget 形态（可选） | P2 |
| 2 | **聊天** | 工具调用/长按菜单/灵感入口 | ✅ 聊天/SSE/QA 卡/计划/任务工具（6-7 个） | **工具属性补齐（重点）** | **P1** |
| 3 | **记忆** | 画像/动态/日记/文件读进 | ✅ 记忆直写/画像/图谱/日记/文件（已超） | 对齐 Today 的"记忆已更新"回执（已有） | — |
| 4 | **健康** | 量化最重（心率/指标/图表契约） | ❌ 无 | 健康域（可选——内测后） | P3 |
| 5 | **任务/例程** | 任务/例程/Ongoing | ✅ 任务 8 态逻辑/例程（routines） | Ongoing（进行中）入口 | P2 |
| 6 | **日历** | 日历（读/建/避冲突） | 🟡 calendar 接口（1 源） | **日历工具化**（模型能读/建日程） | **P1** |
| 7 | **日记/关系** | Diaries/Rapport | ✅ 日记（cc 刚做）/关系页 | 关系度页（rapport） | P2 |
| 8 | **灵感** | Ideas（灵感面板/引导问卷） | 🟡 有 idea 相关接口 | 灵感入口（对话空态建议） | P2 |
| 9 | **Feed/卡片流** | Feed/Batches | 🟡 feed 接口 | 卡片流页 | P2 |
| 10 | **浏览器** | Browser/BrowserViewer/Vault（Agent 打开网页） | ❌ 无 | **浏览器 Agent 工具**（重） | P2 |
| 11 | **连接器/技能** | Connectors（telegram/dingtalk/devices）/Skills | 🟡 skills 接口 | **技能清单工具**（模型能装/用技能） | **P1** |
| 12 | **设置** | 多分组设置 | ✅ 设置页 | 收敛到"我的" | — |
| 13 | **语音/录音/通话** | 语音/录音笔记/通话 | ✅ 语音（ASR/TTS）/录音笔记接口 | 通话（可选） | P3 |
| 14 | **文件预览/产物/分享** | **9 渲染器**（markdown/latex/pdf/epub/pptx/xlsx/media/html）+ artifact-preview + 分享 | 🟡 documents 4 格式 + htmlVisual + 受控产物 | **文件预览 9 渲染器对齐 + artifact-preview** | **P1** |
| 15 | **推送/提醒** | 推送/提醒/时机 | ✅ 推送/提醒/时机反馈 | 页面内主动推送（已有） | — |
| 16 | **认证** | OAuth/组织 | ✅ authn（已够） | — | — |
| 17 | **引导** | 引导/下载 | 🟡 首次引导（cc 在做） | 对齐 | P1（cc 做） |
| 18 | **内部/法务** | 内部工具/法务 | ❌ | 不做 | — |

## 三、重点创造任务（创造模式要造的）

### A. 工具属性补齐（P1，最重要——Today 的核心差异）

**我们现状**：模型可调用工具只有 6-7 个（ask_user/plan/task/agent_task_*）
**Today**：浏览器 Agent/连接器/技能/日历/健康/web 搜索/feed

**要创造的 6 个工具**（按价值/工作量）：
| # | 工具 | 做什么 | 接什么后端 | 工作量 |
|---|---|---|---|---|
| A1 | **web 搜索/抓取** | 模型能"帮我查一下…"→搜索+抓取+摘要（SSRF 防护/编码归一化） | 新（web-fetch 基础） | 2-3 天 |
| A2 | **日历工具** | 读日程/建日程/避冲突（"明天下午 3 点提醒我开会"） | /api/tomorrow/calendar | 2 天 |
| A3 | **技能清单工具** | 模型能"你能帮我做什么"→技能列表/装技能 | /api/tomorrow/skills | 1-2 天 |
| A4 | **文件工具** | 上传→记忆→"总结这份文件"（已有后端，工具化） | /api/tomorrow/documents | 1-2 天 |
| A5 | **浏览器 Agent** | 打开网页操作（Today Browser Agent） | 新（重） | 1-2 周 |
| A6 | **连接器** | telegram/dingtalk/devices（外部） | 新（重） | 2 周+ |

### B. 可视化网页生成（P1——用户说"最起码及格"）

**我们现状（已及格甚至超 Today）**：
- ✅ `generate_visual_page`（Markdown→可视化 H5 页面——已上线+实测样本）
- ✅ 9 族图表（line/bar/donut/gauge/stacked/gantt/sparkline/route/dots schema+渲染器）
- ✅ documents 4 格式（docx/xlsx/pptx/pdf）
- ❌ **差一根接骨**：generate_visual_page 的 parameters 没有 charts 字段（页面生成器画不出图表）
- ❌ **kind=html 沙箱 iframe**（Today 有：srcDoc+allow-scripts）
- ❌ **/artifact-preview**（Today 的词：从 hash 取产物打开）
- ❌ **9 渲染器齐全**（Today：markdown/latex/pdf/epub/pptx/xlsx/media/html——我们 4 格式+html）

**要创造**（按优先级）：
| # | 任务 | 做法 | 工作量 |
|---|---|---|---|
| B1 | **generate_visual_page 加 charts** | 复用 schemaV2 的 chart schema + card-v2-renderer 渲染 | 2-4 小时 |
| B2 | **kind=html 沙箱 iframe** | 产物渲染器 + CSP（allow-scripts/sandbox） | 1-2 天 |
| B3 | **artifact-preview** | 产物打开页（hash 取 {title,filename} → 渲染） | 1 天 |
| B4 | **9 渲染器补齐** | markdown（有）/pdf（有生成，预览？）/epub/媒体——补预览 | 2-3 天 |

### C. tckb 卡片包生态（P2，可选）

**Today**：38 个真实 .tckb（可执行 React 卡片包——每卡自己的 bundle/manifest v3/widget.mjs）
**我们**：TCK 卡（.tckb 包+host.mjs Shadow DOM——形态类似但生态不同）
**要创造**：对齐 tckb 生态（可选——内测后）

### D. 其他域补缺（P2/P3）

```
· 健康域（P3——量化最重/工作量大）
· Ongoing（进行中）入口（P2）
· rapport 关系度页（P2）
· 灵感入口（P2）
· Feed 卡片流页（P2）
· 通话（P3）
```

## 四、创造模式编排（superagent 分工建议）

```
第 1 批（工具属性，1-2 周）：
  Agent A1：web 搜索/抓取工具（SSRF/编码/归一化/测评）
  Agent A2：日历工具（读/建/避冲突）
  Agent A3：技能清单工具
  Agent A4：文件工具（已有后端工具化）
  Agent E：工具注册+SSE 透出+预算+测评（横切收口）
第 2 批（可视化，3-5 天）：
  Agent B1：generate_visual_page 加 charts
  Agent B2：kind=html 沙箱 iframe
  Agent B3：artifact-preview
第 3 批（其他域，内测后）：
  健康/Ongoing/rapport/灵感/Feed/浏览器 Agent/连接器
→ 每批：独立 worktree+分支+测评+全量 p5 → 合并收口
```

## 五、优先级总表

```
P0（明天演示前）：不动（演示用现有能力——H5 为主）
P1（内测期 2-4 周）：工具属性 A1-A4 + 可视化 B1-B3 + 文件预览
P2（内测后）：浏览器 Agent/连接器/Feed/灵感/Ongoing/rapport/tckb 生态
P3（上线前）：健康/通话/完整 9 渲染器
不做：认证/组织/法务/内部工具
```

## 六、验收标准（每项能力）

```
· 工具：模型能自主调用（对话里说"帮我查/建日程/装技能"→真执行→结果回执）
· 可视化：对话里说"做个带图表的可视化报告"→生成 H5 页面（KPI+图表）→链接可打开
· 文件预览：上传文件→能预览（markdown/pdf/xlsx…）
· 全部：走 p5 门禁+真机+不破坏现有链路
```
