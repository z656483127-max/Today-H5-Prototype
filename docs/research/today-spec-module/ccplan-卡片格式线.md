# ccplan-卡片格式线 — TCK 合同第①步「卡片格式 + 运行时」技术验证与补全

> 验证人：agent-25（verify-cc-plan child 1）｜2026-12-05｜只读验证，未改任何代码
> 材料：`C:/todaycap/orig-L4L7.md`（TCK 报告）+ `D:/wcheat/extract/交付包/_交付包/01_规格文档/07_L4_TCK卡片呈现层.html`（569 行）+ `03_卡片参考/` 38 个真实卡片包（38 包全量程序化核对 + 首包 6 文件逐字读取）
> 运行时代码：`04_业务源码/ui_chunks/0yrrq4_ik-5he.js`（469.9KB，[tck-host] WidgetMount/WidgetHost/Loader/DocStore/Dispatcher/Agent 完整实现）+ `desktop-1.28.0/.../13_d_@todayai-labs_tck-bundle-format_dist_*.js`（format 门源码）+ `.../__tck/v1/.../tck.shim.mjs`（宿主注入的 @todayai-labs/tck 全量导出）
> ⚠️ 前置声明：**磁盘上不存在 cc 5 周方案原文**（已搜 C:/todaycap、Desktop\agent编排\复盘+target、D:/wcheat/extract 全部 md/txt）。本报告按任务描述中转述的 cc 说法逐项核对，并给出材料侧"定合同必需"的完整清单；"5 函数"一节给出唯一有实物支撑的解释口径。

---

## 〇、结论速览

| cc 第①步说法 | 实测判定 |
|---|---|
| 38 包 6 文件结构 | ⚠️ 基本成立：发布包 6 文件 ×37，但 **1 个包只有 4 文件**（Hello 样例，无两个 css）；且**白名单是 7 个**（build.json 构建期剥离，包内不存在） |
| format.json `tckbFormat`=2 | ✅ 成立：38/38 完全一致，21 字节 |
| integrity.json 校验 3 个文件 | ⚠️ 37/38 是 3 键；规则应是「校验 integrity.json 里**列出的每个文件**」（Hello 样例只列 widget.mjs 1 键），不是写死 3 |
| manifest.json 字段清单 | ✅ 全并集已实测（见 §2.4，13 个字段） |
| widget.mjs = ES module + 入口函数 | ⚠️ 是 ES module，但**没有固定入口函数名**：约定是 `export { 组件名 as default, manifest }`，且组件被**无 props 调用**，数据走 WidgetCtx 上下文 |
| widget.css `:host` / properties.css `@property` | ✅ 成立：37/37 首行 `:host`；37/37 含 `@property` |
| 「运行时 5 函数」 | ❌ **任何材料都没有此定义**。L4 规格明写 @todayai-labs/tck 完整 API 为 D 级未知。实物口径见 §3 |

---

## 一、六个（七个）文件的白名单与职责

**来源：[L4§01]（L82-88 白名单）+ tck-bundle-format chunk 源码（逐字）**

白名单顺序（module 146483，逐字 7 项）：

```
build.json · widget.css · format.json · integrity.json · manifest.json · widget.mjs · widget.properties.css
```

| 文件 | 38 包实测存在率 | 实测大小域 | 职责 |
|---|---|---|---|
| format.json | 38/38 | 恒 21 B | 信封格式版本（严格等值门） |
| manifest.json | 38/38 | 247–1322 B | 卡片元数据（打包产物层） |
| widget.mjs | 38/38 | 3.4–18.9 KB | ESM 组件（Turbopack 打包产物，lucide 内联，尾部保留 sourceMappingURL 注释） |
| widget.css | 37/38 | 3.8–19.5 KB | 卡片样式，首行 `:host`（Shadow DOM） |
| widget.properties.css | 37/38 | 188–2049 B | `@property` 重注册 Tailwind 变量 |
| integrity.json | 38/38 | 106 或 325 B | 逐文件 SHA-384(base64url) 清单 |
| build.json | 0/38 | — | 构建期产物，发布时剥离 |

**37/38 包是 6 文件；`xCpQ_8nGSsOMIGtlaJjOMTlw`（com.example.hello 测试样例）只有 4 文件**（format/manifest/widget.mjs/integrity，integrity 仅 106 B）。合同必须把两个 css 定为"可选成员"。

---

## 二、TCK 合同【完整字段清单】（定合同必需）

### 2.1 format.json（21 字节，38/38 全等）

