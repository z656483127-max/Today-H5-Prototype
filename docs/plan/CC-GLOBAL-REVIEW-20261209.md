# cc 全局梳理 + 复测（2026-12-09）

> 口径：云端 Linux / Node 22.23 实跑；真模型走代理（flash+think）；DSH 12-08~09 的 ~50 个提交逐条对照 ENGINEERING-LIST / handoff-docs 核过。

## 一、门禁（合并 DSH ccmeth 三线后重跑）

| 门 | 结果 |
|---|---|
| `npm run test:p5` | **exit 0**：3750 用例，pass 3748 / fail 0 / skip 2（2 个 Windows 专用，白名单内） |
| archtest | 20/20 |
| fiveLayers --target | 原范围 20 / 完整 31，无新边 |
| p5 隔离 | 主库 unchanged:true |
| TCK 场景 | 15 卡 0 问题（基线 15 ✓） |
| repo-syntax-check（DSH 新门） | SYNTAX OK（Linux 无 PowerShell，ps1 显式 skipped） |

### 这轮修的门禁断点（都是「同一份清单在两个平台互相打红」）

1. **cases 口径跨平台**：DSH 12-08 把 cases 定为 Windows 的 pass 数（3727），Linux 有 2 个 Windows 专用用例 skip → pass 3726 恒红。改为 **cases = 用例总数（pass+skip）**，skip 由白名单单独管；`update-p5-manifest.cjs N` 的 N 同口径。Windows/Linux 都绿。
2. **Node 22 JUnit 不写 `file` 属性**：skip 归属恒为 `<unknown>` → 门红。改为：无 file 属性时，用例名在**白名单文件源码里恰好命中一个**才归属，否则仍 fail-closed；补单测 ⑤（命中 / 两文件同名不归属 / 不给候选不归属）。
3. 白名单补 Linux 侧 skip 文件 `server/tomorrow/owner-slots.test.mjs`（Windows 场景写锁重试，只在 Windows 跑）。
4. **DSH 新语法门在 Linux 恒红**（合并 9801e7c 后发现）：`repo-syntax.test.mjs` 先断言 `ps1.checked >= 1` 再看 skipped，无 PowerShell 平台 checked 恒 0。改为「至少有 ps1」按 tracked 清单数判，PowerShell 可用时再要求 checked ≥ 1。同一类问题第三次出现：**只在一个平台验过的门，换平台就红**——加进手册踩坑表。
5. DSH 合并后的 manifest `cases: 3747` 仍是 Windows pass 数口径；按新口径刷成总数 3750。

## 二、真模型复测（图谱开 vs 关）

| 集 | 图谱开（RELATION_EXTRACT=1） | 图谱关 | 基线 |
|---|---|---|---|
| R1（100 题 + 干草堆 1500） | **97/100**（single 29/30 · update 20/20 · temporal 19/20 · multi 19/20 · abstain 10/10） | 97/100（同分；multi 错的是另一题） | 97/100 |
| R2（19 题 ×3） | 19/19 | — | 19/19 |
| R2 + 干草堆 | 19/19 | — | — |
| 关系抽取 k=3 | 57/57（重跑 56/57，一次模型漏人） | — | 38/38（k=1） |
| 过时+关系合并调用 | 9/9 | — | 新增（I-11） |
| 1 跳集 | 4/4 | 0/4 | — |

**结论**：图谱开不退步（R1 97=97=基线，R2 两种都满分）。两边共同失分 `mem-single-011`（腰椎，零词面重合）、`mem-temporal-007`（模型说「9 点是我估的」被判编造）；各自另错 1 道 multi（开：multi-020 推算出门时间；关：multi-001 清单），属单次波动。开关维持线上开启。

## 三、本轮代码修复

- **关系抽取 p8 回归**（「我爸和我哥周末来」丢哥哥）：DSH 的 `entityValidate` 拒单字名，模型偶尔给「爸/哥」→ 被丢。改为解析时先把单字亲属补全（爸→爸爸…）再校验；prompt 加多人例句。单测已补。
- **误加闸撤回（教训）**：一度把「跳槽 → 旧同事边失效」挂到 `TOMORROW_RELATION_EXTRACT` 下，被 DSH 的 `relation-temporal` 测试拦下：失效只让旧数据更准，关开关后也该生效。已撤回并在 admission.js 写明原因。**改行为前先搜现有测试/意图。**
- `one-test.cjs` 走 tap reporter（I-09）；Playwright 只云端预装写进手册（I-10）；关系测评加合并调用小集（I-11）。

## 四、handoff-docs I-01..I-12 结清情况

| 项 | 状态 |
|---|---|
| I-01/03/04/06 | DSH 已修 |
| I-02/05/09/10/11 | cc 已修 |
| I-07 | 部署开 `TCK_SOURCE_RELATIONS=1`，已解 |
| I-08（旧协作分支） | 已解：远端只剩 3 个 dsh/fix 分支，且全部已并入 master（可删，DSH 决定） |
| I-12 | DSH 完成 A5 预算覆盖，已解 |

## 五、仍开着的风险 / 断点（按优先级）

1. **证据只在 DSH 本机**：67 份文档引用 139 个 `C:/todaycap/...` 路径，云端和别人复核不了。建议：关键测评 JSON/报告进 `docs/deliveries/` 或 `data/` 下的仓内路径，`C:/todaycap` 只放大文件。
2. **Windows p5 偶发 hang**（DSH 793b4e1：`chat-context-provider.test.mjs` 第 5 例）：Linux 未复现；需 DSH 在 Windows 上加 `--test-timeout` 定位。
3. **infoflow 三批修复未上真机**：单测过，真机（手机端）没走过。
4. **未做项**：A1（思考 vs 不思考对比）、C0、B1（DashScope，用户未给密钥，不再要）、A3（影子周 12-08 起，12-15 后看数）。
5. **R1 固定失分题**：`mem-single-011`（腰椎，零词面重合，向量能救 → B0/B2）、`mem-temporal-007`（模型自报「估的 9 点」，判编造；属提示/打分口径问题，开关无关）。

## 六、与 DSH 当前线的边界

DSH 线：LABEL_PRODUCER 进 usageLedger + 合并后语法门（`repo-syntax-check.mjs`、pre-commit）。cc 本轮动了 `scripts/run-p5.cjs`、`scripts/p5-skip-gate.cjs(+test)`、`scripts/p5-manifest.json`、`scripts/update-p5-manifest.cjs`：**manifest.cases 现在是用例总数**，以后刷新传 `# tests` 的数，不是 pass 数。DEV-PLAYBOOK 里「看 pass 数与 manifest 一致」那行已按新口径改。
