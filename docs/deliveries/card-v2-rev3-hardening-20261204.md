# 卡片渲染器 rev3 硬化 + Meta 级视觉打磨（Issue #23 合并返修，2026-12-04）

## 一、触发

交叉验证报告 `C:\todaycap\verify-muse-prs-20261204.md` 判定 PR#21/#22 不通过：
- 样式 fail-soft 只对未知【键名】生效；未知/非法【值】（如 `accent:'unknown-color'`、`fontSizePx:999`）仍 fail-closed：
  卡级变 0 字符空壳卡、块级静默消失（实测 textLen=0，正是 rev3 要避免的整卡白屏）。
- 结构 fail-closed 只拦 `sections` 非数组；未知块/容器/动作/槽位未整卡拒绝（容器与子内容还会静默消失）。
- 视觉未达 Meta 级（字体层级平/留白紧/按钮基础/无浮起阴影）。

本批与 Issue #23 视觉打磨合并，全部落在原分支 `muse/card-v2-renderer`。

## 二、修复（`public/card-v2-renderer.js`）

### 1. 样式层一律 fail-soft（P1-1/P1-2）

`applyStyle` 重写：未知键名与非法值（accent/tone/数值区间/hex/density/非对象 style）都只**丢该属性**并写 unknown，
**不再返回 false**。三个调用点（卡/块/容器）去掉 `if (!applyStyle(...)) return` —— 卡级继续渲染 sections，块级保留块。
实测：卡级 `{accent:'unknown-color', unknownProp:1}` → 完整渲染（textLen 178，非空壳）；块级非法 accent → 块保留（178 不变）。

### 2. 结构/块/动作/槽位 fail-closed（P2-1…P2-5、P2-4）

新增校验链（先结构、后样式，rev3 §十一.3）：
- `validateNodeTree`：未知块类型、未知容器 layout、非法 tracks/gap、`section.children` 非数组、未知 block 字段结构、
  重复块 id、孤立 actionRef、深度 >8、节点 >256、未知图表 kind、表格行宽不一致 → 整卡拒绝；
- `buildActionMap`：未知动作名/非法 variant|color|payload/重复 id/动作数>20 → 整卡拒绝；
- `validateDeclaredSlots` / `validateHostSlots`：未知槽位键、槽位形状非法、宿主未知槽位 → 整卡拒绝；
- `collectSlotActions`：槽位动作解析失败（孤立 actionRef）→ 整卡拒绝；
- 拒绝路径统一 `rejectCard()`：渲染受控失败卡「卡片结构不合法」+ `article.unknown/unknownBlocks` 记录，
  **绝不返回 0 字符空壳卡**；结构通过后才进入样式层。

### 3. 附带的契约 P3

- 非法 `card.theme` 记录 unknown 并回落 light（不再静默）；
- 白名单内的 `style.theme` 现在真正应用（light/dark/auto → `data-theme`）；
- `style` 非对象记录 unknown 后忽略，不再静默丢弃。

### 4. Meta 级视觉打磨（Issue #23 六条）

- 字体层级令牌：标题 20/600、副标题 17、正文 15/400、辅助 13、标签 11；行高 ≥1.5（正文 1.6）；
- 8px 网格（4/8/12/16/24/32），卡片内边距 24px；
- 卡片：圆角 16px + `0 2px 16px rgba(0,0,0,0.08)` + 1px `rgba(0,0,0,0.04)` 边框；
- 按钮：圆角 10px，主按钮实色 + hover 深 8%（`color-mix` 令牌）+ active `scale(0.98)`；次按钮描边；
- 列表/键值：行高 ≥1.6，键值 grid 两列对齐；
- 全部视觉值走 `--cv-*` 设计令牌（仅令牌定义处出现字面量；非令牌的 layout 值 0/100%/1fr 除外）。
- 另修视觉缺陷：progressGroup 行（标签+值+比例条，不再显示 0/100）、statTile miniBar 改为比例细条、
  dotStreak 支持 today 态、双主题/粗密度令牌化、同排卡片等高。