```json
{ "tckbFormat": 2 }
```

**校验规则（format 门，源码逐字还原自 tck-bundle-format chunk）：**
1. UTF-8 解码必须 `fatal:true`（非法字节即抛错）；
2. 必须解析为 JSON object；`tckbFormat` 必须为 **integer**（number 且整数）；
3. 严格等值 `===2`，≠2 抛：
   - `<2` → `format ${d} predates the Task #57 Shadow-DOM cutover and must be re-baked`
   - `>2` → `format ${d} is newer than this host supports — upgrade the host`
   - 包裹错误：`unsupported .tckb envelope format: ...; this host requires format 2`

**合同要点**：等值匹配非范围匹配；1→2 是 Shadow-DOM cutover 破坏性升级；宿主只认 2。

### 2.2 integrity.json（106/325 B，38/38 全部哈希实测吻合）

```json
{
  "widget.mjs":              { "sha384": "<64 字符 base64url>" },
  "widget.css":              { "sha384": "..." },
  "widget.properties.css":   { "sha384": "..." }
}
```

- **值域**：SHA-384 摘要的 base64url 编码（无 padding）：`btoa(digest).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"")`（源码逐字，Uint8Array→String.fromCharCode 按 32768 分批）。
- **校验对象**：integrity.json 里列出的每个文件（37 包 = 3 个；Hello 包 = 1 个 widget.mjs）。format.json / manifest.json **不在校验范围**（[L4 M3]：summary 可被篡改而不被察觉——这是原版已知缺陷，我们定合同时可决定是否收紧）。
- 错误类：`TckbIntegrityError`（extends `TckbUnpackError`）。

### 2.3 内容寻址（包的"地址"）

- **包地址 = widget.mjs 的 SHA-384(base64url)**，64 字符。实测 38/38：完整 `.tckb` 文件名（去扩展名）与 widget.mjs 摘要**全部相等**。
- ⚠️ `03_卡片参考/` 的**目录名是 24 字符截断**（解包工具的落地目录，非原地址）——合同里要写 64 字符完整地址，不要照抄截断目录名。
- 路由：`/api/widgets/v1/[hash]/bundle.tckb`；客户端 live-widget 路径走 `POST /__tck/bundle/upload`（请求头 `x-tck-label`）→ 服务端解包 → 返回 `{bundleUrl, cssUrl, propertiesCssUrl}`。**解包与 format/integrity 校验发生在服务端（widget-bff），不是浏览器。**

### 2.4 manifest.json（13 个字段全并集，38 包程序化统计）

| 字段 | 出现率 | 值域（实测） |
|---|---|---|
| id | 38/38 | `com.today.feed.*`×24 / `com.today.pinned-feed.*`×13 / `com.example.hello`×1 |
| name | 38/38 | 英文名（"Apple week news card" 等） |
| version | 38/38 | 恒 `0.1.0` |
| schemaVersion | 38/38 | 恒 `1` |
| sizes | 38/38 | 37×`["fill-auto"]`；1×`["1x1","2x1"]`（Hello） |
| defaultSize | 38/38 | 同 sizes 单值（`fill-auto` / `2x1`） |
| manifestVersion | 37/38 | `2`×31 / `3`×6；Hello 样例**无此字段** |
| type | 37/38 | 恒 `feed`；Hello 无 |
| engines.abi | 37/38 | 恒 `v1`；Hello 无。运行时 fail-closed：缺失告警"implicit v1 for back-compat"，**不匹配宿主 ABI 直接抛 WidgetAbiError** |
| summary | 37/38 | 自然语言长句（Hello 无） |
| slots | 6/38 | 仅 v3 卡。结构见 §2.5 |
| defaultState | 1/38 | 仅 Hello：`{}` |
| description | 1/38 | 仅 Hello（替代 summary） |

⚠️ **两层 manifest 不同构**（合同要区分）：
- 代码内 `defineManifest({...})`（widget.mjs 里）只有：`type, layout, id, name, version, summary [, slots]`——**有 `layout:"auto-height"`（37 个 feed 包全部），此字段不进入 manifest.json**；
- manifest.json 里的 `manifestVersion/schemaVersion/sizes/defaultSize/engines` 是 **bundler 填充**的；
- Hello 样例是旧模板：无 manifestVersion/type/engines，用 `defaultState/description`。

### 2.5 slots（v3 专属，6/38，全部实测）

```json
"slots": {
  "actions": { "defaultValue": [ { "id", "label", "action", "payload": {"text"}, "variant", "color" } ] },
  "updatedAt": { "defaultValue": null }
}
```

