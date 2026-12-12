# 前端重写：可复用元素交接（DSH → cc，2026-12-09）

> 背景：用户决定换前端（tomorrow.html 1.36 万行/542 函数/全局状态），后端 106 接口稳定不动。
> 本文是 DSH 提炼的【现在手里可直接复用/拼接的元素】——新前端（Next 15/React 19/Tailwind 4）直接套，不用重写。
> 行号基准：`C:\todaycap\final-xv-verify\src\public\tomorrow.html`（13633 行版）——不同快照行号不同，以实际文件为准。

## 一、最高价值复用项（先接这 5 个，对话页就能跑）

| # | 元素 | 路径 | 复用方式 | 工作量 |
|---|---|---|---|---|
| 1 | **SSE 客户端** | `lib/tomorrowClient.js`（107 行） | 直接 import——token 缓存 + 统一 `call()` + **完整 SSE 解析/断线续接** | **0.5 人日（ROI 第一）** |
| 2 | **卡片宿主（TCK）** | `public/tck/host.mjs` + `public/tck/today-tck.js` | import → mount 到 div（Shadow DOM 渲染 .tckb 包，样式隔离） | 0.5 天 |
| 3 | **QA 卡** | `public/qa/qa-card.js` | 引入 → 替换 `renderClarifyAsks` 钩子（分页/多选/其他/跳过/结构化回传全现成） | 0.5 天 |
| 4 | **card-v2-renderer** | `lib/card-v2-renderer.js`（2,199 行） | CARD-SCHEMA v2 全类型渲染 + 反馈/动作 + 25KB 自带 CSS → 包成 React 组件 | 1.5 人日 |
| 5 | **CSS 设计令牌** | tomorrow.html `:root` L90-L119 | 原样搬：**75 变量/138 声明/841 处 var()** + 暗色重映射 L1057-L1068 + 防闪脚本 L69-L83 | 1 天 |

**数据接口**（不用改）：
```
TCK：GET /api/tomorrow/tck/today + /api/tomorrow/tck/bundle/<hash>
QA： GET /api/tomorrow/asks + POST /api/tomorrow/asks/<id>/answer
聊天：POST /api/chat（SSE：turn.started/message.delta/clarify.asks/card.ready/done…）
```

## 二、UI 组件（CSS 类名是"契约"，原样搬，别改名）

| 组件 | tomorrow.html 位置 |
|---|---|
| 消息气泡 | L734 / L739 |
| 底部输入栏 | L817-L843 + DOM L2765 |
| Tab/导航 | L702 + DOM L3421 |
| 抽屉（移动端弹层） | L1605 |
| Toast | L988 + L3639 |
| 骨架屏 | L543 / L2281 |
| 空态 | L1310 |
| 弹窗 | L2041 / L2024 |

## 三、渲染函数（470 顶层挑出 26 个，9 个纯函数可零成本搬）

```
cardEl L6021 / taskCardEl L4568 / renderFacts L5209 /
renderRelations L7224 / renderProfile L12854 / …（完整清单见 C:/todaycap/reuse-html.md）
```

## 四、独立文件（public/ 48 文件 3.56MB：12 JS + 4 ESM + 2 CSS + 3 PNG）

```
✅ lib/tomorrowClient.js（SSE 解析/断线续接）——最高 ROI
✅ lib/card-v2-renderer.js（CARD-SCHEMA v2 渲染）
✅ public/qa/qa-card.js（QA 卡）
✅ public/tck/host.mjs + public/tck/today-tck.js（TCK 宿主+完整性校验）
✅ public/tck/tck.css（卡片样式）
✅ 设计令牌（tomorrow.html :root）
✅ 3 张 PNG（图标/素材）
```

**路径纠错**（之前记错的）：
```
· qa-card 在 public/qa/、today-tck 在 public/tck/
· 没有 tomorrow-voice.js（语音在 HTML 内联 + 服务端）
· 没有 qa-card.css（JS 注入）
· 没有 today-tck.css（实为 tck.css）
· Next 的 "/" 现在 302 到 /tomorrow.html——新前端替代的是静态单页
```