### 5. 预览页回归覆盖（P2-6，`public/card-v2-preview.html`）

- 第七组「未知样式值 fail-soft」：卡级非法 accent + 越界 fontSizePx + 未知键 + 块级非法值，备注**断言内容>0**；
- 第八组「结构 fail-closed 四连」：未知块 / 未知动作 / 未知容器 / 未知槽位，备注逐项断言**整卡拒绝 + unknown**；
- 原有 fail-soft（未知键名）备注也补“卡片照常渲染（内容 N 字符）”断言。

## 三、验证（Chrome/Playwright，静态服务隔离端口）

| 项 | 结果 |
|---|---|
| 交叉验证 17 组变异复跑 | A/B/B2/B3/C/J/M/N/O/R 全部「卡照常渲染且内容非空」；D/E/F/G/H/Q/Q2/S/T/U/V/W 全部「整卡拒绝 + unknown + 无反馈按钮」；K/L 安全用例仍通过 |
| 0 字符空壳卡 | 消除：B/B2/B3 实测 textLen 178（原 0） |
| 结构未知 | 未知块/动作/容器/槽位/角色/重复 id/孤立 actionRef/动作非数组/未知 chart kind → 均拒绝 |
| 视觉 13 条 | 计算样式实测：padding 24、radius 16、shadow `0 2px 16px rgba(0,0,0,0.08)`、border rgba(0,0,0,0.04)、标题 20/600、副标题 17、正文 15/400 lh 24px、辅助 13、标签 11、列表 lh 24px、kv grid 对齐、按钮 radius 10、hover 色深 8%、coarse 44px |
| 响应式 | 375/768/1280 无横向溢出（scrollWidth=360/753/1265），四组展示卡等高，暗色/粗密度切换正常 |
| 控制台 | 0 error / 0 warning |

证据截图：`C:\todaycap\shots\card-v2-fix-{375,768,1280}.png`、`card-v2-meta-375-dark-coarse.png`。

## 四、未做 / 边界

- 仅浏览器实测（渲染器依赖 DOM），未加 node/jsdom 自动测试；变异用例记录于本文件与预览页备注。
- 真实宿主集成（宿主 chrome/授权/slots 运行时）未跑。
- 令牌仍注入全局 `:root`（`--cv-*` 命名空间 + 预览页旧令牌双轨已删除）；如需严格 scoped 需宿主侧另行改造。
- 未覆盖 renderer 全部块类型视觉（如 table/expandable 的极端内容）。

## 六、追加 P1-4 / P1-5 / P1-6（宿主反馈契约 + evidence，2026-12-04 晚）

### P1-4 反馈入口改接真实 manage API

旧实现调用 `POST /api/tomorrow/manage/feedback`（**该路由不存在**），且 body `{cardId,version,kind}` 不符合协议。现改为
`POST /api/tomorrow/manage`（`docs/api/report-entry.md`）：

- `{action:'report'|'useful'|'not-interested'|'adjust', operationId, targetType:'task', targetId, targetVersion}`
- `operationId` 每次点击由客户端生成（`cardfb-<ts36>-<rand>`，满足 `[A-Za-z0-9._-]{1,100}`）；
- report 直接提交，不再伪造 `reportType` 字段（服务端会 unknown_field 拒绝）；
- adjust 弹内联输入（文本 ≤2000 字，契约 `feedback.adjustMaxLength`），提交前 GET manage 读 `snapshot.version/contentHash`
  并校验 `preferences.edit` 已授权，再带 `content.text + expectedVersion + expectedHash` 提交；
- 202 只显示“已受理（queued）”，随后 GET manage 按 operationId 查真实状态 + 一次 `{type:'process'}` 重试：
  applied 才显示“已生效（applied）”；仍 queued 显示“尚未完成——202 不等于已生效，可稍后重试”；
  404/401/409/version_conflict/capability_denied 等按码给出明确失败文案，不装成功。
