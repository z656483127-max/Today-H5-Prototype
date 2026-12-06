# DSH 任务卡：TCK 内测版（2 天）

> 角色：**DSH 主力实现**；cc 负责难点（下表"cc"行）+ 设计 + 验收。卡片素材以 H5 对话（QA 过程）为主，其他渠道后接——本卡第一节的"信息源接口"就是为后接预留的。
> 纪律不变：开关默认关、冻结测试只新增不改、新测试登记 p5TestFiles + 更新 manifest、新 env 登记 env-registry、每项独立提交。

## 一、信息源接口（先定，DSH 后期加源只需实现它）

文件：`server/tck/sources/index.mjs`（注册表）+ 每个源一个文件 `server/tck/sources/<name>.mjs`。

```js
// 每个信息源导出一个对象，形状固定：
export default {
  name: 'conversation',            // 唯一名，小写
  enabled: (env) => true,          // 是否启用（可读开关），关=不读
  async collect({ actor, now, limit }) {
    // 返回 Fact[]，读失败抛错（注册表统一捕获→记 sourceRuns，不拖垮整体）
    return [{
      id: 'conv:<conversationId>:<messageId>',  // 全局唯一、可追溯
      source: 'conversation',
      kind: 'qa' | 'memory' | 'task' | string,   // 素材类型
      text: '原文或摘要（≤2000 字）',
      occurredAt: 'ISO 时间',
      ref: { conversationId, messageId },        // 回溯定位，事实核对用
      meta: {}                                   // 源自定义
    }];
  },
};
```

注册表 `collectFacts({actor, now, env})`：
- 按注册顺序调用所有 enabled 源，单源失败只记录不抛；
- 返回 `{ facts: Fact[], sourceRuns: [{name, ok, count, error?, ms}] }`（对齐 Today 的 sourceRuns 思路）；
- 新增源 = 新文件 + 在注册表 `SOURCES` 数组加一行，**生成侧零改动**。

首批 3 个源：`conversation`（主，最近 N 轮问答）、`memory`（对话沉淀的记忆）、`task`（对话转成的任务）。

## 二、分工与顺序

| # | 任务 | 负责 | 时间 | 验收 |
|---|---|---|---|---|
| 1 | 完整环境装依赖：esbuild / tailwindcss@4 / @tailwindcss/node / lucide-react / acorn，写进 package.json，验证 `npm ci` 通过 | DSH | D1 上午 | 依赖可装、现有 p5 全绿 |
| 2 | ~~演示素材~~ → **后置**。跑通阶段用测试账号随手聊 1～2 句即可（有对话就能出卡） | DSH | — | — |
| 3 | 信息源接口 + 注册表 + `conversation` 源（读 messageStore/conversationStore） | DSH | D1 | 单测：多源、单源失败不拖垮、sourceRuns 正确 |
| 4 | `memory`、`task` 两个源 | DSH | D1 | 单测 |
| 5 | **运行时 5 函数 + 宿主**（import map / React 单例 / Shadow DOM / 主题与触屏属性 / 失败兜底）；无头浏览器加载 38 真包 | **cc** | D1 | 38 包渲染成功率报告 |
| 6 | **打包工具**（esbuild + Tailwind v4 变体 `dark`/`tck-coarse` 按真包写法 + SHA-384 + ZIP） | **cc** | D1 | 3 个真包重打包截图对比 |
| 7 | **安全闸门**（AST：import 白名单 / 禁全局与网络与动态执行 / 动作名白名单 / 根容器样式逐字） | **cc** | D1 | 恶意样例全拦 |
| 8 | 卡片包存储（按指纹存、记归属人、每日次数上限 `TCK_DAILY_LIMIT`） | DSH | D2 上午 | 单测：同内容同指纹、越权读 403、超限 429 |
| 9 | 接口 3 个：`GET /api/tomorrow/tck/today`、`POST /api/tomorrow/tck/generate`、`GET /api/tomorrow/tck/bundle/[hash]`（开关 `TCK_CARD` 关=404 零读） | DSH | D2 上午 | 单测 + env 登记 |
| 10 | **生成**：选题 prompt（可返回空）→ 写卡 prompt（规范+正反例）→ 闸门 → 打包；**事实核对**（卡里数字/日期必须出现在 Fact 原文）；失败重试 1 次再退旧卡 | **cc** | D2 上午 | 任意已有对话能生成 ≥1 张卡并渲染（质量不作要求） |
| 11 | 页面接入：按「二·补」规则——独立文件 `public/tck/today-tck.js` + tomorrow.html 3 处钩子（≤15 行）；按钮复用 `card-v2:composer-fill`；web.open 走现有 A3，无任务号拒绝；加大文件行数门测试 | DSH | D2 下午 | 实机点按钮填入聊天框；门测试绿 |
| 11b | **QA 卡对齐 Today**：askUser schema 扩展（多选/2–10 选项/永远可填"其他"≤500 字/跳过/text·time 题型/1–3 题分页）；对话 QA 卡组件改为独立文件 `public/qa/qa-card.js`；结构化答案回传（协议由 cc 定）。细则见 TCK-FEATURE-SPEC 第七节 | DSH（cc 定协议） | D2–D3 | 对话里触发 ask_user 能点选/多选/填其他/跳过并回到对话 |
| 12 | 测试登记、p5 manifest、archtest 账本、全量 p5 + archtest、手机实机截图 | DSH | D2 下午 | 全绿 + 截图 |

