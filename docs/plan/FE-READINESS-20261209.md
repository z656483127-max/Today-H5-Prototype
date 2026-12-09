# 新前端开工前准备清单（cc 2026-12-09）

> 口径：逐项实查（代码、配置、实际构建），不是凭印象列。✅ 已就绪；🔴 不处理会直接出问题；🟡 开工第一周内解决；🙋 需要用户拍板。

## 一、已就绪 ✅

| 项 | 实查结果 |
|---|---|
| 后端接口 | 106 个 `/api/tomorrow/*`。本轮新增：日记、文件、时机反馈、任务提问。门禁全绿 |
| 生产构建 | `npx next build` 在云端实跑通过（约 75 秒），部署脚本 `sync-demo.ps1` 本来就会构建 |
| 技术栈 | Next 15、React 19、Tailwind 4、lucide 都已在依赖里，零新增 |
| 设计工具 | 插件 frontend-design、Design 已装；`scripts/dev/ui-shot.mjs` 可在手机/桌面 × 浅/深色下截图并收报错 |
| 参考资料 | Today 的 1054 个组件、1775 条界面文字、30 个页面清单；DSH 的《前端可复用元素交接》 |
| 真机回归脚本 | `scripts/keypath-e2e.cjs`（10 条关键路径）、`scripts/everyday-e2e.cjs`（日常说法分流）。目前都对着旧页面 |

## 二、不处理会直接出问题 🔴

1. **现成客户端在线上写不进数据。**
   - `lib/tomorrowClient.js` 只会用演示会话取 token，请求也不带 `x-requested-with: fetch`。
   - 线上开了账号登录（`TOMORROW_AUTHN_ENABLED=1`），同源写校验（`authn/isSameOriginMutation`）会把所有写请求拦成 403「请求来源不受信任」。
   - 交接文档把它排为「直接 import、ROI 第一」，照搬就会踩坑。
   - 新客户端必须：账号模式走 cookie，演示模式才走 token；每个写请求带 `x-requested-with`；SSE 断线续接沿用旧逻辑。
2. **路由互相打架。**
   - `next.config.mjs` 把 `/`、`/today`、`/tasks`、`/memory`、`/profile`、`/tomorrow` 全部重定向到 `tomorrow.html`。
   - `app/(shell)` 下面又有同名页面。重定向优先，所以旧的那套 Next 页面根本进不去。
   - 新前端如果直接用这些路径，会被重定向吃掉。方案：开发期放在独立前缀（如 `/app/*`），切换那天再改重定向、删旧壳。
3. **登录保护和安全头没覆盖新页面。**
   - 中间件的页面保护只登记了 `tomorrow.html` 这一组（`MUSE_PATHS`）。
   - CSP 也只加在 `tomorrow.html` 三个页面上（`next.config.mjs` 的 `CSP_PAGES`）。
   - 新页面要加进去，否则未登录能看到页面壳、也没有内容安全策略。现有的 `page-csp` 测试会帮忙兜。
4. **推送点开会回到旧页面。**
   - `public/sw.js` 里点通知默认打开 `/tomorrow.html`，`manifest.json` 的 `start_url` 也是它。
   - 切换时要一起改，并把 Service Worker 版本号加一，否则用户手机上装的桌面图标、点的通知都回旧页面。

## 三、开工第一周内解决 🟡

| 项 | 说明 | 谁 |
|---|---|---|
| 语音 | 旧页面里的语音听写和实时对话（WebSocket 桥）要迁过来 | DSH（语音线） |
| 本机设置迁移 | 旧页面存在浏览器里的主题、引导是否看过、布局偏好（`tomorrow.v1`、`tm-*`）要带过去，否则老用户切换后要重新走引导 | cc |
| 测试切换 | 40+ 个测试按旧页面的文字断言。旧页面在一天，它们就留一天；新页面每做完一页，在 keypath-e2e 里补一条真浏览器回归，切换后再删旧断言 | cc + DSH |
| 其它静态页 | `manage.html`（管理）、`collect-*`（采集）、`batch-feed`、`card-v2-preview`、`tomorrow-muse` 等 12 个：管理页留着不动；演示/预览类在切换后删除 | 切换时定 |
| 旧壳和旧接口 | `app/(shell)` 23 页 + `/api/*` 88 个旧接口：切换后删（先打归档标签） | cc |

