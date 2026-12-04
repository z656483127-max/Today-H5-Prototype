# 管理旁路资料写口修复（P1-1）：profile 写口迁新 CAS 权威

主仓 `Today-H5-Prototype`；基线 master `b1014e4`（并行 P1-2 先提交 `12e5d34`，本修复在其后）。本批只修 P1-1，不含/不改并行 P1-2（部署入口 recover 轮询）文件。

## 一、问题与根因

`MANAGE_BYPASS=1` 时 `POST /api/tomorrow/profile`（改称呼/身份）返回 **200 但静默不生效**。

根因链路（交叉验证发现成立）：

1. `server/tomorrow/readModels/profile.js` 的 `writeProfileFields` 仍直写旧 `explicitPrefs`；
2. #11 收尾把旧偏好端口包成 `managedAdapter`：开态下 `create/updateText/remove` 要求 `operationId`，
   否则返回 `{ok:false, code:'version_required'}`，并在有参数时改走 `managementPreferences.compareAndSet`；
3. profile 写口既不传 `expectedVersion/expectedHash/operationId`，也**不检查返回值** → `version_required`
   被吞掉，接口照样 200；读口（已合并新权威）自然读不到新值。「200 静默不生效」= 写失败被忽略。

## 二、修法（与 #11 偏好写口迁移同一模式，关态行为不变）

1. **新 CAS 批量 payload `preferenceEntries`**（`server/store/managementPreferences.js`）：
   一次提交多条偏好条目（资料页「称呼+身份」是一次保存多行）。顺序为「整批形状/ID/内容校验 →
   `preferences.edit` 能力校验 → 原子写入」；同批重复 id、任一条文本非法整批 `invalid_content`，
   不留半写入。单条 `preferenceEntry` payload 保留不变（偏好写口不受影响）。
2. **新写口 `writeManagedProfileFields`**（`server/tomorrow/readModels/profile.js`，仅开态调用）：
   - 由 patch 组装条目（值 → `称呼：X` / `身份：X`，空值 → `remove` 墓碑）；
   - 缺 `operationId` → `{code:'version_required', status:409}`，不再静默；
   - 一次 `managementPreferences.compareAndSet({actor, operationId, expectedVersion, expectedHash,
     payload:{type:'preferenceEntries', entries}, nowMs})` → 一次资料保存只加一个版本；
   - 失败透传 CAS 语义码（`version_conflict`/`operation_conflict`/`capability_denied`/`invalid_input`/
     `storage_error`/`manage.sqlite_required`），成功回读**合并后**的字段（旧表行仍兼容可读）。
   - **旧 `writeProfileFields` 一字未改**，关态继续走原直写/删除语义。
3. **`updateProfile` 开态分支**（`server/tomorrow/application/profile.js`）：
   开态走新写口并把错误映射为 `{object:'error', code, message}` + 对应状态（409/403/400/503），
   成功 200 返回 `{object:'profile', userName, identity}`；关态保持原路径与返回形状。
   HTTP 路由 `app/api/tomorrow/profile/route.js` 无需改动（body 原样下传）。

## 三、测试（新增 `server/tomorrow/manage-profile.test.mjs`，7 组，已登记 `p5TestFiles`）

隔离：临时目录 + SQLite；不读仓内 `.data/`；不联网；不启动 Next 进程（路由直接调用）。

