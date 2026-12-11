# 归档 · tomorrow-muse 展示页（2026-12-11）

> 线：`slim/muse-archive-20261211`（worktree `D:\todaycap\wt-muse-archive`，基线 `master @ 3eeb915`）
> 决策：按主导任务「归档明天-muse（零链接展示页）」执行；不改 master、不动 3803 部署。
> 结论：`public/tomorrow-muse.html` 全仓库零页面链接，已移入本目录冻结；发布目录不再包含该页，middleware / next.config / server.js / server-3803.js 的引用同步清理。

## 1. 归档对象

| 项 | 值 |
|---|---|
| 原路径 | `public/tomorrow-muse.html` |
| 新路径 | `docs/archive/tomorrow-muse/tomorrow-muse.html` |
| 工作树字节（CRLF） | 1,516,211 B |
| git blob 字节（LF） | 1,507,328 B |
| 行数（LF） | 8,883 |
| git blob | `96439857e765ac1a51e1a84c22ae154b4dd958f4` |
| sha256（工作树 CRLF） | `f714aeb8f77eabd396eaead18928e8f578eba8553fc18a04198817583e1263d6` |

`git mv` 只改路径，blob 逐字节不变（任务不删历史）。页面本体未改一行；本目录 README 之外的改动全部是「引用清理」。

## 2. 零链接确认（移前，master 3eeb915）

```powershell
git grep -n "tomorrow-muse" -- public
# → public/sw.js:104  （通知目标回落，不是页面链接）
git grep -n "tomorrow-muse" -- app server middleware.js next.config.mjs server.js server-3803.js
# → middleware / next.config / server.js / server-3803.js 各 1 处配置；server/tomorrow 下 4 个静态测试读文件
```

- `public/` 内没有 `<a href>`、`location.href`、`window.open` 指向该页；它也不在 `manifest.json` 的 `start_url` 内。
- `docs/plan/ENTRY-CONSOLIDATION.md`（2026-12-05 盘点）已记录「全仓库零页面链接」；本次按该结论执行归档。
- **仓库外**可能仍有 cpolar 历史分享链接（无法从仓库证明不存在）；直链行为见 §5。

## 3. 配置与接线清理

| 文件 | 改前 | 改后 |
|---|---|---|
| `middleware.js` | `MUSE_PATHS` 含 `/tomorrow-muse.html` | 移除该路径（其余保护页不变） |
| `next.config.mjs` | `CSP_PAGES` 含 `/tomorrow-muse.html` | 移除（`/tomorrow.html`、`/card-v2-preview.html` 仍配 CSP） |
| `server.js` | gzip 直出条件含 `/tomorrow-muse.html` | 只保留 `/tomorrow.html` |
| `server-3803.js` | 同上（部署分支，保持与 server.js 同步） | 同上 |
| `public/sw.js` | `notificationTarget` 把 `/tomorrow-muse.html` 回落主入口 | **保留**，仅加注释说明页面已归档 |

`sw.js` 保留原因：历史推送通知的 `data.url` 仍是 `/tomorrow-muse.html?tab=tasks&taskId=…`，回落后仍能打开对应任务；`server/tomorrow/pushService.test.mjs` 对此有断言（「任务通知复用同源窗口，旧 Muse 通知保留相同任务查询」）。这不是页面链接，是兼容层。

## 4. 测试调整

- 4 个原本直接读 `public/tomorrow-muse.html` 的静态测试改读归档路径，断言内容不变：
  `feed-reversible.test.mjs`、`judge/judge.test.mjs`、`muse-wiring.test.mjs`、`task-progress-freshness.test.mjs`。
- `muse-wiring.test.mjs` 顶部新增 1 条「归档守卫」：归档文件存在、`public` 无此页、middleware/next.config/server 无引用、`sw.js` 回落仍在。
- `scripts/p5-manifest.json` 按评审流程刷新（测试文件摘要 + 用例总数 4241）。
- 全量 p5（本 worktree 实测）：`tests 4241 / pass 4240 / skipped 1（平台白名单）/ fail 0 / todo 0`。

## 5. 发布影响与验证

- `/tomorrow-muse.html` 不再有静态文件：
  - 账号模式（`TOMORROW_AUTHN_ENABLED=1`）未登录 → 302 `/user-login.html`（与其它受保护页一致）；已登录 → 404。
  - 账号模式关闭 → 404。
- 主入口不受影响：`/`（redirect `/tomorrow.html`）、`/tomorrow.html`、`/user-login.html` 仍 200；3803 部署入口的 gzip 快路径只对 `/tomorrow.html` 生效。
- `sw.js` 兼容：旧推送点击 → `/tomorrow.html`（保留 `tab`/`taskId` 查询）。
- 如需兼容仓库外旧分享链接，后续可单独加 302 `/tomorrow-muse.html → /tomorrow.html`；本线按任务要求只做归档与引用清理，不新增路由。

## 6. 回滚

```powershell
git revert <本线 commit>   # 页面 blob 与配置原样恢复
# 或手工：
Copy-Item docs\archive\tomorrow-muse\tomorrow-muse.html public\tomorrow-muse.html
git checkout -- middleware.js next.config.mjs server.js server-3803.js public/sw.js
node scripts/update-p5-manifest.cjs <回滚后用例数>
```

## 7. 证据位置

- 全量测试日志：`C:\todaycap\p5-muse-archive.log`
- 归档摘要：`C:\todaycap\auto-归档tomorrow-muse.md`
