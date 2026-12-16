# 手机内测稳定性验收记录

基线 master f845d1ce。1f724f7b 的历史 CI 49770289122 已通过。生产状态由 Windows operator 独立记录，仓库验证不代表已部署。

## S-01 模型

在 Node instrumentation 注册被动观察器。主模型逻辑请求结束时更新 provider-health.json。鉴权、余额、权限、超时、频控、其他故障均标记降级，用户取消、模拟回答、降级模型成功不清除主模型故障。首次失败、原因变化、连续第三次失败写入 loop-alerts.json。仅记录分类、次数与时间，不采集提示、回复、供应商错误体或凭据。402 是余额不足信号，不能推算余额。没有主动扣费探测。

- 服务存活用 GET /api/health，provider 仅报最近状态。GET /api/health?ready=model 没有成功观测或上次失败时返回 503。不得将模型探针接到服务自动重启。带登录会话读取 detail=1 查看 provider.at、reason、failures 与 alerts。记录跨重启保留，时间过旧时需用测试账号验证新请求。
- 隔离验证用 node --test lib/llm-circuit-retry.test.mjs server/tomorrow/p1-health-initializing.test.mjs。供应商替身只监听回环地址。验收 402 一次派发、落盘脱敏、恢复、未观测时拒绝就绪。
- Windows operator 从当前主仓执行 D:\todaycap\sync-muse2.ps1 -CheckOnly，确认无未处理 override，核对新备份并保留回滚版本，再按既有 -Full 流程发布。先验证存活，再用内测账号完成一轮真实对话，记录就绪状态及时间。不要用故障密钥在生产注入 402。
- 遇 402 先核对供应商额度与授权。只由 operator 在本地密钥管理器选择已授权备用凭据，按既有 canonical restart-3803 流程重新加载，验证后再撤销旧凭据。只保留指纹与审批记录。确认服务身份可读、管理员可维护后才移除仓库环境文件多余 ACL。清点旧 worktree、计划任务引用与离线副本，确认无依赖后再清理。不得把凭据、环境文件或 webhook URL 写入 PR。
- 若发布失败，恢复已验证版本和对应配置，保留故障记录。未授权自动切换或循环重试。外部投递、真实凭据与 Windows ACL 需要本地验证。

## 用户确认

明确指令可直接执行并核对真实写入和回执，含糊指令保留草案。明确授权的普通事实可直存并回执，其余需确认。U9 计划使用真实汇总，外部连接器按用户指示暂缓，优先手机端服务。
