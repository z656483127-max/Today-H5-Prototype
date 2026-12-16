# 前端轻量化 Phase 0：归因与依赖审计（2026-12-16）

基线：`c66f6abe`；分支 `dsh/frontend-light`。本阶段只加只读报告，不改运行时、不部署。

## 基线（当前生产）

- 首屏静态 JS：**882.8KB / 900KB**（余 17.2KB）；main 294.3/300、chat 288.5/300、defer 178.8/210、early 84.9/100、core 12.5/32、qa 23.8/32、CSS 267.3/350。
- CLS 0、首屏重复 GET 0、errors 0；P5 4962/4961/0/1；Nightly keypath 11/11、everyday 20/20；CI success。

## 归因报告（只读命令）

```powershell
node scripts/build-classic.mjs --report
```

`--report` 不写产物，输出每个源文件在单文件最小化后的字节数（组合后的真实 bundle 因拼接/压缩略有差异，用来看相对占比）。当前要点：

| 组 | 最小化合计 | 最大来源（单文件最小化） |
|---|---:|---|
| early | 84.8KB | card-v2-renderer 80.9KB；relation-label-ui 3.2KB；tomorrow-reactions 0.7KB |
| main | 294.8KB | tomorrow-today 77.9；tomorrow-tasks 77.6；tomorrow-memory 55.1；tomorrow-core 43.8；tomorrow-misc 32.0；opening-hook 8.4 |
| chat | 288.6KB | tomorrow-chat 276.0；live-widgets 10.3；acceptance-fold 1.4；sidebar-order 0.9 |
| defer | 177.9KB | tomorrow-v4 93.7；inspiration 18.1；memory-delete 15.1；share 11.1；review-card 9.8；memory-anchors 8.7；notifications 7.9；export 4.7；reflection 3.8 |
| qa（静态文件实际 23.8KB；报告单文件最小化 13.6KB） | — | qa/qa-card.js |
| CSS | 264.9KB | tomorrow-core.css 193.2；tomorrow-lite 31.1；css/tomorrow 24.5；tomorrow-night 16.2 |

## 依赖审计要点（决定拆分顺序）

1. **main 的 memory/tasks/misc 不是“没用到就随时可移”**：`tomorrow-chat.js` 启动时 `renderAll()` 会调用 `renderTasks()`/`renderFacts()`/`renderCounts()` 等；`tomorrow-core`/`tomorrow-today`/`chat` 也有多处 `renderTasks`、`renderCounts` 调用。把它们移出 main 前，必须先改启动/切 tab 的加载顺序（或在调用点等待 chunk ready），这是 **Phase 2** 的主要工作量，不在 Phase 1 冒险做。
2. **defer 模块大多是独立自初始化**（`DOMContentLoaded` 或 `readyState` 的 `else start()`），但因为部分导出函数被其他模块引用（如 `openDrawer/closeDrawer`、v4 的通用 helper），**不能只看“文件在 defer 组”就整组异步**；需要按模块确认首次使用点/依赖，先加载独立大块。
3. **v4（93.7KB）与 chat/share/inspiration 有交叉引用**：`fileCards` 等由 chat 注释/流末尾引用，`share`/`inspiration` 也引用 v4 的通用 helper；v4 不能作为“完全无关模块”直接丢到空闲加载，需单独做引用/触发审计。
4. **chat 主体 276KB 是 Phase 2/3 的重点**；Phase 1 可先移走 live-widgets/acceptance-fold/sidebar-order 三个小模块（约 12.6KB 最小化），让 chat 先降到 ≤280KB；但 chat 的历史消息/工具卡/抽屉/语音等是否依赖它们要先做运行验证。
5. **card-v2-renderer（early 80.9KB）** 被 `tomorrow-today`、`tomorrow-tasks` 的卡渲染/确认路径使用，且影响首屏卡片和 CLS；Phase 2 才评估按需加载，必须保留尺寸占位与卡片降级。
6. **CSS 193.2KB 的 tomorrow-core.css 是最大可控项**；拆 feature CSS 不涉及 JS 启动顺序，风险低于 JS 懒加载，Phase 1 可先做。
7. 首屏不懒加载的约束：core/early/main/chat 的启动顺序、`renderAll()`、卡片渲染、CLS 静态占位；任何 chunk 移动都要以 `mobile-gate` + 功能入口回归验证，不以删断言/抬预算过关。

## 本阶段结论

- 归因/报表可用；Phase 1 先做 **通用 lazy 机制 + 低耦合 defer/chat 小组 + CSS 拆分**，不直接动 main 的 tasks/memory（Phase 2）。
- 依赖审计发现的 main/chat 交叉调用是 Phase 2 的前置重构点，需在 Phase 2 设计“切 tab 加载 + 调用点等待”后再做，避免首屏空函数或卡片丢失。
- 当前 24h soak 仍针对 `c66f6abe`；任何前端部署都会产生新 SHA，部署前按计划处理 soak 基线。
