# 日志泄露审计报告 / Log Leak Audit

- 生成时间: 2026-12-08T07:41:59.983Z
- 主机: WIN-37FQ9QLFHPN
- 扫描文件: 18（3299246 bytes）
- 个人文本探针: 426 条（来自 C:\todaycap\view-data）
- 结论: **发现需处理项**

## 1. 密钥/凭据规则命中

无（0 命中）。

## 2. 个人正文泄露（与 messages.json / memory.json 等真实文本匹配）

无（0 命中）。说明主访问日志 view-out/view-err 不含聊天/记忆正文。

## 3. 日志目录中的密钥文件（非 .log）

| 文件 | 大小 | 密钥变量数 |
|---|---|---|
| `demo-env.local.bak-20261206-221953` | 2118 | 5 |
| `demo-env.local.bak-20261206-222714` | 2433 | 6 |

> 这些文件是整份 env / 密钥备份躺在日志目录，属于 P0 泄露面：密钥应先轮换，再删除或移入收紧 ACL 的机密目录（不要只改 ACL 就当作已解决）。

## 4. 逐文件扫描明细

| 文件 | 分组 | 大小 | 行数 | 密钥命中 | 正文命中 |
|---|---|---|---|---|---|
| `D:\chatgpt today验证路径\demo-acceptance\view-out.log` | demo-access-log | 8425 | 74 | 0 | 0 |
| `D:\chatgpt today验证路径\demo-acceptance\view-err.log` | demo-access-log | 839 | 7 | 0 | 0 |
| `C:\todaycap\logs\backup.log` | ops-log-dir | 1850 | 19 | 0 | 0 |
| `C:\todaycap\logs\p5-baseline-agent85.log` | ops-log-dir | 1603402 | 21572 | 0 | 0 |
| `C:\todaycap\logs\p5-final-agent85.log` | ops-log-dir | 1607352 | 21644 | 0 | 0 |
| `C:\todaycap\logs\pre-restart-20261206-222038-out.log` | ops-log-dir | 104 | 2 | 0 | 0 |
| `C:\todaycap\logs\pre-restart-20261206-222038-view-err.log` | ops-log-dir | 839 | 7 | 0 | 0 |
| `C:\todaycap\logs\pre-restart-20261206-222038-view-out.log` | ops-log-dir | 13815 | 115 | 0 | 0 |
| `C:\todaycap\logs\pre-restart2-20261206-222718-view-err.log` | ops-log-dir | 836 | 7 | 0 | 0 |
| `C:\todaycap\logs\pre-restart2-20261206-222718-view-out.log` | ops-log-dir | 4292 | 32 | 0 | 0 |
| `C:\todaycap\logs\privacy-harden-acl.log` | ops-log-dir | 11257 | 128 | 0 | 0 |
| `C:\todaycap\logs\runtime-switches.verify.log` | ops-log-dir | 10004 | 121 | 0 | 0 |
| `C:\todaycap\logs\start-all-run-20261206-222718.out.log` | ops-log-dir | 2276 | 36 | 0 | 0 |
| `C:\todaycap\logs\start-all.log` | ops-log-dir | 8935 | 111 | 0 | 0 |
| `C:\todaycap\logs\sync-build.log` | ops-log-dir | 21756 | 305 | 0 | 0 |
| `C:\todaycap\logs\sync-demo.log` | ops-log-dir | 3139 | 59 | 0 | 0 |
| `C:\todaycap\logs\sync-install.log` | ops-log-dir | 21 | 3 | 0 | 0 |
| `D:\chatgpt today验证路径\voice-bridge\out.log` | voice-bridge-log | 104 | 2 | 0 | 0 |

## 5. 限制

- 只审计本脚本默认/指定路径下的日志文件，不覆盖未列出的临时日志。
- 个人正文匹配用 12 字符前缀探针，改写过/被截断/分行的正文可能漏检。
- 不打印任何密钥/正文原值；如需脱敏副本：`node scripts/ops/log-audit.mjs --redact <src> --out <dst>`。

