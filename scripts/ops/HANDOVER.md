# Tomorrow 内测版 · 交接与抽离保留方案

> 2026-12-03 · HEAD `ca1909e`（及其后提交） · 给"DSH 抽离后接手的人/团队"
> 结论先说：**代码在 git、配置在 .env.local、数据有备份脚本、服务有一键启动——抽离后能独立运行。**

---

## 一、这套系统是什么

Tomorrow = 个人判断管家（内测版，5 人）。不是聊天工具，是**替用户判断**的系统：
看到用户没看到的、懂未言明的意图、给依据不给结论、记忆永不删除、该开口时开口。

- 公网：https://31529052.r3.cpolar.cn
- LAN 兜底：https://192.168.18.4:8443
- 账号：beta01~beta05 / `[已轮换凭据：请用环境变量 BETA05_PASSWORD 或密码管理器获取，不再写入文档]`；admin / `<已轮换，见密码管理器>`

---

## 二、资产清单（抽离后不能丢的）

| 资产 | 位置 | 是否已持久化 | 抽离风险 |
|---|---|---|---|
| **源代码** | `C:\Users\Administrator\Desktop\Today-H5-Prototype`（git master） | ✅ git | 低 |
| **运行时目录** | `D:\chatgpt today验证路径\demo-acceptance`（非 git） | ⚠️ 靠同步 | **中：改动需从主仓同步** |
| **配置** | `demo-acceptance\.env.local`（50 行）+ `voice-bridge\.env` | ✅ 文件 | 低 |
| **数据** | `C:\todaycap\view-data`（24 文件）+ `C:\todaycap\view-authn\authn.sqlite` | ⚠️ 无自动备份 | **高：丢 = 内测数据全没** |
| **进程** | 3803（Next 生产）/8443（LAN 代理）/8091（语音桥）/cpolar/tick | ⚠️ 手动启动 | **高：重启即挂** |
| **文档** | `C:\todaycap\*.md`（20 份报告）+ SYSTEM-OVERVIEW | ✅ 文件 | 低 |

---

## 三、抽离后如何继续运行（三步）

### 1. 启动整套服务（一键）

```powershell
powershell -ExecutionPolicy Bypass -File C:\todaycap\start-all.ps1
```

这个脚本会：
- 从 `.env.local` 读全部环境变量（不写死密钥）
- 起 3803（Next 生产，80 秒内就绪）
- 起 8091（语音桥，失败则语音降级 HTTP 兜底）
- 起 cpolar 隧道（公网）
- 起 tick 定时器（例程+心跳，每 60 秒）
- 健康检查并写日志到 `C:\todaycap\logs\start-all.log`

### 2. 开机自启（建议老板/运维做一次）

任务计划程序 → 创建任务：
- 触发器：登录时 / 系统启动时
- 操作：`powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\todaycap\start-all.ps1`
- 勾选"不管用户是否登录都运行"（需管理员）

### 3. 每日备份（建议）

```powershell
powershell -ExecutionPolicy Bypass -File C:\todaycap\backup.ps1
```