## 四、需要用户拍板 🙋

1. **长什么样**：照着 Today 的结构和交互来（推荐），还是有别的参考或设计稿？
2. **底部页签**：还是 对话 / 明天 / 任务 / 记忆 / 我的 这五个吗？
3. **分工**：推荐 cc 先搭骨架并做对话、记忆两页，定下写法；DSH 照着做任务、今天、我的。
4. **内测用户用什么打开**：手机浏览器（大概什么机型、iOS 版本）、微信里打开，还是电脑？
   - 这是 12-07 总方案复盘里一直没答的 R4。
   - 微信内置浏览器和老 iOS 不支持卡片渲染用的几个新特性，决定要不要做降级。
5. **敏感信息直接记**：健康、钱、家人隐私也直接记。当时没等到回答，先按推荐做了：直接记，但不进「我对你的了解」画像。确认一下即可。

## 五、后端侧还挂着的（不挡前端）

- ✅ DSH 已把 `TOMORROW_MEMORY_AUTO_COMMIT=1` 纳入受管开关清单（6b6d72c，29 键），下次部署重启即生效。
- 推送还在只记录不发的观察期（`PUSH_JUDGE_DRYRUN=1`）；主动开口影子数据 12-15 后评估。

## 六、和 DSH《新前端 UI 设计规范》（UI-DESIGN-SPEC-20261209，670b4e5）对照

方向一致：
- 「傻瓜式、参考 Today 逻辑不照抄」；
- 5 页结构；
- 记忆改自动记 + 可撤；
- 零开发用语；
- 验收看 3 步内能否完成，不看像不像截图。

以下 6 处要在开工前改掉或定下：

| # | 规范里写的 | 实查 | 建议 |
|---|---|---|---|
| 1 | 模板选 shadcn/ui、ai-elements、TanStack Table、dnd-kit、React Flow、Tremor | 都不在依赖里。shadcn 组件还会连带 @radix-ui 等一串包，违反「零新依赖」的规矩 | 第 1、2 波只用现有 Tailwind 4 + lucide + 手写组件（`components/ui.jsx` 已有底子）。要加依赖的，单独提出来请用户批 |
| 2 | 记忆页接口 `/api/tomorrow/memories/overview` | 不存在。旧的 `/api/memories/overview` 是全局表、没有账号归属，账号模式下中间件直接 404（`LEGACY_GLOBAL_APIS`） | 用 `/api/tomorrow/memory`、`/memory/summary`（我对你的了解）、`/memory/superseded`（已过时）、`/memory/files`、`/diaries` |
| 3 | 我的页接口 `/api/tomorrow/feature-flags`、`/api/auth/*` | `/api/feature-flags` 也是全局遗留接口，账号模式 404 | 开关状态别给用户看；账号相关走 `/api/tomorrow/authn/*` |
| 4 | 「tomorrowClient.js 直接 import」 | 见二·1：线上写请求全部 403 | 新写一个客户端（cookie / 演示 token 两种 + x-requested-with + SSE），把旧的解析逻辑搬进去 |
| 5 | 任务页只写了用户待办 | 后台任务（进度步骤、停止、「等你回答」的问题与选项）后端已上线，规范里没有入口 | 任务页加「后台在办」一段：进度一行、停止按钮、等回答时直接在卡上选 |
| 6 | 默认进「今天」还是「对话」 | 待定 | 交用户拍板（并入四·1、四·2 一起定） |

另：规范第十节「明天内测用轻量化旧 H5」（收入口、记忆改自动、卡片一次一个、清开发用语）是 DSH 线，和新前端并行。其中「记忆自动」后端开关已在受管清单里，旧 H5 现有的「记忆已更新」回执能直接用；只需把待确认区改成只显示「我猜的」，并去掉记忆页标签上的红点。
