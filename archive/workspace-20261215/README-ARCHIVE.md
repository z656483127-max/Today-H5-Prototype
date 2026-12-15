# 工作台归档（workspace-freeze-20261215）

> B0 · Sprint 1 · 2026-12-15

## 冻结点

| 项 | 值 |
| --- | --- |
| 冻结日期 | 2026-12-15（本机 UTC-8；Asia/Shanghai 为 2026-12-16 00:33；tag 按计划命名 20261215） |
| 冻结 HEAD | `91af50f7`（`91af50f75f7436679a1b7268815f0762531ca02c`，master） |
| Git tag | `workspace-freeze-20261215`（指向 `91af50f7`，仅本地创建，未推送） |
| 原路径 | `app/tomorrow/workspace/`（Next App Router 路由 `/tomorrow/workspace`） |
| 归档路径 | `archive/workspace-20261215/`（不在 `app/` 路由树内，不会被 Next 构建为页面） |
| 旧地址行为 | `app/tomorrow/workspace/route.js` 仅保留 `GET` → `302 /tomorrow.html`，旧书签不再 404 |
| 活跃入口 | 经典版 `/tomorrow.html`（工作台已从产品入口/活跃代码移除） |

## 为什么归档

产品决定只保留经典版；工作台（React）冻结、不再作为产品版本维护，也不再进入构建产物体积/首屏预算。
原目录整目录 `git mv` 到本归档目录，代码保留以便后续按需 backport（不是删除）。

## 归档内容

- 归档文件：61 个（`app/tomorrow/workspace/**` 全部文件，含 `page.jsx`、组件、hooks、CSS、`metrics.ts`/`stream.ts`、`api.js`）。
- 本说明文件 `README-ARCHIVE.md` 为归档时新增。
- **未归档、仍保留在活跃代码中的共享依赖**（恢复工作台时需要它们存在）：
  - `components/tomorrow/design/**`（Button/Card/Modal/Select/Tabs/Toast/DialogProvider 等）
  - `lib/contracts/messageReactions.cjs`
  - `public/assets/**`、`public/js/**` 等静态资源
  - 后端 `/api/tomorrow/**` 接口（未改动）
- 原 `app/tomorrow/workspace/route.js` 是归档后新建的重定向路由，不属于归档代码。

## 恢复方法

### 方案 A：从 tag 精确恢复（推荐）

```powershell
cd D:\todaycap\wt-muse2
# 1) 清掉当前旧地址重定向与归档目录
git rm app/tomorrow/workspace/route.js
git rm -r archive/workspace-20261215
# 2) 从冻结点恢复原工作台（含被移走的全部文件）
git checkout workspace-freeze-20261215 -- app/tomorrow/workspace
# 3) 恢复被 B0 改动的配套配置（见下节「配套改动」）
git checkout workspace-freeze-20261215 -- tsconfig.json scripts/frontend-guard.mjs
# 4) 按需恢复工作台 e2e（B0 追加已归档到 archive/workspace-20261215/e2e/）
#    把归档 e2e 下的 25 个 *.cjs 移回 e2e/（README-ARCHIVE.md 可保留或删除）
#    改回 local.json 与 metrics.ts/stream.ts 入口路径（见归档 e2e 的 README-ARCHIVE.md）
# 5) 按需恢复入口链接/历史文档，重新 next build 并验证 /tomorrow/workspace
```

### 方案 B：原地移回

```powershell
git rm app/tomorrow/workspace/route.js
git mv archive/workspace-20261215 app/tomorrow/workspace
# 删除 archive 内的 README-ARCHIVE.md（如不希望它进入工作台源码）
# 恢复 tsconfig.json / scripts/frontend-guard.mjs（见下）
```

恢复后需要重新 `next build`（工作台是 Next 路由）；`e2e/` 中指向 `/tomorrow/workspace` 的用例与 `e2e/monitor.spec.cjs`、`e2e/quality.spec.cjs` 中对 `app/tomorrow/workspace/{metrics,stream}.ts` 的引用也需一并恢复/更新（B0 追加已把这些用例归档到 `archive/workspace-20261215/e2e/` 并改好归档路径，恢复时移回并改回即可）。

### B0 配套改动（归档时同步修改）

- `app/tomorrow/workspace/route.js`：新增 `GET` 302 → `/tomorrow.html`。
- `tsconfig.json`：移除 `app/tomorrow/workspace/**/*.ts`、`**/*.tsx` 两条悬空 include（恢复时加回）。
- `scripts/frontend-guard.mjs`：扫描路径从 `app/tomorrow/workspace/` 改为 `archive/workspace-20261215/`，并跳过 `archive/workspace-20261215/e2e/`（归档 e2e 不属于产品源码/活跃 e2e 扫描范围），避免 `npm run lint:frontend` 因目录不存在崩溃（恢复时改回）。
- `e2e/`（B0 追加）：23 个工作台 spec + 2 个 helper（`dialogs.cjs`、`p0-open.cjs`）移到 `archive/workspace-20261215/e2e/`；保留 `tomorrow.spec.cjs`（经典版）、`system.spec.cjs`（共享设计系统）、`local-model.cjs`；`e2e/README.md` 已改写说明冻结。归档 e2e 的 `local.json` 引用改为 `../../../e2e/local.json`，`monitor/quality` 的 esbuild 入口改为归档的 `../metrics.ts`、`../stream.ts`。
- `docs/**` 中的 `/tomorrow/workspace` 为历史文档留痕，未在 B0 改动（见下「遗留事项」）。

## 工作台独有/增强 features（后续 backport 备选）

> 下表为工作台侧实现的功能点，按「组件/文件」归档，供后续评估是否迁回经典版。
> 经典版已具备的能力（对话、今日、任务、记忆、我的、导出等）不重复列出；backport 前请对照 `public/js/**` 与 `public/tomorrow.html` 现状。