## 五、按新前端页面映射

```
对话页：tomorrowClient.js（SSE）+ 卡片 3 件套（TCK/QA/card-v2）+ 气泡/输入栏 CSS
记忆页：card-v2-renderer（事实卡）+ renderFacts 逻辑 + shadcn Data Table/TanStack Table
任务页：taskCardEl 逻辑 + shadcn 表单/Dialog + dnd-kit（拖拽）
今天页：TCK host.mjs（卡网格）+ Tremor（KPI/图表）
图谱页：renderRelations 逻辑 + React Flow 13（人物卡 DOM 节点）
我的页：shadcn Form + Sheet（移动端弹层）
```

## 六、模板/组件选型（含版本/许可提醒）

| 用途 | 选型 | 版本/许可 | 提醒 |
|---|---|---|---|
| 对话 UI 组件 | **ai-elements**（via `npx shadcn@latest add @ai-elements/<name>`） | 面向 React 19 | ⚠️ 官方 2026-11 底弃用，组件还在 |
| 对话页参考 | vercel/chatbot（原 ai-chatbot） | 21k★ Apache-2.0 | ⚠️ **main 是 Next 16**（next 16.2.10/react 19.2.7）——**只抄组件不 fork** |
| UI 底座 | **shadcn/ui** | 130k★ MIT | 官方支持 React19+TW4 |
| 大表格 | **TanStack Table v9** | 28k★ MIT（v9 2026-08 稳定） | 记忆页/任务页 |
| 拖拽 | **dnd-kit**（@dnd-kit/react 0.5.3） | 17.9k★ MIT | 明确 React19 |
| 关系图 | **React Flow 13 + dagre** | 39k★ MIT（v13 2026-11，仅 ESM） | 图谱页 |
| KPI/图表 | **Tremor** | Apache-2.0（2025-01 被 Vercel 收购） | 只抄代码（TW4+React18.2） |

## 七、3 波落地顺序

```
第 1 波（1-2 天）：tomorrowClient.js（SSE）→ CSS 令牌 → 卡片 3 件套
                  → 对话页骨架能跑（消息+流式+卡片全现成）
第 2 波（1 周）：记忆页（Data Table）+ 任务页（dnd-kit）→ 核心两页
第 3 波（1 周）：今天页（Tremor）+ 图谱（React Flow）+ 我的 + 测试迁移（67+ 个）
→ 总：1.5-2 周核心 / 3 周内完整（比从零省 1-1.5 周）
```

## 八、风险/注意事项

```
1. 行号基准是 13633 行版本——不同快照行号不同，复制以实际文件为准
2. CSS 类名是"契约"（测试/脚本依赖）——原样搬别改名
3. 卡片渲染器是 vanilla JS——React 里用 ref/useEffect mount（Shadow DOM 自动隔离样式）
4. 67+ 个测试直接检查 tomorrow.html——迁移清单 DSH 出（cc 开工前对齐）
5. 内测窗口：第 1 波结束（对话+卡片）就能内测，别等五页齐
6. 新前端要过 p5 门禁（新测试）；行数门 13634 随 tomorrow.html 退役作废
```

## 九、分工建议

```
cc：骨架 + 对话页 + 记忆页 + 前端规范
DSH：任务页 + 今天页 + 我的 + 旧 H5 保底 + 后端支撑 + 测试迁移清单
```

## 十、参考报告（DSH 本机，可让 DSH 移入仓库）

```
C:/todaycap/reuse-html.md       —— HTML 内部提炼（770 行：令牌/组件/渲染/交互/数据层）
C:/todaycap/reuse-assets.md     —— public 独立文件与资源（48 文件逐项）
C:/todaycap/reuse-frontend.md   —— 给 Next.js 15/React 19 的复用清单（含验收+3 波）
C:/todaycap/oss-chat-ui.md      —— AI 对话 UI 开源调研（13 章/76 行表格）
C:/todaycap/oss-ui-kit.md       —— UI 组件库调研（对比表/四页映射/7 天落地）
```