- 6 个 v3 卡实测：`slots` 键恒为 `actions + updatedAt` 两键；
- 动作恒 `chat.composer.fill`（6/6）；`variant` 恒 `primary`；`color` `sky`×5 + `red`×1（market-event 是 red——L4 只写了 sky，此为补充）；
- `payload.text` 是**带完整上下文的预填提示词**（非摘要）；
- 代码侧配套：`defineSlots({...})` + 组件内 `useResolvedSlots(slots)` 取 `{actions, updatedAt}` 后渲染 `<Action>`。
- ⚠️ 区分两层：**slots.actions 全是 fill（不写盘）**，但组件正文里还有大量**硬编码 `<Action action="web.open" payload={{url,title}}>`**（如 apple-week-news 的 4 条新闻链接、footnote）。「卡片零写操作」只对 slots 成立；web.open 是跳转型动作。

### 2.6 widget.mjs（ES module 契约，38/38）

- **依赖**：38/38 只有两个 external——`react`、`@todayai-labs/tck`（程序化统计：OTHER IMPORTS = none）。lucide-react v1.14.0 是**内联打包**进 widget.mjs 的（带 ISC 版权注释）。
- **导出契约**（38/38 统一）：`export { <组件名> as default, manifest };`——组件名各异（AppleWeekNews/GoodMorning/Trip/…），Hello 样例例外为 `export { widget_tck_default as default, manifest }`。
- **组件调用方式**（WidgetMount 源码）：`createElement(module.default)` **无 props**；组件数据全部走 `useWidgetCtx()` 上下文。
- **tck API 使用分布**（38 包程序化统计）：`defineManifest`×37、`Action`×34、`defineSlots`×6、`useResolvedSlots`×6、`useTheme`×1。
- loader 校验（源码）：default 必须是 function、必须有名导出 `manifest`、可选 `migrations` 必须是数组（38 包无一提供）、`engines.abi` 严格等值 v1（fail-closed，见 §2.4）。
- 组件是 `React.createElement` 编译产物（非 JSX）；源码出处注释 `#region widgets/pinned-feeds-template-v1/widgets/<name>/widget.tck.tsx`。

### 2.7 widget.css + widget.properties.css

- widget.css：37/37 **首行即 `:host { }`**，定义 `--spacing/--font-weight-*/--tracking-*/--leading-*/--radius-*`（全部基于 `var(--tck-rem, 16px)`），其余是 Tailwind 原子类（类名带反斜杠转义如 `.-mx-0\.5`）。
- 三个环境适配钩子（[L4§8.2]）：`tck-coarse`×291、`tck-pointer`×291、`tck-rem`×86（每处样式几乎都做指针双适配；宿主把 `data-tck-pointer="coarse|fine"` 打到宿主元素上）。
- widget.properties.css：37/37 用 `@property --tw-* { syntax:"*"; inherits:false; [initial-value] }` **重注册** Tailwind 变量——Shadow DOM 不继承外部声明，必须重注册。

---

## 三、「运行时 5 函数」定位结论（cc 须澄清出处）

**结论：交付材料里没有任何文档定义「运行时 5 函数」。** 证据链：

1. [L4§12 D 级未知]：「`@todayai-labs/tck` 的完整 API——只见到 `Action` 和 `defineManifest` 两个导出。其余未知」；「runtime 如何挂载 Shadow Root——挂载代码未定位到」。
2. 本次已把这两处 D 级未知**补成 A 级**（见 §4），实测 tck 包（宿主注入的 `tck.shim.mjs`，`globalThis.__TCK_HOST_DEPS__["tck"]` re-export）**全量导出 57 项**：21 常量（TCK_ABI_VERSION / A2UI_PROTOCOL_VERSION / ALL_WIDGET_SIZES / SLOT_ACTION_COLOR_VALUES / TODAY_ACTION_TARGET …）+ 7 错误类（InvalidManifestError / PatchError / MissingWidgetCtxError / BridgeReplyError …）+ 3 组件/上下文（`Action` / `BridgeDispatcher` / `WidgetCtxContext`）+ 26 函数（`defineManifest` / `defineSlots` / `applyPatch` / `applyOp` / `parsePointer` / `validateManifest` / `normalizeManifest` / `postMessageTransport` …）+ 9 hooks（`useWidgetCtx` / `useAgent` / `useAgentSubscription` / `useCurrentWidgetSize` / `useFieldState` / `usePersistState` / `useResolvedSlots` / `useTheme` / `useVisibility`）。**任何口径都数不出 5。**
3. **唯一有实物支撑的「5」**：38 个真实卡片包实际用到的 tck 导出恰好是 **5 个名字**——`Action / defineManifest / defineSlots / useResolvedSlots / useTheme`（v2 卡只用前 2 个；v3 卡用前 4 个；Hello 用 useTheme）。若 cc 的「5 函数」指此，成立，但必须写明口径："5 = 38 包实际使用的 tck API 子集，非 tck 完整 API（57 项），也非宿主生命周期方法"。
4. 若 cc 指「宿主 5 个生命周期函数」，与代码不符：WidgetHost 公开方法 ≥15 个（registerWidget / mountWidget / restoreWidget / resetWidget / removeWidget / moveWidget / resizeWidget / setTransient / list / get / subscribeLayout / submitPatch / publishAgent / invokeHost / setAmbientWidgetCss）。