| # | Feature | 归档文件 | 说明 / backport 价值 |
| --- | --- | --- | --- |
| 1 | 工作台壳与六 tab 导航 | `page.jsx`、`Navigation.jsx`、`Extras.jsx`、`MenuButton.jsx`、`Avatar.jsx`、`navigation.css`、`workspace.css` | 对话/明天/任务/记忆/我的 + 二级页（文档、搜索、活动、点子、资源库、全景、守护）；桌面侧栏 + 移动底栏；`?tab=` 同步；页面级 `dynamic()` 按需加载；`Monitor`/`Boundary` 错误边界 |
| 2 | Planner（日程/习惯/目标/项目/复盘统计） | `Planner.jsx`、`PlannerForm.jsx` | 计划域聚合入口；经典版目前无同名入口（grep `planner` 0 命中） |
| 3 | 签到 CheckIn | `CheckIn.jsx` | 面向 `ask/questions` 的签到问答表单；经典版无独立签到组件 |
| 4 | 专注/发现（Focus + Discover + 每日卡片） | `Focus.jsx`、`Discover.jsx`、`DailyCards.jsx`、`DailyWidget.jsx`、`today-classic.css` | 信息流/洞察候选 `ack/deny/graduate`、每日卡片（晨/晚）、归档、快捷场景；`Focus` 目前是工作台独有的信息流+洞察板交互 |
| 5 | 增量加载 | `Incremental.jsx` | 列表每次 20 条「加载更多」，用于记忆/文档/反馈列表；可低成本 backport |
| 6 | 日记 Diary | `Diary.jsx` | 按日期的日记/回顾编辑与弹窗；经典版无 `diary` 入口（grep 0 命中） |
| 7 | 任务增强（看板/详情/改期/例程/代理任务） | `Tasks.jsx`、`TaskCards.jsx`、`TaskDetail.jsx`、`TaskRoutines.jsx`、`Reschedule.jsx`、`AgentTasks.jsx`、`tasks-classic.css` | 看板/列表切换、项目筛选、任务详情与改期、例程、代理任务状态（`agent-tasks`）；经典版有基础任务，工作台交互更完整 |
| 8 | 关系 Relations | `Relations.jsx`、`personal-classic.css` | 人物/关系深度（核心/周边/陌生）、类型、来源、手动添加；经典版有部分关系能力 |
| 9 | 复盘 Reviews / MineReview | `Reviews.jsx`、`MineReview.jsx` | 周/月统计、报告生成与查看；经典版无独立 `reviews` 组件（grep 0 命中） |
| 10 | 个性化与偏好 | `Personalization.jsx`、`Preferences.jsx` | 称呼/身份/优先关注/作息/精力/专注时间/场景/阶段/认知需要，以及主题/字号/语音偏好；与经典版 `PREF_TEXT` 标识符对齐 |
| 11 | 记忆管理增强 | `Memory.jsx`、`MemoryFiles.jsx`、`MemoryControls.jsx`、`MemoryFiles` 相关 | 记忆主题/事实/文件、控制与增量列表；经典版有记忆能力，工作台偏管理台 |
| 12 | 文档与导出 | `Documents.jsx`、`ExportData.jsx`、`Documents` 相关 | 文档实体/版本/恢复入口、导出数据；经典版有导出，工作台提供文档管理界面 |
| 13 | 语音会话/语音笔记/听写/朗读 | `VoiceSession.jsx`、`VoiceNotes.jsx`、`useDictation.ts`、`useReader.ts`、`voiceBridge.js`、`voice-session.css` | 连续语音会话（WebSocket/流式桥接）、语音笔记、听写、朗读；经典版有语音基础能力，工作台是另一套实现，可择优 backport |
| 14 | 监控与性能采集 | `Monitor.tsx`、`metrics.ts`、`metricConfig.js` | 聚合 LCP/首载/首次输入/失败计数，路由固定 `/tomorrow/workspace`，不传内容/URL/身份；`NEXT_PUBLIC_METRIC_ENDPOINT` 未配置时全局关闭。**backport 时需把路由常量改为经典版路由并重审隐私口径** |
| 15 | 诊断与会话历史 | `Diagnostics.jsx`、`History.jsx` | 诊断面板与会话历史侧栏/弹窗；可作为经典版调试/历史能力参考 |
| 16 | 设计系统消费方 | `Shared.jsx`、`useVerified.js`、`useChatFiles.js` 等 | 统一 `RequestState`/`Result`/`Empty`、校验态、附件 hooks；共享设计系统本体 `components/tomorrow/design/**` 未归档 |

## 遗留事项（交领队决策）

1. **e2e 工作台用例（B0 追加已处理）**：23 个工作台 spec + 2 个 helper 已归档到 `archive/workspace-20261215/e2e/`，不再被 `playwright.config.cjs` 的 `testDir: './e2e'` 发现；活跃 `e2e/` 仅保留 `tomorrow.spec.cjs`、`system.spec.cjs`、`local-model.cjs`。`npx playwright test --list` 实测列出 6 tests / 2 files。
2. **docs 历史文档**：`docs/**` 中仍有 `/tomorrow/workspace` 与工作台说明（交接/验收/计划文档），属于历史留痕，不做批量改写；需要时由文档任务补「已冻结」标注。
3. **线上构建产物**：本次未 build/部署；旧地址 302 需等领队统一 `next build` + 部署后生效。当前 3803 仍运行旧构建（工作台路由仍由旧产物提供）。
4. **归档代码不会被打包**：`archive/` 不在 `app/` 下且不被 Next 扫描；`tsconfig` 已移除其 include。