## 二·补、前端单文件 HTML 的处理（本轮起执行）

规则：**新前端代码一律写成独立文件，不再写进 tomorrow.html**——这是"拆大文件"的第一步，从今天起止血。
- TCK 前端全部放 `public/tck/`：`host.mjs`（宿主）、`today-tck.js`（今天页 TCK 区的取数/渲染/按钮转发）、`tck.css`。
- tomorrow.html 只允许加 3 处钩子：`<head>` 里 import map 一段、今天页一个空容器 `<div id="tckToday" hidden></div>`、底部一行 `<script type="module" src="/tck/today-tck.js">`。总改动 ≤ 15 行，原有代码不动。
- today-tck.js 通过已有全局事件（`card-v2:composer-fill`）和页面交互，不调用 tomorrow.html 内部函数——以后迁到新前端时这些文件原样搬走。
- 加一条门测试：tomorrow.html 行数只许减不许增（基线 13422 + 本轮 15 行豁免），防止再往大文件里堆。

本轮之后（不占本轮时间）：按 ENTRY-CONSOLIDATION S1–S5 + 前端迁移清单，把 tomorrow.html 按功能区逐块拆出（今天页 → 设置/记忆 → 任务 → 对话），每拆一块大文件行数下降、门测试基线同步下调。

## 三、交接点

- cc 在 D1 结束前交付 5/6/7，并在本文件追加"运行时/宿主/打包/闸门 用法"一节，DSH 据此做 9/11。
- DSH 在 D1 结束前交付 3/4（接口形状如第一节），cc 据此做 10。
- 卡住超过 1 小时的问题直接转 cc。

## 四、不做（本轮）

**跑通优先**：本轮目标是前后端链路完整可展示；以下属于调参，统一后置：演示剧本与自动回放、prompt/few-shot 调优、选题规则细化、事实核对严格度、卡片视觉。


前端整体迁移、投递 9 态、任务 8 态、计费维度、H5 以外信息源。

## 五、cc 交付：运行时 / 宿主 / 打包 / 闸门 用法（2026-12-06）

**依赖**：`package.json` dependencies 已加 esbuild 0.25.12 / acorn 8.19.0 / tailwindcss 4.3.5 / @tailwindcss/node 4.3.5 / lucide-react 1.88.0——请在完整环境 `npm install` 更新 lockfile（注意 Alpine 镜像需 musl 平台二进制）。

**服务端打包**
```js
import { buildTckb } from '@/server/tck/bundler.mjs';
const r = await buildTckb(tsxSource, { id: 'card.<唯一id>' });
// 成功：{ ok:true, hash(64 位 base64url，= SHA-384(widget.mjs)), manifest, zip:Buffer, build }
// 失败：{ ok:false, stage:'gate'|'bundle'|'css'|'manifest', errors:string[] } → 走旧 JSON 卡兜底
```
- 存储按 `hash` 存 `zip`；同源码同 hash（可去重）。
- Next 里用到 bundler 的路由需在 next.config 加 `serverExternalPackages: ['esbuild','@tailwindcss/node','lightningcss']`。

**前端宿主**（静态产物在 `public/tck/`，改了宿主源码需 `node scripts/build-tck-host.mjs` 重建）
1. tomorrow.html `<head>` 最前面加 import map（必须早于任何 module 脚本）：
```html
<script type="importmap">{"imports":{"react":"/tck/shim/react.mjs","react/jsx-runtime":"/tck/shim/react-jsx-runtime.mjs","@tomorrow/tck":"/tck/shim/tck.mjs"}}</script>
```
2. 挂载（today-tck.js 里）：
```js
import { mountTck, supported } from '/tck/host.mjs';
if (!supported()) { /* 直接渲染旧 JSON 卡 */ }
const el = document.createElement('div');   // 一张卡一个容器，宿主在其上 attachShadow
await mountTck(el, {
  url: '/api/tomorrow/tck/bundle/' + hash, expectHash: hash,
  theme: document.documentElement.dataset.effective === 'dark' ? 'dark' : 'light',
  onAction(desc) {            // desc = { id, action, payload }
    if (desc.action === 'chat.composer.fill') document.dispatchEvent(new CustomEvent('card-v2:composer-fill', { detail: { payload: desc.payload } }));
    else if (desc.action === 'web.open') { /* 见第八节第 3 条：有 taskId 走 window.__tmCardAction（A3），无则 toast 拒绝 */ }
  },
  onError(err) { /* 记录；宿主已在卡内显示 summary 兜底 */ },
});   // 抛错 = 包取不到/校验失败 → 调用方渲染旧 JSON 卡
```
- 容器背景色由页面提供（卡片本身透明）；切主题调用返回值的 `setTheme('dark')`。

