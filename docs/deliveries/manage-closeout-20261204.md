# 管理收尾批次（#11 closeout）：旧写口迁移 + memory.edit 授权 + report 对象级收窄 + 队列重启恢复

分支 `gpt/manage-closeout`；基线 `ed0cc5f`（gpt/manage-impl 合并后）。
接手 GPT 未提交半成品（16 改 + 2 新增未跟踪）逐项复核、修正、补测试与交付；本批提交见 `git log`（contract 修订提交 99f7215，收尾实现提交紧随其后）。

## 一、接手时半成品的问题与修正

复核对象：MANAGE-MAP v1 + 2026-12-04 report 语义修订（本次 cherry-pick 自 master 9a4d8ab，99f7215）；旧偏好写口（`server/tomorrow/preferences.js`、`application/preferences.js`、`application/persistence.js`、偏好 HTTP 路由）；`application/memory`/memory 路由；`brakePolicy`/`judge/decide`；`application/manage`/`manage.recover`/`recover` 路由/`server.js`；`feedback.js`。

发现并修正（均有新测试覆盖）：

1. `server/store/managementPreferences.js`：`preferenceEntry` 载荷形状非法与能力撤销被混为 `capability_denied`；改为“先形状/ID 校验（invalid_content）→ 内容校验 → 能力校验（capability_denied）”。
2. `server/tomorrow/authn/ownerStore.js`：`managedAdapter` 的 `remove` 会把 `text: undefined` 一并序列化，`canonicalJson` 对 undefined 抛错，删除路径实际不可用；改为 remove 载荷不携带 text，并清理认证分支里恒死的二次合并分支。
3. `server/tomorrow/preferences.js`：`deletePref` 缺 `version_required` 与 id 校验（与 upsert 口径不一致）；`upsertPref` 在合并读失败时抛异常出 500；`manage-text`（管理内容偏好）响应行缺失。已补齐。
4. `app/api/tomorrow/preferences/route.js`：GET 在合并读失败时抛出未捕获异常；改为显式 503 `store.unavailable`。
5. `app/api/tomorrow/preferences/[id]/route.js`：DELETE 错误码只分 404/其余；改为透传 CAS 的 `version_required`/`version_conflict`/`capability_denied`。
6. `server/tomorrow/application/manage.js`：`process` 的 adjust 分支只靠 CAS 兜底，排队期间撤权会先撞到过期 expectedVersion → 报 `version_conflict`；增加“执行前重验 preferences.edit”，撤权后明确 `capability_denied`（有回执的已应用重放不受影响）。
7. `server/tomorrow/readModels/reportPolicy.js`：读端口/任务缺失会抛异常；补显式 `inactive/unavailable`，并返回命中的目标版本，便于消费者/测试核对。
8. `middleware.js`：账号模式 `SCOPED_APIS` 缺 `manage`，`/api/tomorrow/manage` 恒 404 `authn.route_unavailable`（真实入口不可达）；补 `manage`（开关关时仍由路由返回 404）。
9. `server/tomorrow/feedbackDecision.js`：GPT 只留了一个空行改动（无语义），已回滚，避免噪音。

## 二、三个消费者迁移结论（本批真正的“收尾”）

1. **旧偏好写口 → 新 CAS**：`MANAGE_BYPASS=1` 时 `upsertPref`/`deletePref` 以及 `/api/tomorrow/preferences` POST、`/[id]` DELETE 全部改走 `StorePort.managementPreferences.compareAndSet`（expectedVersion+expectedHash+operationId；同 operationId 幂等、异载荷冲突、撤权拒绝）；读口（`listPrefs`、`explicitPrefs.listByOwner`）合并新权威内容偏好，judge 的「简洁」消费者（`decide.concise`）与 `briefInputs` 因此读到管理文本。旧 JSON 行仍可读，但不再成为新权威；删除只留墓碑（null），不复制旧表行。开关默认关，关态行为与旧路径字节一致。
2. **memory.edit 编辑授权**：`application/memory.requireMemoryEdit` 在 `MANAGE_BYPASS=1` 时按“本人 + memory.edit=granted”前置拒绝；接入既有记忆编辑通道（`ownerMemory.save/correct/insert/rename/remove`、`/api/tomorrow/memory/[id]` PATCH/DELETE、`/refresh` POST），实际写入仍走记忆域自己的 version CAS 与撤销链，管理层不直写事实。`manage.read` 的 `memory.edit` 由 `applySupported:false` 改为 `true`（路由确已接入）。
3. **report：对象级收窄 + 可撤回 + 换版本重新判定**：反馈记录 `kind=rating/rating=down/reportTargetVersion/targetScope=task_version`（theme 恒 null，不扩主题）；`readModels/reportPolicy` 只按“本人 + 同任务 + 同目标版本”命中；`judge/decide` 把 `keep→reform`（give_now→give_brief，附「可撤回」理由），`brakePolicy` 暂停自动投递（hold、canOverride:false），两者都不写算法参数/阈值（operation 记 `negativeSample:true`、`thresholdChanged:false`、`objectPolicy:'narrow_current_version'`）；撤回用既有 `DELETE /api/tomorrow/feedback/[id]`（删行即失效），目标版本变化即视为新对象重新判定。
4. **队列重启恢复**：反馈权威里持久 queued 操作（`manageQueued`）；新增 `POST /api/tomorrow/manage/recover`（仅 `MANAGE_BYPASS=1` + `x-guardian-token`，middleware 内部守护白名单），`server.js` 在开关开且配置 GUARDIAN_TOKEN 时启动 1s 首轮 + 60s 轮询；`recover` 逐条 `process`，执行前重验能力/目标版本，已应用回执幂等（不重复落反馈、不重复改偏好）。

