# Today / Tomorrow 开发入口

## 接手前
- 先读当前任务、相关目录说明和已有测试。用 `git status -sb`、`git log -1 --oneline` 核对分支，保护未提交改动。
- 核对远程基线和开放 PR。历史任务卡用于追溯。当前代码、CI 运行记录和 operator 的部署记录分别证明实现、验证和上线状态。
- 与 DSH 并行开发时，先核对正在修改的模块。日程执行内核、迁移编号、对话主链接管等共享变更按当前分工协调。独立修复走独立分支和 PR，交付时说明依赖关系。

## 业务边界
- 先复现，再做最小修复。涉及动作时，同时核验回复、回执和实际业务状态。候选、待确认、执行结果未知均不得宣称已完成。
- 使用已认证的 owner 和现有业务写入口。写入结果不明时先查账本或权威业务记录，禁止直接切换另一个写入口重试。
- 经典 H5 与工作台分开验收。核对实际入口、会话和 SSE 事件，移动端改动覆盖窄屏、键盘与错误恢复。
- 测试使用临时数据或获授权的隔离副本。不得输出密钥、会话、用户正文或环境文件内容。生产发布、凭证和 Windows 计划任务由本地 operator 负责。

## 验证与交付
- 回归步骤见 [.agents/skills/today-regression/SKILL.md](.agents/skills/today-regression/SKILL.md)。CI 实际配置见 [.github/workflows/ci.yml](.github/workflows/ci.yml)。
- 保留测试断言和门禁。不要通过登记 known、扩展 skip 或绕过检查消除失败。区分真实缺陷、环境差异和未复现问题。
- 按 [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md) 写清范围、实测结果、未验证项、数据影响和回滚方式。依赖 PR 合并后重新检查目标分支、差异和 CI。未经授权不合并、不部署、不强推。