**给 cc 的建议**：合同里不要写「5 函数」，改为三层接口清单（§4 可直接引用）：(a) 模块契约 3 项（default/manifest/migrations）；(b) 卡片可用 tck API 5 项（上述实测子集，允许扩展）；(c) 宿主注入上下文 buildCtx 20 成员。

---

## 四、运行时挂载与宿主实现（本次新定位，此前 L4 为 D 级未知）

来源：`04_业务源码/ui_chunks/0yrrq4_ik-5he.js`（交付包自带生产 chunk，特征密度 #1）与 `desktop-1.28.0` 同名 tck-bundle-format chunk 交叉印证。

**WidgetMount 挂载链（源码级）**：
1. 仅支持 `mode:"inline"`（shadow-DOM），其余报 `[tck-host] <WidgetMount> does not support mode...`；
2. `el.shadowRoot ?? el.attachShadow({mode:"open"})` → `replaceChildren()` 清空；
3. `adoptedStyleSheets = [ambientSheet, widgetSheet]`（ambient = 宿主全局 ambient CSS 的 CSSStyleSheet；widgetSheet = fetch widget.css 后 replaceSync 的 CSSStyleSheet，失败则告警"will render unstyled"降级）；
4. 双 MutationObserver：`data-theme`（documentElement 属性）→ 宿主元素同步 light/dark；`data-tck-pointer`（向上找最近带该属性的祖先，找不到用 documentElement）→ coarse/fine；
5. DOM 骨架：`[data-tck-widget-root]`（display:block;width/height 100%;container-type:inline-size;contain:paint）+ `[data-tck-widget-portal]`（position:fixed;inset:0;pointer-events:none，弹层出口）；
6. `createRoot(root).render(StrictMode > ErrorBoundary > TodayHostContext.Provider(buildCtx) > createElement(module.default))`；
7. 错误边界：fallback 显示 "This widget failed to render." + Reload/Reset；**5 秒内二次崩溃 crashCount=2**；`onReset → host.resetWidget`。

**WidgetCtx（buildCtx，20 成员，卡片运行时实际可用的全部宿主能力）**：
`instanceId / manifestId / permissions / getSize() / onSizeChange(cb) / getVisible() / onVisibilityChange(cb) / getTheme() / onThemeChange(cb) / getSlotValues() / onSlotValuesChange(cb) / getDoc() / subscribe(cb) / applyPatch(patch) / reset() / requestFocus() / setChromeTitle() / invokeHost(target,action,args) / agent / portalTarget`。
要点：`permissions` 来自 `manifest.permissions`；`agent` 只有声明 `agent.read`/`agent.write` 才给 publish/subscribe；`applyPatch` 走乐观并发（baseVersion + patchId + idempotencyCap 256，stale 时用服务端 current 回填）；`getDoc` 未初始化时回落 `{doc: manifest.defaultState, version:0}`。

**WidgetHost 类**（module 685166）：docStore（write-behind 持久化 + 订阅 + 版本）、dispatcher（patch 提交协议）、agent（发布/订阅）、loader（ABI 校验 + module 契约校验）、CssSheetManager（acquireSheet/releaseSheet 引用计数、acquireProperties 去重、ambientSheet）、WidgetSizeError（size 不在 declared sizes 时报 `A widget renders correctly only at a declared size...`，策略 warn/throw 可配）。

**manifest 数据流**：`registerWidget({manifest, bundleUrl, cssUrl?, propertiesCssUrl?})` → `mountWidget({manifestId, position, seedState=manifest.defaultState, instanceId?, size?})` → 返回 instance（instanceId/manifestId/version/schemaVersion/size/position/transient/cssUrl/widgetSheet/module）。**schemaVersion 迁移**：`restoreWidget` 时 storedSchemaVersion ≠ manifest.schemaVersion 会跑 migrations，失败回退 defaultState 并告警。