备份到 `C:\todaycap\backups\`（保留最近 20 份）。恢复：

```powershell
powershell -ExecutionPolicy Bypass -File C:\todaycap\backup.ps1 -Restore C:\todaycap\backups\tomorrow-backup-YYYYMMDD-HHmmss.zip
```
（恢复前先停 3803，恢复后跑 start-all.ps1）

---

## 四、我（DSH）植入/映射的部分——抽离后的处理

### 4.1 代码改动（已全部落 git）

```powershell
cd C:\Users\Administrator\Desktop\Today-H5-Prototype
git log --oneline -30      # 所有改动都有提交记录（含说明）
git status                 # 当前工作区（我在收尾时会清干净）
```

**重要**：**主仓是唯一源**；`demo-acceptance` 只是运行时副本。流程：
1. 改主仓代码 → `git commit`
2. 同步到 demo（前端 public 直接复制即生效；server/app 改动要 `npx next build --no-lint` + 重启）
3. 已整理的同步清单见 `HANDOVER-SYNC.md`（若存在）

### 4.2 我"映射"的部分（非标准工程流程，但可维护）

| 我的做法 | 为什么 | 抽离后怎么维护 |
|---|---|---|
| **前端直接改 `public/tomorrow.html`**（831KB 单文件） | 内测要快，无构建步骤；public 改动即时生效 | 直接编辑该文件即可（HTML+CSS+JS 内联）；改完刷新页面。主仓与 demo 两处要同步 |
| **启动脚本代替服务化** | 内测阶段没有运维体系 | `start-all.ps1` 已在；建议加计划任务（见三.2） |
| **tick 定时器用 PowerShell 循环** | 不依赖 Next 进程 | `routines-tick.ps1` 已在；start-all 会自动起 |
| **数据按文件/JSON 存** | 内测简单可靠 | 备份脚本已覆盖；恢复脚本已覆盖 |
| **agent 产出直接落主仓** | 加快并行开发 | 已提交的内容在 git 里；报告在 `C:\todaycap\*.md` |

### 4.3 抽离后**不能自动延续**的三件事（必须人工接手）

1. **前端直改的维护**：`tomorrow.html` 无构建/无组件化，后续大改需人工改（内测够用；产品化时必须组件化）
2. **服务进程**：没有 systemd/Windows 服务，靠计划任务或人工 start-all
3. **agent 并行开发**：`workflow`/多 agent 是我这边的能力；接手团队用常规开发流程即可

---

## 五、日常运维（抽离后接手人照做）

```
每天：
  · 看 C:\todaycap\logs\start-all.log（有没有启动失败）
  · 跑 backup.ps1（数据备份）
每两天：
  · 打开公网 https://31529052.r3.cpolar.cn 自测：登录→对话→记忆页→任务页→明天页
  · 看 demo\view-err.log 有没有报错
每周：
  · 跑回归：python C:\todaycap\regress-global.py（13 条链路）
  · 跑 archtest：cd demo && node server/tomorrow/archtest/fiveLayers.mjs --target 40
  · 检查 cpolar 隧道（免费版会断，断了重启 cpolar start default）
```

**常见故障**：

| 现象 | 原因 | 处理 |
|---|---|---|
| 公网 502/连不上 | cpolar 隧道断 / 3803 挂 | 跑 start-all.ps1 |
| 页面 500 | 改了 server 代码没 build | `npx next build --no-lint` 后重启 |
| 语音没反应 | 8091 挂了 / 证书 | 看 voice-bridge\err.log；HTTP 兜底可用 |
| 对话报"回执不完整" | 网络抖动（自动降级） | 已修：有文本不抛错；如仍出现看 view-err.log |
| 登录后跳 0.0.0.0 | 已修（相对 Location） | 如复现检查 app/login/route.js |

---

## 六、验收基线（抽离时这些必须是绿的）

```
✅ 公网 health 200
✅ 登录 beta05 / 退出后刷新回登录页
✅ 对话真流式 + 结构化呈现 + 追问缺件
✅ 记忆：说"记住X"→候选→确认→召回
✅ 任务：说"建个任务：X"→任务页可见
✅ 明天页：卡片事实块 + 四堆处置
✅ 语音：点一次连续说话
🟡 定时任务：机制在（tick 200），暂无例程实例（routines 0 条）
🟡 夜间整备：跑过 1 次（非当前账号）
✅ 全局回归 13/13
✅ archtest 24/40、35/56
✅ 备份可恢复（跑一次备份+恢复验证）
```

---

## 七、一句话交接

```
代码在 git（a916ecd），配置在 .env.local，数据有 backup.ps1，服务有 start-all.ps1。
抽离后：计划任务跑 start-all（开机起）+ 每日 backup，日常按第五节守则。
我直改的部分（前端单文件/脚本）都能人工维护——产品化时再工程化。
```