- 新增 `hostContext.onFeedback(payload)` 回调，把 `{action, operationId, accepted, done, status, code}` 交还宿主。

### P1-5 卡片版本 ≠ 任务版本

`renderCard` 增加宿主上下文（兼容两种签名）：

```js
renderCard(card, { hostSlots, hostContext })     // 新签名
renderCard(card, hostSlots, hostContext)         // 兼容旧 hostSlots 直传
hostContext = { taskId, taskVersion, onFeedback, manageSnapshot? }
```

- `targetVersion` 只取 `hostContext.taskVersion`（任务权威版本），**绝不使用 card.version**；
- `taskVersion` 缺失（或 undefined/null）→ 四个反馈按钮全部 `disabled` + `aria-disabled`，并显示
  “版本未知：反馈已禁用（宿主需传入 hostContext.taskVersion）”，不提交任何请求；
- `taskId` 优先取 `hostContext.taskId`，缺省时回退 `evidence.sources[].taskId`；
- `manageSnapshot` 可选覆盖（宿主可避免 adjust 时的额外 GET）。

### P1-6 evidence 展示

渲染正文之后、footer 之前新增 `section.card-v2-evidence`（灰字 13/11、hairline 分隔，视觉层级低于正文）：

- `evidence.basis` → 折叠区「依据（N）」（details/summary + 列表，默认收起）；
- `evidence.sources` → 来源标签（task→任务、user_input→用户输入、memory→记忆、text→文字摘要… + 摘要文本，chip 样式）；
- `evidence.uncertainty.items` 非空（或 `recorded===true`）→ 黄/棕左边条提示块「不确定性」+ 明细；`recorded` 但无明细时显示“已记录不确定性（未列明细）”；
- evidence 形状非法记 unknown 并跳过，不整卡拒绝（展示层数据）。

### 验证（Playwright 真实浏览器，mock manage API）

| 用例 | 结果 |
|---|---|
| report 请求体 | `{action:'report', operationId:'cardfb-…', targetType:'task', targetId:'task-preview-1', targetVersion:3}` ✅ |
| 202→applied | note/按钮均显示「已生效（applied）」✅ |
| 仅 202/queued | 显示「已受理（queued），尚未完成——202 不等于已生效」且按钮「已受理」✅ |
| 404 | 显示「管理接口未启用…反馈未提交」，按钮恢复可点、不装成功 ✅ |
| useful / not_interested | action 分别为 `useful` / `not-interested` ✅ |
| adjust | GET snapshot+capability 后 POST 带 `content.text/expectedVersion/expectedHash` ✅ |
| 无 hostContext.taskVersion | 4 按钮禁用 + “版本未知”提示，不提交 ✅ |
| evidence | 依据折叠（2 条）/ 来源 chips（任务、用户输入）/ 不确定性提示均渲染 ✅ |
| onFeedback 回调 | 202 accepted → applied done 两阶段回传 ✅ |
| 响应式 | 375/768/1280 无横向溢出（证据区含长 chip 也不溢出）✅ |

预览页新增第九组「版本未知 → 反馈禁用」对照；MOCK_SIMPLE 补真实形状 evidence（basis/sources/uncertainty）与
`HOST_CONTEXT`（taskId/taskVersion=3/onFeedback）。证据截图：`C:\todaycap\shots\card-v2-evidence-{375,1280}.png`。

### 边界（如实保留）

- 预览为静态页无后端：真实点击会显示“管理接口未启用/未提交”（不装成功），真实成功链需在 MANAGE_BYPASS=1 环境联调。
- adjust 契约上限 2000 字，但服务端 `manage` 写口当前实现上限 500 字：>500 会返回 invalid_content，前端如实展示失败，未静默截断。
- 未修改服务端 manage API（本批只改渲染器/预览页）。