---

## 五、cc 第①步的遗漏 / 需补充点（按重要性排序）

> 因未取得 cc 方案原文，以下为「材料侧定合同必须覆盖、而第①步主题（卡片格式+运行时）易漏」的点；拿到 cc 原文后应由 lead 逐条对照。

1. **「5 函数」出处问题（最高优先）**：材料无此定义；建议改用 §3 的三层接口清单，或明确"5 = 38 包实测 tck 子集"口径。
2. **白名单 7 文件 vs 发布包 6 文件**：合同要写 `build.json` 白名单存在但发布剥离；两个 css 为可选成员（Hello 样例 4 文件）。
3. **integrity 校验是"清单制"不是"写死 3 文件"**：Hello 样例只校验 widget.mjs 1 个；format/manifest 不校验（原版已知缺陷 M3，我们可决定收紧）。
4. **64 字符完整地址**：目录名截断是解包工具造成；地址=sha384(widget.mjs)，38/38 已复算验证。
5. **manifest 双层不同构**：代码 defineManifest 有 `layout:"auto-height"`（37 个 feed 卡全有）但不进 manifest.json；manifestVersion/schemaVersion/sizes/defaultSize/engines 是 bundler 填充。合同若要求"代码内 manifest 与 manifest.json 一致"是错误约束。
6. **组件无 props**：数据走 useWidgetCtx()；合同若写"入口函数接收 (props)"是错误约束。
7. **运行时挂载已定位**（L4 标 D 级的两处本次补成 A 级）：attachShadow open + adoptedStyleSheets + data-theme/data-tck-pointer + portal + 错误边界 + ABI fail-closed + docStore/patch 协议。cc 方案第①步若把"挂载细节"当未知而延后，可以省掉这一轮再研究。
8. **tck 由宿主注入**：`tck.shim.mjs` 从 `globalThis.__TCK_HOST_DEPS__["tck"]` re-export；卡片 bundle 不打包 react/tck。定合同必须含"宿主先注册 host deps registry"这一加载前提（React 单例共享机制）。
9. **解包/format 门在服务端**：`/__tck/bundle/upload`（x-tck-label）→ `{bundleUrl, cssUrl, propertiesCssUrl}`；浏览器端 loader 只做 module 契约 + ABI 校验。合同校验规则的"执行位置"要写对。
10. **动作面两层**：slots.actions 全 fill（6/6，零写盘）；但组件正文有硬编码 `Action action="web.open"`（34 个卡用 Action，含 web.open 跳转链接）。「卡片零写操作」只对 slots 成立。
11. **v3 slots 补充**：color 有 red（market-event），非全 sky；updatedAt 恒为 slots 第二键。
12. **Hello 样例是第 38 包**：字段体系不同（defaultState/description、无 manifestVersion/type/engines），合同需单列兼容分支或排除。
13. **可观测性**：[tck-host] 系列 console 警告是现成的调试/验收信号（unstyled 降级、ABI 缺失、size mismatch、迁移失败、host.invoke 未实现）；server-timing.ts 上报首屏各阶段耗时（name≤32 字符 [A-Za-z0-9_-]、总长≤512、写入 Server-Timing + X-Today-Timing 两响应头）。

## 六、本轮证据完备性

- 38 包：format 38/38 全等、integrity 38/38 逐文件复算吻合、目录名→完整 tckb 文件名 sha384 38/38 吻合、manifest 字段并集/slots/import 分布全部程序化统计。
- 首包 `-0abxRJDI4CIo6kyLvJsZpBx` 6 文件逐字读完；v3 代表 `zhYoJ_yx6CrZJCIgViil5gMy`、4 文件样例 `xCpQ_8nGSsOMIGtlaJjOMTlw` 全文件读完。
- 运行时：0yrrq4_ik-5he.js 的 [tck-host] 全部 14 处代码点提取；tck-bundle-format format 门源码逐字；tck.shim.mjs 全量 57 导出逐字。
- 未覆盖/待核：cc 方案原文（磁盘无，已向 lead 索取）；widget.mjs 各卡组件正文未逐一审计（动作面统计以 slots + 首包为代表）；build.json 内容（发布包中不存在，D 级）；服务端如何生成 widget.mjs（api.todayai.cn 后，D 级）。
- 本报告未修改任何代码文件。