## 三、测试与验证

新增专项 `server/tomorrow/manage-closeout.test.mjs`（20 组，已登记 `package.json` 的 `p5TestFiles`）：report 策略/落库/撤回/换版本、判定链与推送刹停、manage report 负样本不改阈值、旧写口→新 CAS（服务层+HTTP 路由）、旧读口消费新权威、memory.edit 服务层与 HTTP 授权、队列重放/目标漂移/撤权重验、recover 真实入口（关态 404/错 token 403/恢复/幂等）、middleware 入口接线与 server.js 轮询接线、能力读面。

命令与结果（本工作树实测）：

| 命令 | 结果 |
|---|---|
| `node scripts/run-p5.cjs`（全量 253 个测试文件） | **2414 tests / 2414 pass / 0 fail**，exit 0（原基线 2394，本批 +20） |
| `node --test server/tomorrow/archtest/{fiveLayers,dependencies,p0}.test.mjs` | **13/13 pass** |
| `node server/tomorrow/archtest/fiveLayers.mjs --target` | 原范围跨级 **24/40**；完整运行时 **35/56**（只减不增基线），exit 0 |
| `git diff --check` | 通过 |

原始输出：`docs/deliveries/manage-closeout-full-20261204.txt`（全量测试）、`docs/deliveries/manage-closeout-arch-20261204.txt`（架构）。
隔离口径：测试使用 mkdtemp + SQLite 临时目录，不读仓内 `.data/`，不联网，不启动 Next 进程（路由/中间件以合成 `Request` 直接调用）。

## 四、未验证 / 剩余缺口（不得据此宣称管理闭环完成）

1. **未做真实进程/HTTP/浏览器验收**：未启动 Next 服务器实测 `POST /api/tomorrow/manage/recover`、未重启进程验证 `server.js` 轮询、未实测真实推送供应商；`server.js` 接线仅做源码级断言，队列恢复在服务/路由层验证。`npm run verify`（db-check/smoke/check-boundaries）未跑：smoke 需 :3000 活服务，db-check 会写仓内 `data/app.sqlite`，不属于本隔离批次（沿用前几批“全量 p5 + 架构”口径）。
2. **task 没有真实版本列**：tasks 存储只有 `createdAt`（无 version/updatedAt），管理侧目标版本回退到 `createdAt`（不可变）。因此真实任务上“换版本重新判定”实际退化为“撤回前一直生效”；`reportPolicy` 已支持 `task.version` 优先，但未新增任务版本列（契约明确不引入新存储引擎/表，超出本批）。`reportTargetVersion` 只存反馈 JSON 权威，事件投影未加为一级字段。
3. **前端尚未适配新协议**：旧偏好/记忆编辑 UI 不发送 `expectedVersion/expectedHash/operationId`，`MANAGE_BYPASS=1` 时旧调用会得到 409 `version_required`（默认关不受影响）。前端需先读 `GET /api/tomorrow/manage` 快照再提交；本批未改 public/前端。
4. **部署未发生**：`MANAGE_BYPASS=1`/`GUARDIAN_TOKEN` 未写入 demo-acceptance 的 `.env.local`，未 rebuild/重启；生产仍默认关。
5. **JSON 后端边界不变**：管理 CAS 在生产 JSON 后端仍 fail-closed（`manage.sqlite_required`），仅 `MANAGE_JSON_ISOLATED_TEST=1` 隔离测试可用；真实部署需 SQLite。
6. **能力授予只有 API**：没有 capabilities 管理 UI；`memory.edit`/`preferences.edit` 的授予依赖 `POST /api/tomorrow/manage`（type:grant）。

## 五、本批文件

修改（16）：`app/api/tomorrow/memory/[id]/refresh/route.js`、`app/api/tomorrow/memory/[id]/route.js`、`app/api/tomorrow/preferences/route.js`、`app/api/tomorrow/preferences/[id]/route.js`、`middleware.js`、`package.json`、`server.js`、`server/store/managementPreferences.js`、`server/tomorrow/application/manage.js`、`server/tomorrow/application/memory.js`、`server/tomorrow/archtest/fiveLayers.mjs`、`server/tomorrow/authn/ownerStore.js`、`server/tomorrow/brakePolicy.js`、`server/tomorrow/feedback.js`、`server/tomorrow/judge/decide.js`、`server/tomorrow/preferences.js`。
新增（3 + 2 证据）：`server/tomorrow/readModels/reportPolicy.js`、`app/api/tomorrow/manage/recover/route.js`、`server/tomorrow/manage-closeout.test.mjs`；`docs/deliveries/manage-closeout-full-20261204.txt`、`docs/deliveries/manage-closeout-arch-20261204.txt`。
契约：`server/tomorrow/judge/contract/MANAGE-MAP.md` 的 report 语义修订（99f7215）。
