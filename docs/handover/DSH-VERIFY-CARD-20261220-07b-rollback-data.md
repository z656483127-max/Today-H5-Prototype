# DSH 任务卡 07b：版本回滚的数据核对补做（2026-12-20）

> 卡 07 的 P1–P9 和关开关回滚都已通过。**只有版本回滚的数据核对没做成**：旧版 `16dfe40a` health 正常，但 QA 登录后读到的提醒和记忆是空的。本卡补上这一步，**不再依赖旧版的会话和接口**。

## 一、先说清楚为什么旧版「读到空」不像数据丢了

- `16dfe40a` 到 `20390713` 之间，**登录、会话、owner 读取、事件和记忆接口、迁移文件全部没有改动**（`git diff --stat 16dfe40a 20390713 -- app/api/auth app/api/tomorrow/session server/tomorrow/authn middleware.js server/p5 app/api/tomorrow/events app/api/tomorrow/memory server/tomorrow/ownerRead.js server/data/migrations` 输出为空）。唯一和存储相关的改动是 `memory.js` 加了一个可选参数（S3），不改数据格式。
- 切回新版后，提醒和记忆都在。
- 所以更可能是**旧版进程的运行环境和新版不一样**：数据目录 `STORE_DATA_DIR`、`TOMORROW_AUTHN_ENABLED`、存储后端开关（`TOMORROW_STORE_*`）之一不同，导致旧版读的是另一份数据或另一个 owner。请先对比两次部署的环境变量（只比名字和是否一致，不要贴值）。

## 二、补做：用只读快照核对（不依赖被测版本）

新工具 `scripts/ops/data-snapshot.mjs`（本 PR）：直接只读打开数据目录里的 SQLite 和 JSON，按 owner 统计每张表、每个文件里他有几行，并给出 id 集合的哈希。**不输出任何正文**，SQLite 以只读方式打开，服务运行中也能跑。

```bash
node scripts/ops/data-snapshot.mjs --data-dir <预发 STORE_DATA_DIR> --owner <QA ownerId> --out snap-1-new.json
```

步骤：
1. 新版（`20390713` 或之后）运行中，QA 建 1 条提醒 + 1 条记忆 → 快照 **snap-1**。
2. 回滚到 `16dfe40a`，**确认它的 `STORE_DATA_DIR` 和新版是同一个目录** → health ok → 快照 **snap-2**。
3. 切回新版 → 快照 **snap-3**。
4. 三份快照的 `sources` 逐项相同（行数和 ids 哈希都一样）= 回滚没有丢数据，也没有改数据。

另外在第 2 步，旧版上用同一个 QA 登录，调 `/api/tomorrow/session`（或页面的账号信息），记下它认的是哪个 owner（只写是否等于 QA 的 owner，不贴会话）。如果 owner 对上了但 events 仍是空，再看旧版进程的 `STORE_DATA_DIR`。

## 三、回传

- 三份快照（不含正文，可以直接提交到 `docs/plan/card07/`），加上两次部署环境变量的对比结论（只写哪些名字不一致）。
- 结论写「版本回滚数据核对：通过 / 不通过」。
