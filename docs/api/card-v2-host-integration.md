# 卡片 v2 宿主接入说明（renderer 消费、hostContext、反馈与 evidence）

> 适用：`public/card-v2-renderer.js`（CARD-SCHEMA v2 / rev3 分层拒绝）与卡片 API `POST /api/generate/v1/card`。
> 本文件只讲宿主侧接线，不改契约；契约以 `server/tomorrow/judge/contract/CARD-SCHEMA.md` 为准。

## 一、拉取卡片：消费 `{card, taskVersion}` 信封

真实接口返回信封（不是裸卡）：

```http
POST /api/generate/v1/card   {"taskId":"plan-43d3…"}
200 {"card":{…CARD-SCHEMA v2…}, "taskVersion": 7}     // taskVersion = task.version ?? updatedAt ?? createdAt
409 {"object":"error","code":"card_v2.task_version_unavailable"}   // 拿不到权威版本，不要渲染/不要反馈
409 {"object":"error","code":"card_v2.task_version_conflict"}      // 读完后又变更，刷新重试
```

**`taskVersion` 是任务权威版本；`card.version` 是卡片迁移/内容版本，二者不可互换。**

最小渲染：

```js
const res = await fetch('/api/generate/v1/card', { method:'POST', headers:{'Content-Type':'application/json','X-Requested-With':'fetch'}, body: JSON.stringify({ taskId }) });
if (!res.ok) { /* 409/404：显示受控失败态，不要渲染半张卡，也不要把 card.version 当反馈版本 */ return; }
const envelope = await res.json();                    // { card, taskVersion }
const host = document.querySelector('#mount');
host.replaceChildren(CardV2Renderer.renderEnvelope(envelope, {
  hostSlots: {},                                      // 可选：{actions, updatedAt} 运行时覆盖
  hostContext: { taskId, onFeedback(payload) { /* 卡外 UI 更新 */ } }
}));
```

- `renderEnvelope(envelope, {hostSlots, hostContext})` 会把 `envelope.taskVersion` 自动并入 `hostContext.taskVersion`；
- 宿主要覆盖 `taskVersion` 时显式传 `hostContext.taskVersion`（一般不需要）。

## 二、`hostContext` 与反馈启用条件

```ts
hostContext = {
  taskId?: string,            // 任务 id；缺省时回退 card.evidence.sources[].taskId（真实管线卡自带）
  targetId?: string,          // taskId 的别名
  taskVersion: number | string,  // 任务权威版本（必填才能启用反馈）
  onFeedback?: (payload) => void, // 受理/完成/失败回调，不参与启用判定
  manageSnapshot?: { version:number, contentHash:string } // 可选：adjust 的 CAS 快照（不传则 renderer 自己 GET）
}
```

启用反馈（report / useful / not-interested / adjust）需要：**hostContext 是对象 + taskVersion 合法（number 或非空字符串）+ taskId 可解析**；
`onFeedback` 不是启用条件。

禁用时按钮全部 `disabled` 并显示对应原因（P1-5 细化）：

| reason | 条件 | 提示 |
|---|---|---|
| `host_context_missing` | 第二参/第三参都没有 hostContext | 未提供 hostContext：反馈已禁用（宿主需传 hostContext.taskId + taskVersion） |
| `task_version_missing` | taskVersion 为 undefined/null | 版本未知：反馈已禁用（宿主需传 hostContext.taskVersion） |
| `task_version_invalid` | taskVersion 非 number/非空字符串 | 任务版本不合法：反馈已禁用（需 number 或非空字符串） |
| `task_id_missing` | taskVersion 有，但 hostContext 与 evidence 均无 taskId | 缺少任务 id：反馈已禁用（宿主需传 hostContext.taskId，或卡片 evidence.sources 携带 taskId） |

宿主可随时自检（不需要渲染）：

