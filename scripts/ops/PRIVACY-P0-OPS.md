# 隐私 P0 运维修复手册（ACL / WAL / 备份 / 日志）

> 适用基线：`master e92c4a7`（2026-12-07）
> 来源：`C:\todaycap\xv6-privacy-compliance.md`（PR-01 数据目录 ACL、PR-02 备份含密钥、PR-11/20 日志与密钥留存、§5 MUST 1/2）
> 写域：仅 `scripts/ops/` 与文档；**未改产品代码**（`server/`、`app/`、`public/`、`server/tomorrow/memory/` 均未动）。
> 四个脚本/改动：
> | 编号 | 问题 | 交付物 |
> |---|---|---|
> | ① | `C:\todaycap\view-data` 等目录对本机 `BUILTIN\Users` / `Authenticated Users` 授 RX | `scripts/ops/privacy-harden-acl.ps1`（幂等、可回滚、可复跑） |
> | ② | `app.sqlite-wal` 4MB 未 checkpoint | `scripts/ops/sqlite-checkpoint.mjs` + `start-all.ps1` 重启钩子 + `backup.ps1` 每日 checkpoint |
> | ③ | 备份 zip 同时含 view-data + authn + 全量 env 密钥 | `scripts/ops/backup.ps1` 数据/密钥分离 + DPAPI 加密 |
> | ④ | `view-out.log`/`view-err.log` 是否含敏感内容 | `scripts/ops/log-audit.mjs` + 报告 `PRIVACY-P0-LOG-AUDIT.md` |
>
> 本机部署副本：`C:\todaycap\backup.ps1`、`start-all.ps1`、`sqlite-checkpoint.mjs`、`privacy-harden-acl.ps1`、`log-audit.mjs`
> 旧副本备份：`C:\todaycap\*.bak-privacy-p0-<时间戳>`。

---

## ① 数据目录 ACL 收紧（只看得到 Administrator + SYSTEM + Administrators）

### 目标

`C:\todaycap\view-data`、`view-authn`、`backups`、`logs`、`push-dryrun` 原来继承
`BUILTIN\Users:(RX)` 与 `NT AUTHORITY\Authenticated Users:(RX)`，本机任意账户（含启用中的
`CodexSandboxOffline/Online`）可读全量个人数据、密码哈希与密钥备份。收紧后**只保留**：

- `BUILTIN\Administrators`（内置管理员组）
- `NT AUTHORITY\SYSTEM`
- **运行中服务账户**（本机是 `WIN-37FQ9QLFHPN\Administrator`；脚本自动从 `server-3803.js` 进程属主解析）

> 为什么同时授"Administrator 账户"而不只是 Administrators 组：计划任务以 `RunLevel=Limited`
> 启动时，过滤令牌里的 Administrators 组是 deny-only；直接授用户 SID 可保证服务继续读写。

### 命令（脚本化、可复跑）

```powershell
# 预览（不改任何 ACL）
powershell -ExecutionPolicy Bypass -File C:\todaycap\privacy-harden-acl.ps1 -DryRun

# 执行（默认动作；幂等，重复执行不会累积 ACE，也不会改动已达标对象）
powershell -ExecutionPolicy Bypass -File C:\todaycap\privacy-harden-acl.ps1

# 只校验（CI/巡检用；全达标 exit 0，有违规 exit 1）
powershell -ExecutionPolicy Bypass -File C:\todaycap\privacy-harden-acl.ps1 -VerifyOnly

# 回滚（用执行时自动保存的 SDDL 快照）
powershell -ExecutionPolicy Bypass -File C:\todaycap\privacy-harden-acl.ps1 -Rollback C:\todaycap\logs\privacy-acl-backup-<ts>.json
```

底层 icacls 三步（脚本内部就是这三步，手工应急可照抄；顺序不能反）：

```powershell
# 1) 先给目标账户显式 (F)——此时继承的 Users 仍在，不会出现"空 ACL"窗口
icacls C:\todaycap\view-data /grant:r *S-1-5-32-544:(F) *S-1-5-18:(F) "<服务账户>:(F)" /T /C /Q
# 2) 再移除继承（去掉 BUILTIN\Users / Authenticated Users / CodexSandboxUsers 等）
icacls C:\todaycap\view-data /inheritance:r /T /C /Q
# 3) 最后给目录补可继承 (OI)(CI)(F)，让服务之后新建的 WAL/JSON 自动继承
icacls C:\todaycap\view-data /grant:r *S-1-5-32-544:(OI)(CI)(F) *S-1-5-18:(OI)(CI)(F) "<服务账户>:(OI)(CI)(F)" /T /C /Q
```

