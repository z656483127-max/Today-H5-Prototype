# 项目对齐说明：以 Today 还原为主线（给 Claude 的定位文档）

> 写于 2026-12-05。目的：把"这个项目是什么、从哪来、要还原什么"讲清楚，让后续通读代码时每块代码都知道自己对的是 Today 的哪一块。事实口径全部引自仓库与 `agent编排\target\` 的权威文档，不编造。

## 一句话定位

**这个项目 = 逆向还原 Today（桌面 AI 助手 App），用 H5 + 本地 Node 后端把它复刻出来，并以"与实机对齐"为验收线。** 仓库 README 原文：

> 「Today 复刻（H5 + 本地后端）。目标：按逆向证据重建 Today 的核心链路：**采集 → 卡片生成 → 批次呈现 → 反馈**。原则：只实现 **A 级（100% 实测确定）** 字段与契约；B/C 级（推断/未知）只留 Port 且默认关闭。」

反过来说：**这不是一个从零设计的新产品**。`server/tomorrow`、`lib/llm`、五层卡片渲染器、CARD-SCHEMA、批次流、判断/分类/生成契约……每一块的存在理由都是"还原 Today 的某一刀/某一层"，而不是工程最佳实践本身。

## 血缘链（项目是怎么来的）

```
Today AI 1.28 实机（桌面真机运行过，账号 george / 助手 yeezy）
   │  取证：UIA 点击 + 截屏（C:\todaycap\shots\live-app\，12 个页面目录）
   │  解包：C:\todaycap\app\versions\...（prod.asar / web-runtimes / beta-regression）
   ▼
逆向成果文档（agent编排\target\：SPEC / REVIEW / CONSISTENCY / ARCH / ALIGN 系列）
   │  规格化：20 域 × 6 项、12 页 × 3 态、8 条主流程、排除项明确（不做像素级、不做黑盒）
   ▼
H5 原型（Today-H5-Prototype 仓库）
   │  前端还原：public/tomorrow.html（主入口）+ card-v2-renderer.js（五层卡片）+ 页面群
   │  后端支撑：server/tomorrow（判断/分类/记忆/任务/feed）+ server/store（SQLite/JSON 双后端）
   │  血缘移植：documents/xlsx.js 等注释明写「移植自 xagent-chat/backend/internal/modules/...」（xagent = Today 后端 Go 服务，
   │           源码在 Desktop\xagent架构材料\backend\）
   ▼