```js
CardV2Renderer.resolveFeedbackTargetState(card, { taskId, taskVersion }); // {target, reason}
CardV2Renderer.resolveFeedbackTarget(card, hostContext);                  // target | null
CardV2Renderer.resolveTaskId(card, hostContext);                          // taskId | null
```

### 传参兼容

```js
renderCard(card, { hostSlots, hostContext })   // 推荐
renderCard(card, hostSlots, hostContext)       // 兼容旧 hostSlots 直传 + 第三参
renderCard(card, { taskId, taskVersion })      // 兼容误把 hostContext 当第二参：按 hostContext 处理并 console.warn 一次
```

## 三、反馈提交（renderer 内部已接独立用户入口 `/api/tomorrow/feedback/card`）

- `GET /api/tomorrow/feedback/card` → `{snapshot:{version,contentHash}, preferenceText, capabilities:[{capabilityId:'preferences.edit',state,…}], operations}`；`POST` `{action:'report'|'useful'|'not-interested'|'adjust', operationId, targetType:'task', targetId, targetVersion}`。
- 该入口**不依赖 `MANAGE_BYPASS`**：`MANAGE_BYPASS=0` 时四类反馈仍可用，管理端点保持关闭；`MANAGE_BYPASS=1` 时同样可用。成功同步返回 **200** `operationStatus:'applied'`（并带 `feedbackId`）；`onFeedback({action, operationId, accepted, done, status, code, feedbackId, recovered})` 在完成/失败时回调，宿主可据此更新卡外 UI。失败按 400/403/404/409/503 + `code` 如实展示，不静默、不假装成功。
- operationId 异常恢复（task-120/123）：`POST {action:'recover', operationId}` 是独立用户恢复动作，只处理本人已 `queued` 的四类卡片操作（内部复用同一 `manage.process` 的权限/目标版本重验与回执），**不调用 `/api/tomorrow/manage/recover`、不依赖管理开关**。渲染器在每次提交前会先 GET 本人 operations，把所有遗留 `queued` 操作经 `recover` 恢复；响应丢失/断网/5xx/202 时把 `{operationId, request}` 记为本机 pending，重试/刷新后复用同一 operationId 重放或恢复（同 operationId 同载荷幂等、异载荷 409 `operation_conflict`）；确定 applied 或 4xx 后清理 pending。`applied` 恢复回读标 `recovered:true`，不重复落库、不重复发学习事件。pending 可能含偏好文本：本机保留期由 24h 缩短为 **2h**，保存与**加载**都会过滤过期/非法记录（过期记录不参与恢复/重放，加载时同步清理本地键）；内存 pending 与本地键均按 `tm-owner` 隔离，切号/退出经 `storage` 事件、`pagehide`/`beforeunload`、下次读取检测及新登录首次加载清理旧 owner 的记录；在途请求遇切号/退出不再回写旧 owner pending。
- adjust：先 GET 最新快照；若 `preferences.edit` 为 `unknown`，第一次点击「提交调整」只提示并切换按钮为「允许并提交」，用户再次明确点击才带 `consent:true` 调 `POST {action:'authorize-preferences',…}` 授予本人 self-scope 授权，再带 `expectedVersion/expectedHash` CAS 提交 `content:{text}`（服务端上限 500 字；renderer 上限仍为契约 2000 字，>500 时如实显示服务端拒绝）。`revoked` 的授权不能由该入口自助恢复，adjust 返回 403 `capability_denied`。
- 下游：`useful`/`not-interested` 落反馈并触发 `feedback.given`/`card.dispositioned` 学习事件与慢回路（`qualityTopic`，`theme` 仍为 null，不扩主题禁提）；`not-interested` 使 feed 判定跳过当前卡；`report` 仅收窄本人×同任务×目标版本（`reportSource:'card-feedback'`），换版本/他人/撤回失效；`adjust` 写入管理偏好 `content.text`，`GET /api/tomorrow/preferences`（含 `manage-text` 行）与 feed 简洁判断可读回；`GET /api/tomorrow/settings` 只解析主题/字号/语音并返回 `version/contentHash` 元数据，**不返回** adjust 的自由文本。
- 兼容：管理端仍可继续调用 `POST /api/tomorrow/manage`（仅 `MANAGE_BYPASS=1`，202 queued + GET operations + process 重试语义不变）。

