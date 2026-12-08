# Muse × Tomorrow 仓库对齐说明

> 给 Muse（网页版）。你无法直接访问仓库，这份说明就是你的"仓库视图"。
> 你需要更多细节时，直接问（通过用户转发），DSH 会给你对应文件的完整内容。

## 一、仓库概览（你只关心这些目录）

```
Today-H5-Prototype/          ← 主仓库（GitHub 私有，master 主线）
├── public/
│   ├── downloads/           ← ★ 你的写域：可视化专题页都放这里
│   │   ├── info-flow-svg.html    （信息流图雏形）
│   │   ├── route-table.html      （16 格路由表雏形）
│   │   ├── structure.html        （10 层结构雏形）
│   │   ├── mermaid/              （7 图）
│   │   └── how-it-works.html
│   └── tomorrow.html        ← ✋ 主产品页：你不碰（DSH 保留）
├── server/tomorrow/
│   ├── judge/contract/      ← 判断契约 5 件（树形分化的权威定义，可视化数据源）
│   │   ├── INPUT-MAP.md         （全输入映射表+5 语义特征）
│   │   ├── EVIDENCE-VERSION.md  （证据与版本契约）
│   │   ├── BYPASS-EVAL.md       （旁路评估方案）
│   │   ├── ADOPT-ROLLBACK.md    （采用与回滚）
│   │   └── PERIPHERAL-INPUTS.md （外围门禁输入表）
│   └── judge/features/     ← 特征计算层（判断的 5 语义实现）
├── COLLAB-GITHUB.md        ← 协作规范
└── docs/deliveries/        ← 各 AI 的交付报告
```

## 二、你的职责与写域（唯一授权）

```
职责：前端可视化（信息流树形图 / 判断管道图 / 数据仪表盘 / 可视化专题页）
写域：public/downloads/*   ← 只有这个目录，其他文件一律不碰
数据：只读（引用现有概念/静态数据），不写生产 API、不改后端
```

## 三、协作流程（你是网页版，走转发模式）

```
① DSH 写任务书（自包含，含你需要的一切上下文）→ 用户贴给你
② 你输出代码（HTML 单文件为主）→ 用户复制回来给 DSH
③ DSH 审核（边界/安全/数据来源）→ 存进 public/downloads/ → 提交 push
④ 部署 → 用户验收 → DSH 在 GitHub 记录收口
→ 你不需要 git/GitHub 操作，产出代码即可
```

## 四、你的第一个任务

任务书已备：树形分化可视化页（内容在任务书里，不重复）。
产出：单文件 HTML（可交互：点击展开每刀/现状✅🟡❌角标/路由表格子卡）。

## 五、团队与状态（背景了解）

```
主控：用户（裁定验收）+ DSH（审核/测试/部署/收口）
执行：你（Muse·可视化）+ GPT/Codex（后端，走 GitHub 分支）
当前主线：Tomorrow 对齐 Today 的"信息通道树形分化"——
  第①②步（判断契约+旁路评估）已落地，你在做的是树形结构的可视化呈现
```