一致性与还原度审计（CONSISTENCY / FULL-REVIEW-VS-TODAY 七刀对照，当前程度 70-75%）
```

三个物理区：
| 区 | 位置 | 属性 |
|---|---|---|
| 取证区 | `C:\todaycap\`（app 解包、shots\live-app 截图、beta-regression、FINAL-GAP-LIST.md） | **只读** |
| 文档区 | `C:\Users\Administrator\Desktop\agent编排\target\`、`复盘\` | 事实口径权威 |
| 代码区 | `C:\Users\Administrator\Desktop\Today-H5-Prototype` | 推进/DSH 写 |

## 还原主线：树形七刀（信息进来 → 呈现要过 7 关）

`docs/plan/PROGRESS.md` 是进度权威（当前为 12-04 版，待更新）。七刀：**①采集 ②判断 ③分类 ④生成 ⑤存储 ⑥管理 ⑦呈现**（+ 横向：实时 WS / 复盘 diaries / 关联联动）。

工程纪律（贯穿所有刀，也是你看到的各种"奇怪设计"的解释）：
1. **先定契约、再写代码**：每刀先出 MAP 契约（COLLECT-MAP / JUDGE-MAP rev3 / CLASSIFY-MAP v2 / GENERATE-MAP / STORE-MAP v1，在 `server/tomorrow/judge/contract/` 与 docs/deliveries/）。
2. **AI 只打标签，程序执行动作**：模型输出永远只是候选草案/回复，规则做最终校验与确认门禁。
3. **旁路默认关闭**：所有 B/C 级能力（FEATURE_BYPASS / CLASSIFY_BYPASS / GENERATE_BYPASS 等）默认关、开了零副作用、不接生产裁决。
4. **EVIDENCE: A|B|C 证据规范**：注释标 A=实测、B=推导、C=未知；主链路禁止 import C 级模块；新契约必须附 fixture 来源（server/fixtures 全部来自实测响应）。
5. 你维护的五层架构台账（fiveLayers / layerReview / archtest）就是这条纪律的工程外壳：防止还原过程中乱加层级、乱跨级依赖——所以它要求"新增模块归层、证据行随文件变化刷新"。

## 你（Claude）此前"懵"的几点，逐一映射到大图景

| 你的疑问（14 问） | 大图景解释 |
|---|---|
| Q10 压缩风格文件（generate/service.js 长行无空格） | 从 xagent Go 模块移植的代码保留了原文风格；还原的副产品，不是混淆。是否可格式化请主导/原作者拍板，拍板前保持最小 diff。 |
| Q11 app/api 大量路由（agent/browser/phone/ws/pricing…） | 从 Today 逆向与 Today-Web/TCK 时代带进来的原版路由面：一部分是还原参照/占位，一部分服务于其他页面与测试。主前端只消费 `/api/chat`、`/api/tasks`、`/api/tomorrow`。逐路由「在用/占位」清单我可以出。 |
| Q12 两个前端大页面 | `tomorrow.html` 是还原 Today 的主应用（认证入口、全部测试基准）；`tomorrow-muse.html` 是 1.5MB 展示页，全仓库零链接。 |
| Q4/Q5 评估与记忆数据不在仓库 | 取证与评估资产在 `C:\todaycap\` 与线上实例（3701），仓库只有代码与契约。 |
| Q8 记忆抽取没走计费 | 这是"旁路默认关 + 已上线入口照常"纪律下的一个真实缺口（代码确认未走 dispatch），计不计费由主导定——不要默认它是 bug，也不要默认它是对的。 |
| 你看到的"35-40% 真实运行"短板 | 对应主导的判断：结构层 85% 齐了，接下来重点是**让已还原的结构真实运行**（灰度开开关、评估闭环、真机验证），不是再加结构。 |

## 事实口径（避免各说各话）

- 数字以 `agent编排\target\CONSISTENCY-全量验证文件一致性审计.md` 与桌面总纲附录 A 为准。
- 实机界面以 `agent编排\target\REVIEW-实机取证补充-1.28现场.md` 为准（截图在 `C:\todaycap\shots\live-app\`）。
- 功能说明以 `agent编排\target\SPEC-功能与可视化骨架-实现版.md` 为准（20 域 × 6 项）。
- 进度以 `docs/plan/PROGRESS.md` + 仓库 master 为准；不确定的写"待核"，不要编。

## 建议阅读顺序（读代码前先读这些）

1. 仓库 `README.md`（定位 + 证据规范，1 页）
2. `agent编排\target\SPEC-功能与可视化骨架-实现版.md`（还原验收线）
3. `agent编排\target\REVIEW-实机取证补充-1.28现场.md`（实机校正）
4. `agent编排\复盘\CURRENT-STATE.md`（最新一轮进度与分工）
5. 仓库 `docs/plan/PROGRESS.md`（七刀进度表，最全）
6. 仓库 `docs/plan/FULL-REVIEW-VS-TODAY-20261205.md`（七刀对照与差距清单）
7. 仓库 `TOMORROW-ARCHITECTURE.md`（模块树与 Provider 契约）
8. `Desktop\xagent架构材料\`（Today 原版后端，按需翻）

## 当前分工（不变）

- **主导**：架构、判断、验收（灰度开关/评估闭环/验收门）。
- **Claude**：后端主线与契约台账（你现在做的：可靠性三件、存储收口、通读核对）。
- **DSH**：小而量化的工程活 + 完整环境全量验证（唯一有完整 node_modules 的一方）。
- **复盘会话**：只读审计，只写 `复盘/`。