### 已执行结果（2026-12-07 23:39，本机）

- 109 个对象全部收紧，`[verify] ✅ 全部达标（非目标主体=0）`；
- 复跑：`已达标=112 待收紧=0`，无改动；`-VerifyOnly` exit 0；
- `app.sqlite`、`authn.sqlite` 文件级 ACL 只剩上述 3 个主体；新建探针文件继承 `(I)(F)`；
- 收紧后 `/api/health` 仍 `200`、`db=ok`（服务读写不受影响）。
- 原始 ACL（SDDL）快照：`C:\todaycap\logs\privacy-acl-backup-20261207-233925.json`。

### 已知限制 / 不要误解

- **ACL ≠ 磁盘加密**：`C:`/`D:` BitLocker 仍 Off，拔盘/镜像仍可读全量数据。
- 只收紧了 `C:\todaycap` 下 5 个敏感目录；`C:\todaycap` 根目录（含带口令提示的启动脚本）
  与 `D:\chatgpt today验证路径\demo-acceptance\.env.local` 仍对 Users RX（见残留风险）。
- 脚本刻意**默认不动** `D:\...\demo-acceptance`（目录上还有 Codex 沙箱授权，收紧可能影响其它工具链）；
  需要时：`-IncludeDeployShare`（整个部署目录）或 `-IncludeDeployEnv`（只收紧 `.env.local` 单文件）。
- 若把服务改成非 Administrator 账户运行，必须用 `-ServiceAccount <账户>` 重新执行，否则服务会失去写权限。

---

## ② SQLite WAL checkpoint（4MB 残留 → 0）

### 根因（只读核对代码/文件）

- `server/store/sqlite.js:23-26`：`PRAGMA journal_mode = WAL`、`synchronous = NORMAL`、`busy_timeout = 3000`，
  **没有任何手动/定时 checkpoint**；WAL 默认在 ~1000 页（4MB）才自动 checkpoint，且文件不截断。
- 实测 `C:\todaycap\view-data\app.sqlite-wal = 4,144,752 B`；旧 `backup.ps1` 跳过 `.wal` 的判断写成
  `EndsWith('.wal')`，与真实后缀 `-wal` 不匹配，WAL/SHM 反而被打进备份（数据与 WAL 时点不一致）。
- `view-authn\authn.sqlite` 是 rollback journal（`journal_mode=delete`），无 WAL 问题。

### 修复

`scripts/ops/sqlite-checkpoint.mjs`（只读打开→PRAGMA，不写业务行）：

```powershell
# 手动/定时：TRUNCATE 收敛 WAL（服务运行中也可，busy 时返回退出码 3，不致命）
D:\node.exe C:\todaycap\sqlite-checkpoint.mjs checkpoint --mode truncate `
  --data-dir C:\todaycap\view-data --authn-dir C:\todaycap\view-authn --json

# 一致性快照（备份用；VACUUM INTO，源库只读）
D:\node.exe C:\todaycap\sqlite-checkpoint.mjs snapshot `
  --db C:\todaycap\view-data\app.sqlite --out C:\temp\app.sqlite --json
```

两个触发点（都已接）：

1. **重启时**：`start-all.ps1` 在"3803 未监听 → 启动前"执行 `checkpoint --mode truncate`
   （此时无并发连接，最安全）。日志形如 `[wal] 重启前 checkpoint: app.sqlite wal=4144752B->0B busy=0`。
2. **每日定时兜底**：`backup.ps1` 每次备份前先 checkpoint（计划任务 `Tomorrow-Backup` 04:00 自动跑）。

### 已执行结果（2026-12-07 23:39）

```
before: app.sqlite-wal = 4,144,752 B
after : app.sqlite-wal = 0 B   (app.sqlite 913,408 -> 929,792 B，页已落盘)
/api/health = 200, db=ok, sqlite integrity_check=ok
```

> WAL 会随写入重新增长，这是 WAL 模式正常现象；关键是**现在有重启/每日两个 checkpoint 兜底**，
> 不再长期保留 4MB 含删除内容的 WAL。

### 若需要更频繁

计划任务示例（每 30 分钟，管理员 PowerShell 执行一次即可，无需改产品代码）：

```powershell
$action = New-ScheduledTaskAction -Execute 'D:\node.exe' -Argument 'C:\todaycap\sqlite-checkpoint.mjs checkpoint --mode passive --data-dir C:\todaycap\view-data --authn-dir C:\todaycap\view-authn'
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskName 'Tomorrow-WalCheckpoint' -Action $action -Trigger $trigger -User 'Administrator' -RunLevel Highest -Force
```