**验证结果**：完整解出的 29 个 Today 生产包 29/29 渲染成功、动作上报正常；样例卡亮/暗主题正常；`server/tck/tck.test.mjs` 5/5（沙箱）。

## 六、cc 交付：生成链路（判断层 AI 选题 + 生成层写卡）

```js
import { generateTckCards } from '@/server/tomorrow/generate/tckCard.js';
const r = await generateTckCards({
  facts,                         // 信息源注册表 collectFacts() 的 facts
  feedItems,                     // readTodayFeed(actor, null, { view:'today' }).body.items
  nowText,                       // modelNowText()
  dispatchFor: (phase) => createProviderDispatch({ actor, requestId: reqId + ':' + phase, dimension: 'chat_runs', units: 1 }), // 计费关口（维度后置，先用 chat_runs，可议）
  idFor: (topic, i) => 'card.' + dayKey + '.' + i,
});
// r.cards[i] = { topic, ok, hash, manifest, zip, basis:'model'|'template' } → 存储按 hash 存 zip；ok:false 的跳过（页面走旧卡）
// r.topicBasis = 'model'|'rule'（AI 选题 / 规则兜底）
```
- 计费（2026-12-06 复盘修正）：`dispatchFor(phase)` 每次模型调用都会被调一次，phase 依次为 `topics`、`card0:1`、`card0:2`（重写）…，所以 requestId 天然唯一；**每次调用后链路内部会 `finish()` 结算**，调用方不用再管。不要把同一个派发对象复用给多次调用（providerDispatch 同 phase 二次 beforeFetch 会直接抛错）。
- 选题：`server/tomorrow/judge/cardTopics.js`（规则硬闸 → AI 选题经 modelAccess → 校验引用 → 失败退规则），decide.js 不变。
- 写卡：`server/tomorrow/generate/tckCard.js`（AI 写 TSX → 闸门+打包 → 不过带错误重写 1 次 → 仍失败用规则模板卡，模板卡也是合规 TCK 包）。
- 耗时：单张真实模型约 20–60 秒，接口请做成异步（POST 返回后台任务，页面显示"正在整理今天的事"）。
- 测试：`tck-generate.test.mjs` 7 例（含计费派发用例）（模型桩，沙箱全过）；p5 清单 2863→2870 待完整环境确认。
- archtest：新增 judge/cardTopics.js、generate/tckCard.js（generate → server/tck、generate → judge 两条边），请在完整环境跑并按需补 layer-review 账本。
- 真实模型效果（选题质量/写卡质量）需要在有 DEEPSEEK key 的环境实测，结果回填给我调 prompt。

## 七、复盘补充（2026-12-06，cc）

1. **package-lock 已同步**：新增 5 个依赖（esbuild / acorn / tailwindcss / @tailwindcss/node / lucide-react）已写入 lock，原有 52 条 npmmirror 地址未动，新增项走 npmjs。请在完整环境跑一次 `npm ci` 确认，并确认 Alpine（musl）镜像里 esbuild / @tailwindcss/oxide 的 musl 二进制装得上。
2. **页面 CSP（任务 9 页面挂钩时一起做）**：给 tomorrow.html 的响应加 `Content-Security-Policy`，`script-src` 里**不要**带 `'unsafe-eval'`（现页面 0 处 eval/new Function，不受影响；importmap 需要 `'unsafe-inline'` 或 nonce，blob: 需允许，用于加载卡片 widget.mjs）。作用：即使有卡片绕过静态闸门构造出 Function，也执行不了。
3. **闸门加严**：禁止卡片代码访问 `e.view / e.target / .parentNode / .host / .location / querySelector` 等 DOM 遍历属性（这些能从卡里摸到页面和 window）。卡片交互只能走 `<Action>`。
4. **`public/tck/host.mjs` 是构建产物**：改了 `server/tck/host/host.mjs` 必须重跑 `node scripts/build-tck-host.mjs` 再提交。建议在 CI 里加一步"重建后 git diff 为空"。
5. 同一个容器元素重复 `mountTck` 已会自动卸载上一张（之前会泄漏）。
6. `@todayai-labs/tck` 映射只为兼容测试 Today 真包，生产页面的 importmap 只放 `@tomorrow/tck`。
7. 存储增长：AI 写的卡每次哈希都不同，按天上限控制（每人每天生成次数），旧包按天清理。

