# 交接总览（2026-12-14）

## ⚠️ 开工前置（仓库 Owner 必须先做）
1. **加协作者**：GitHub 仓库 → Settings → Collaborators → Add people，把 **Muse / GPT 的 GitHub 账号**加为 **write** 权限（没有权限它们无法 push 分支/开 PR）。
2. **保护 master**（建议）：Settings → Branches → 给 `master` 加保护：Require a pull request before merging（至少 1 个 review）、禁止 direct push、禁止 force push。**所有改动只走 PR**。
3. **不给仓库管理权限**：两者只需 write；不要给 admin/settings 权限，仓库设置（保护规则/协作者）只由 Owner 管。
4. **AIs 注意**：如果 push 报 permission denied / 仓库不可写，**不要尝试改仓库设置或换方式强推**，停下来报告"缺少 write 权限，需要 Owner 加协作者"。



| 角色 | 负责范围 | 工作分支 | 详细交接 |
|---|---|---|---|
| **Muse（前端）** | 经典版前端：`public/**`（`tomorrow.html` + 原生 JS/CSS） | `muse/frontend` | `docs/handover/前端交接-Muse-20261214.md` |
| **GPT（后端）** | 后端：`server/**`、`app/api/**`、`middleware.js`、`scripts/**`（后端脚本） | `gpt/backend` | `docs/handover/后端交接-GPT-20261214.md` |
| **DSH（当前）** | 验收、部署 3803、契约协调、合并 master | `master` | — |

## 仓库
**https://github.com/z656483127-max/Today-H5-Prototype**（master 为唯一可上线分支）

## 工作流
1. 从 master 拉自己的分支（已建好两个：`muse/frontend`、`gpt/backend`）：
   ```bash
   git fetch origin
   git checkout muse/frontend   # 或 gpt/backend
   git pull origin master && git merge master   # 保持与 master 同步
   ```
2. 一个 PR 只做一件事；PR 标题前缀 `[frontend]` / `[backend]`。
3. PR 必须填 `.github/PULL_REQUEST_TEMPLATE.md`（改了什么、门禁输出、截图、是否动接口）。
4. DSH 验收（p5 全绿 + build + 真机冒烟/截图 + 无跨域改动）后合入 master 并部署 3803。
5. **不要直接 push master**；不要改对方目录；不要提交任何密钥/`.env.local`/生产数据。

## 红线
- Muse：不改 `server/**`、`app/api/**`、`middleware.js`、`app/tomorrow/workspace/**`；需要新接口写进 PR 描述交给 GPT。
- GPT：不改 `public/**`、`app/tomorrow/workspace/**`；改 API 响应形状必须先通知 DSH（前端在消费）。
- 两边都：不删测试断言、不弱化门禁；测试条数变化要同步 `p5-manifest` 并在 PR 说明；不改经典版首次引导；不把"记忆确认卡"加回来。

## 邀请协作者（仓库 Owner 操作）
GitHub → 仓库 **Settings → Collaborators → Add people**：分别加 Muse / GPT 对应 GitHub 账号（write 权限即可，master 保护由 DSH/owner 维护）。他们也可以只用 Owner 提供的账号在分支上提交 PR。

## 当前状态（交接基线）
- master：`481354be`（2026-12-14 01:00）
- 线上：3803（经典版），health 200；工作台 `/tomorrow/workspace` 冻结
- 门禁：p5 **4534 tests / 4533 pass / 0 fail / 1 skip**；tsc 0；build 通过
- 数据：beta05 演示账号 65 条记忆（自动记忆已上线）；备份 `C:\todaycap\demo-backup-20261214`