（`passive` 不阻塞读者；重启/每日备份用 `truncate` 才能真正把文件收小。）

---

## ③ 备份：数据与密钥分离 + DPAPI 加密

### 旧行为（P0）

`C:\todaycap\backups\tomorrow-backup-*.zip` 同时含：`view-data/*`（聊天/记忆/任务原文）、
`view-authn\authn.sqlite`（bcrypt 密码哈希/会话/审计）、`env\demo.env.local`（DeepSeek/DashScope/
Volc/Tavily/VAPID 私钥/会话密钥）——整包未加密、对本机 Users 可读、保留 20 份。

### 新行为（`scripts/ops/backup.ps1`）

| 产物 | 内容 | 保护 |
|---|---|---|
| `C:\todaycap\backups\tomorrow-backup-<ts>.zip` | **只有** `view-data/`（含 `tck/`、`artifacts/` 子目录，旧版漏备）+ `backup-manifest.json` | 目录 ACL 已收紧到 Admin+SYSTEM；不含任何密钥 |
| `C:\todaycap\backups\secrets\tomorrow-secrets-<ts>.zip.dpapi` | `view-authn/authn.sqlite` + `env/demo.env.local`（+ `voice.env` 若存在）| **DPAPI LocalMachine 加密** + secrets 目录单独收紧 ACL |

其他改动：
- DB 一律 `VACUUM INTO` 一致性快照（不再直接 copy 主库而漏 `-wal`）；排除真实后缀 `-wal/-shm/-journal`；
- 保留策略：数据 20 份、密钥 5 份；
- 恢复：`-Restore <data.zip>`；密钥：`-RestoreSecrets <*.dpapi>`；
  `-Restore` 仍兼容旧包，但遇到 `view-authn/env` 会明确告警"明文密钥，请轮换并改用 -RestoreSecrets"；
- `-NoSecrets`：完全不做密钥备份（只留数据）；`-DryRun` 只预览。

### 已执行验证（2026-12-07 23:41，真实数据）

```
备份完成: tomorrow-backup-20261207-234051.zip (351.5 KB, entries=51)
  -> 仅 view-data\\* + backup-manifest.json；view-authn/env 条目 = 0；-wal/-shm 条目 = 0
  -> zip 内 app.sqlite: integrity_check=ok, 48 tables, 85 tasks, 34 runs
[secrets] tomorrow-secrets-20261207-234051.zip.dpapi (37.9 KB, items=2=authn+demo env, dpapi=LocalMachine)
  -> -RestoreSecrets 解密到临时目录成功：authn.sqlite 143,360 B + .env.local 2,891 B
```

### 恢复步骤

```powershell
# 先停 3803（避免文件占用）
powershell -ExecutionPolicy Bypass -File C:\todaycap\backup.ps1 -Restore C:\todaycap\backups\tomorrow-backup-<ts>.zip
powershell -ExecutionPolicy Bypass -File C:\todaycap\backup.ps1 -RestoreSecrets C:\todaycap\backups\secrets\tomorrow-secrets-<ts>.zip.dpapi
powershell -ExecutionPolicy Bypass -File C:\todaycap\start-all.ps1
```

### 已知限制 / 必须处理

- **旧备份仍是明文密钥**：`tomorrow-backup-2026120{3,4,5,6,7}-*.zip`（5 份）仍含 authn/env。
  它们所在目录 ACL 已收紧（非管理员读不到），但按合规仍需：先轮换所有 Key（DeepSeek/DashScope/
  Volc/Tavily/VAPID/P5/GUARDIAN），再删除旧包（`Remove-Item C:\todaycap\backups\tomorrow-backup-2026120[3-7]-*.zip`）。
  **在没有完成轮换前不要删**，否则恢复不了旧配置。
- DPAPI `LocalMachine` 加密绑定本机 DPAPI 密钥：换机/重装系统前，必须把 `demo.env.local` /
  `voice.env` 另行离线保存（密码管理器/加密U盘），否则密钥备份无法解密。
- 备份只覆盖 `view-data`/`view-authn`/部署 env；`demo-acceptance\data`、`.data` 等疑似换库目录不在清单内。
- JSON 文件是运行中直接复制，极小概率读到写一半的 JSON；SQLite 已用一致性快照，JSON 属 best-effort（RPO≈0/RTO≈分钟）。

---