| 组 | 覆盖 |
|---|---|
| 1 开态真生效 | 授权后 HTTP POST 两字段 → 200；GET 与旧读口（chat 称呼消费的 `explicitPrefs.listByOwner`）都读到；`preferenceEntries` 落库 + 回执；旧 `preferences` 表零写入；显式清空 = 墓碑（读回未设置） |
| 2 重放/冲突 | 同 operationId 同载荷重放 200 且版本不再增；同 operationId 异载荷 409 `operation_conflict` 不改写；同版本并发只一个成功、另一个 409 `version_conflict` |
| 3 权限拒绝 | 缺 operationId → 409 `version_required` 且不写；未授权 → 403 `capability_denied`；授权后撤权 → 403 且零写入（逐次核验，不靠总开关） |
| 4 关态零变化 | `MANAGE_BYPASS=0`：写/带 CAS 参数写/清空均走旧 `explicitPrefs` 原语义；管理权威 `deepEqual` 前后一字节不动 |
| 5 批量原子性 | 非法条目/重复 id 整批 `invalid_content` 且零写入；合法批量一次 +1 版本、两条同生；写口缺 CAS 拒绝不改写 |
| 6 读合并边界 | 开态旧表行可见但非权威；同 id 新权威覆写优先；墓碑删除后不再显示且旧表行本身不被改写 |
| 7 入口语义 | 无会话 401；字段类型非法 400 `demo.invalid_input` 且不写（迁移不破坏既有入口语义） |

### 命令与结果（本工作树实测）

| 命令 | 结果 |
|---|---|
| `node --test server/tomorrow/manage-profile.test.mjs` | **7/7 pass** |
| `node scripts/run-p5.cjs`（全量） | **2428 tests / 2428 pass / 0 fail，exit 0**（原始输出见 `manage-profile-full-20261204.txt`；相对 #11 交付口径 2414：master 另含 generate-rev3 的 schemaV2 +6，本修复 +7，工作树同时含并行 P1-2 的 +1） |
| `node --test server/tomorrow/archtest/{fiveLayers,dependencies,p0}.test.mjs` | **13/13 pass** |
| `node server/tomorrow/archtest/fiveLayers.mjs --target` | 原范围跨级 **24/40**；完整运行时 **35/56**（与基线一致，无新增跨级边） |
| `git diff --check` | 通过 |

原始输出：`docs/deliveries/manage-profile-full-20261204.txt`（全量）、`manage-profile-arch-20261204.txt`（架构）。

## 四、未验证 / 边界（不得据此称管理闭环完成）

1. **前端未适配**：旧调用方（含 public 里的本地演示 UI）不发 `expectedVersion/expectedHash/operationId`，
   开态会得到 409 `version_required`（这是契约要求，默认关不受影响）；本轮未改前端。
2. **未做真实进程/HTTP/浏览器验收**：路由以合成 `Request` 直调；未启动 Next 服务实跑
   `POST /api/tomorrow/profile`；未验证账号模式（`TOMORROW_AUTHN_ENABLED=1`）下的真实入口。
3. **JSON Store 后端 fail-closed**：开态管理 CAS 在 JSON 后端返回 `manage.sqlite_required`（503），
   与既有管理能力一致；真实部署需 SQLite。
4. **同类残留（未修，超出本 P1 写域）**：`app/api/tomorrow/settings/route.js` 的 theme/fontSize/voice
   写口同样是「开态直写 `explicitPrefs` 且忽略 adapter 错误」结构，存在同型静默不生效风险，建议另派。
5. GET 读模型四层中「称呼」显示取自 `personProfile.selfStatements`（既有语义，未变）；profile 写口的
   称呼/身份落在显式偏好域，`GET` 顶层 `userName/identity` 与 chat 称呼消费者可读到（本轮测试覆盖）。

## 五、本批文件

- 修改：`server/store/managementPreferences.js`（+14 行：`preferenceEntries` 批量 payload）、
  `server/tomorrow/readModels/profile.js`（+26 行：`writeManagedProfileFields`）、
  `server/tomorrow/application/profile.js`（开态分支+错误映射；关态原路径）、`package.json`（p5TestFiles +1）。
- 新增：`server/tomorrow/manage-profile.test.mjs`（7 组）、本文件、
  `manage-profile-full-20261204.txt`、`manage-profile-arch-20261204.txt`。
- 未改：`app/api/tomorrow/profile/route.js`（无需改）、`server.js`、`manage-closeout.test.mjs`、`BOARD.md`
  （后三者属并行 P1-2 写域，本提交不包含）。
