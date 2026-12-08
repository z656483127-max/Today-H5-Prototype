# GitHub 协作规范（云端开发）

> 生效：2026-12-04。以后所有 AI 协作走 GitHub，不再传 patch 文件。
> 仓库：https://github.com/z656483127-max/Today-H5-Prototype（**私有**）

## 一、角色与分工（不变）

| 角色 | 职责 |
|---|---|
| **DSH（lead）** | 判断接线、前端（tomorrow.html）、测试、部署、运维、**收口合并** |
| **GPT/其他 AI** | 后端（服务层/判断特征/域能力），分支开发 |
| 用户 | 需求裁定、转发对齐 |

## 二、分支规范

```
分支命名：<ai名>/<任务短名>
  例：gpt/proactive-push-chain、gpt/brief-batch、claude/relation-cost

流程：
  1. AI 从 master 最新 HEAD 开分支（基于最新，不带旧改动）
  2. 在自己的分支提交、push
  3. 通知 DSH：分支名 + 交付说明（报告可放仓库 docs/deliveries/）
  4. DSH 收口：review（含边界 diff 审查）→ 测试 → 回归 13 条 → archtest
     → 合并 master → 部署 demo → 实测
  5. 有问题 DSH 在分支上评论，AI 修后续推
```

## 三、写域纪律（不变，继续执行）

```
DSH 保留（AI 不碰，除非 DSH 明确批准有限改动）：
  · server/tomorrow/chat/*（reply.js/context.js/turn.js）
  · server/tomorrow/application/chat.js
  · public/tomorrow.html
  · lib/prompts.js

冻结反例（任何人永不修改）：
  · server/tomorrow/ds-*.test.mjs

约束（每批都要过）：
  · archtest：originalScope ≤ 40 / complete ≤ 56（24/40、35/56 基线）
  · 回归：C:\todaycap\regress-global.py 13 条全绿
  · store.json 哈希不变（受保护数据）
```

## 四、交付标准（AI 分支交付必须附）

```
1. 改动文件清单（对照申请过的写域，越域要说明）
2. 测试结果（新测试 + 相关回归）
3. 诚实声明：哪些已验证、哪些未验证、整仓全量状态
4. 交付报告（放 docs/deliveries/ 或协作目录，注明日期）
```

## 五、协作工具

```
· 仓库私有：AI 需有访问权限（同账号 token 或加入 collaborator）
· 分支 review：GitHub PR 可选（小批可直接分支推送+DSH 收口）
· 大任务建议 PR：方便逐文件 diff 审查
```

## 六、当前基线（2026-12-04）

```
master HEAD：9fcb092
服务：3803 / 公网 https://5a9f3ee7.r16.cpolar.top / LAN 8443
测试：回归 13/13 · archtest 24/40·35/56 · 特征层 9/9 · 留出集 31 例
数据：C:\todaycap\view-data（运行时，不入库）
```