## 八、cc 审阅：任务 ⑪⑫ 开工前必看（2026-12-06）

**开工前先合 cc 分支**：`claude/serene-dijkstra-vb1n9x` 已合入最新 master（lock 冲突取 master 版，5 个新依赖都在），无冲突可直接合。里面有：生成链路（cardTopics / tckCard）、计费派发修正、闸门加严、宿主重复挂载清理。不合的话 ⑪ 拿到的是旧宿主。

1. **import map 只放 3 个映射**：react / react/jsx-runtime / @tomorrow/tck。**去掉 `@todayai-labs/tck`**（只是兼容测试 Today 真包用的，生产页面不要；第五节已改）。位置：`<head>` 内、任何 `type="module"` 脚本之前（现在页面没有 module 脚本，放 head 最前即可）。
2. **接口还不存在**：master 里没有 `/api/tomorrow/tck/today` 和 `/api/tomorrow/tck/bundle/:hash`（任务 ⑨ 的路由+存储）。⑪ 可以先做，但 today-tck.js 拿到 404/非 200 时必须**保持 `#tckToday` hidden、什么都不做**，原有今天页流程完全不受影响。验收"可跑通"要等 ⑨ 落地。
3. **web.open 不能复用现有 `card-v2:web-open` 事件**：那个监听要求按钮带 `.card-v2-action` 且祖先 `.card-v2` 上有 `__batchItem`，TCK 按钮在 Shadow DOM 里，事件会被静默忽略（点了没反应，也不报错）。`performCardAction` 在闭包里，外部拿不到。做法：钩子里加 1 行把它暴露出来——在 `card-v2:web-open` 监听旁边加 `window.__tmCardAction = performCardAction;`（算进 15 行，原有代码不动）。today-tck.js：卡的 `payload.taskId` 存在 → `window.__tmCardAction({taskId, id:taskId}, 'open', onPending, {deferPopup:true})`；不存在或该函数不存在 → toast"这张卡缺少任务编号，动作未执行"，**绝不 window.open**（fail-closed，与 A3 一致）。onPending 的确认按钮：先简单 toast/confirm，不要求复用 mountCardConfirm（它依赖 .card-v2 DOM）。
4. **chat.composer.fill 可直接复用**：tomorrow.html:6625 已有 `card-v2:composer-fill` 监听（切到对话页+填输入框），today-tck.js 只需 dispatch，已实测 TCK 卡按钮能正确发出该动作。
5. **主题跟随**：初始从 `documentElement.dataset.effective` 读；还要用 `MutationObserver` 监听 `data-effective` 变化，调每张卡返回值的 `setTheme()`，否则用户切深浅色时卡片不跟着变。
6. **降级分支**：`supported()` 为假 / 接口失败 / `mountTck` 抛错 → 该卡不显示（或整块 hidden），旧 JSON 卡流程照走。`onError` 只记录（console + 可选上报），宿主已在卡内显示兜底。
7. **容器位置**：`<div id="tckToday" hidden></div>` 建议放在今天页 `#todayBatches`（tomorrow.html:2319）之前，卡片容器背景由 tck.css 给（卡本身透明），深色下也要给深底。
8. **CSP 本轮不做**：页面现在大量内联脚本，加 CSP 要 nonce 改造，超出 15 行；留到 P1 拆页时做（第七节第 2 条顺延）。
9. **行数门**：基线 13422，上限 13437（含本轮豁免）。测试里写死上限数字即可，以后拆页只许改小。
10. **today-tck.js 静态测试**：用 node 直接 import 不行（依赖浏览器）。建议把纯逻辑（动作分发 `routeAction(desc, env)`、降级判断）写成可导出函数，测试里传假 `env`（dispatchEvent / toast / __tmCardAction 桩）验证：composer-fill 转发、web.open 有/无 taskId 两分支、未知动作拒绝、supported 为假不请求接口。
11. **本地跑 Node 真模型时**：沙箱/代理环境里 Node 内置 fetch 需 `NODE_USE_ENV_PROXY=1` 才走代理；部署服务器直连不需要。

cc 实测（2026-12-06，真 DeepSeek）：7 条素材 → AI 选出 3 个题（正确过滤闲聊）→ 3 张卡全部由模型写成且一次过闸 → 浏览器 3/3 渲染、按钮动作正常，全程约 5 秒。