## ④ 日志泄露排查与脱敏

### 结论（见 `PRIVACY-P0-LOG-AUDIT.md`，2026-12-07 23:41 实测）

| 检查 | 结果 |
|---|---|
| `view-out.log`（主访问日志） | **干净**：只含 `[req] ts/id/method/path/durMs`，无 body/cookie/owner；密钥规则 0 命中 |
| `view-err.log` | **干净**：只有 Node 警告（MODULE_TYPELESS/ExperimentalWarning/DEP0169）|
| 与真实正文比对 | 用 `messages.json`/`memory.json` 等 426 条真实文本做 12 字符滚动哈希匹配：**0 命中** |
| 日志目录中的密钥文件 | **有 P0 项**：`C:\todaycap\logs\demo-env.local.bak-20261206-*`（2 份完整 env 明文，含 5/6 个密钥变量）|

> 即：**view-out/view-err 不需要脱敏**（本来就不含正文/口令），真正要处理的是"日志目录里躺着
> 整份 env 明文"（PR-11/PR-20）。该目录 ACL 已收紧到 Admin+SYSTEM，但明文文件本身仍需轮换+删除。

### 工具用法（只读；不改原日志）

```powershell
# 巡检（干净 exit 0；发现密钥/正文/日志目录密钥文件 exit 1）
D:\node.exe C:\todaycap\log-audit.mjs --json C:\todaycap\logs\privacy-log-audit-<ts>.json --md C:\todaycap\logs\privacy-log-audit-<ts>.md

# 生成脱敏副本（保留原日志不动；命中替换为 [REDACTED:<规则>] / [REDACTED:personal-text]）
D:\node.exe C:\todaycap\log-audit.mjs --redact C:\todaycap\logs\view-out.log --out C:\todaycap\logs\view-out.redacted.log
```

### 建议的后续动作（本卡未执行，属破坏性/需协调）

1. 轮换 `demo-env.local.bak-*` 里出现过的所有密钥；
2. 删除这 2 份 env 明文备份（或移入 `C:\todaycap\backups\secrets\quarantine\` 并随后删除）；
3. 给 `C:\todaycap\logs` 加轮转/保留期（当前无 rotation，view-out.log 持续增长）；
4. `view-err.log` 未来若出现 provider 错误体（最多 300 字符），上线前用 `log-audit.mjs --redact` 巡检。

---

## 残留风险清单（ACL/WAL/备份/日志 四项修完后仍存在）

| # | 风险 | 现状 | 建议 |
|---|---|---|---|
| R1 | 磁盘未加密 | `C:`/`D:` BitLocker Off | 开 BitLocker（ACL 无法防拔盘/镜像） |
| R2 | `C:\todaycap` 根目录仍 Users RX，含带默认口令提示的 `start-all.ps1` | 未改（不在本卡写域） | 收紧根目录 ACL 或先从脚本/横幅移除口令（PR-04） |
| R3 | `D:\...\demo-acceptance\.env.local` 仍 Users RX + CodexSandboxUsers M | 未改（默认不动部署目录） | 先 `-IncludeDeployEnv` 收紧单文件，或 `-IncludeDeployShare` 整体收紧（需协调沙箱工具链） |
| R4 | 5 份旧备份仍含明文 authn/env | 目录 ACL 已收紧，内容未处理 | 轮换 Key 后删除（见 ③） |
| R5 | 日志目录 2 份 env 明文备份 | 目录 ACL 已收紧，内容未处理 | 轮换后删除（见 ④） |
| R6 | DPAPI 备份换机不可恢复 | 设计如此 | 离线另存 env（见 ③） |
| R7 | WAL 仍会随写入增长 | 有重启+每日 checkpoint 兜底 | 需要更低残留可加 30 分钟 passive 计划任务（见 ②） |
| R8 | `push-dryrun/*.jsonl` 个人数据无保留期 | 目录 ACL 已收紧 | 纳入 purge/保留期（PR-10） |

## 回滚手册

1. **ACL**：`privacy-harden-acl.ps1 -Rollback C:\todaycap\logs\privacy-acl-backup-20261207-233925.json`
2. **WAL/备份脚本**：把旧副本拷回（`C:\todaycap\backup.ps1.bak-privacy-p0-<ts>`、`start-all.ps1.bak-privacy-p0-<ts>`），
   新脚本直接删除即可；已生成的 v2 备份可继续用旧脚本 `-Restore` 恢复 view-data。
3. **日志审计**：只读工具，无回滚；脱敏只写 `--out` 指定副本。