### CAS / 写入权威覆盖范围（task-120 准确口径）

| 入口 | `MANAGE_BYPASS=1` | `MANAGE_BYPASS=0`（生产默认） |
| --- | --- | --- |
| `POST /api/tomorrow/feedback/card` 四类卡片反馈 | 可用；`adjust` 走授权 + 管理偏好 CAS | 可用；`useful/not-interested/report` 落反馈权威；`adjust` 仍走 self-scope 显式同意授权 + 管理偏好 CAS（**不是**旧表写） |
| `POST /api/tomorrow/feedback/card` `recover` | 可用；独立恢复 queued 操作 | 可用；独立恢复 queued 操作（不经 `manage/recover`） |
| `POST /api/tomorrow/preferences`、`DELETE /api/tomorrow/preferences/:id` | 需 `operationId` + 快照 CAS + `preferences.edit`；写管理权威（旧表行经管理条目/墓碑覆写隐藏） | 旧表行：旧表直写/直删（无 CAS）。若合并视图里该 id 来自管理权威（如 `manage-text` 或开关曾开启写入），旧改/旧删同样走管理 CAS（可带 `operationId/expectedVersion/expectedHash`，缺省以当前快照为基线；仍受授权/版本冲突约束）；删除同时墓碑管理条目并删旧表同 id 行，防止「删了又出现」。同 id 两侧都存在时按读合并同一权重判定来源（关态 `updatedAt` 较新者胜，并列管理胜；开态管理优先） |
| `POST /api/tomorrow/settings`（主题/字号/语音） | 需 `operationId/expectedVersion/expectedHash` + `preferences.edit`；走管理偏好 CAS | **仍写旧 `explicitPrefs` 表，不做 managed CAS、不推进管理快照版本**；请求里的快照字段被忽略 |
| `GET /api/tomorrow/preferences` / `GET /api/tomorrow/settings` | 合并读：管理条目优先 + 旧表行；返回 `version/contentHash` | 合并读：同 owner 管理条目 + 旧表行；同 id 以较新 `updatedAt` 为准；返回 `version/contentHash` 仅作读回/开态写入元数据 |
| 前端主题/语音 `TomorrowAPI.syncSettings` | 先 GET 快照，再带 CAS 写（409 重读重试一次） | 同上发请求，但由服务端忽略 CAS 字段写旧表；失败 toast 明示、不静默 |
| `TomorrowAPI` GET 缓存 | 写（`post/patch/del/sendResult POST` 与 chat `apiSend` 非 GET）发送前与完成后各失效一次 epoch/缓存；写进行中的旧 GET 不得回填/命中 | 同左（与开关无关） |

## 四、evidence 展示

`renderCard` 自动消费 `card.evidence`（正文之后、footer 之前，灰字小号）：
`basis` → 折叠“依据（N）”；`sources` → 来源标签（task/user_input/文字摘要…）；`uncertainty.items` 非空 → “不确定性”提示。
`evidence.sources` 允许数组或单对象；source 里 `taskId` / `{type:'task', id}` 同时用于反馈 targetId 回退。

## 五、接入自检清单

1. 渲染只消费信封 `{card, taskVersion}`；409 时有受控失败态（不渲染半张卡）。
2. 反馈前断言 `CardV2Renderer.resolveFeedbackTarget(card, hostContext)` 非 null（或让 renderer 自动禁用并显示原因）。
3. `taskVersion` 来自信封/任务权威读，不是 `card.version`。
4. `operationStatus:'applied'` 才展示成功；失败带明确 code/status；adjust 首次只提示授权、二次明确同意才提交。
5. evidence 三区块可见（依据折叠/来源标签/不确定性）。
6. 375/768/1280 无横向溢出、0 console error。
