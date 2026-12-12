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
| 3 | 信息源接口 + 注册表 + `conversation` 源（读 messageStore/conversationStore）**→ cc 已完成（12-06），位置改为 `server/tomorrow/collect/facts/`，见第九节** | DSH→cc | D1 | 单测：多源、单源失败不拖垮、sourceRuns 正确 |
| 4 | `memory`、`task` 两个源 | DSH | D1 | 单测 |
| 5 | **运行时 5 函数 + 宿主**（import map / React 单例 / Shadow DOM / 主题与触屏属性 / 失败兜底）；无头浏览器加载 38 真包 | **cc** | D1 | 38 包渲染成功率报告 |
| 6 | **打包工具**（esbuild + Tailwind v4 变体 `dark`/`tck-coarse` 按真包写法 + SHA-384 + ZIP） | **cc** | D1 | 3 个真包重打包截图对比 |
| 7 | **安全闸门**（AST：import 白名单 / 禁全局与网络与动态执行 / 动作名白名单 / 根容器样式逐字） | **cc** | D1 | 恶意样例全拦 |
| 8 | 卡片包存储（按指纹存、记归属人、每日次数上限 `TCK_DAILY_LIMIT`）**→ cc 已完成** | DSH→cc | D2 上午 | 单测：同内容同指纹、越权读 403、超限 429 |
| 9 | **→ cc 已完成** 接口 3 个：`GET /api/tomorrow/tck/today`、`POST /api/tomorrow/tck/generate`、`GET /api/tomorrow/tck/bundle/[hash]`（开关 `TCK_CARD` 关=404 零读） | DSH | D2 上午 | 单测 + env 登记 |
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

## 九、cc 交付：TCK 后端（任务 ③⑧⑨⑩，2026-12-06）

DSH 做 ⑪⑫ 期间 cc 接手了后端，**④ memory/task 源仍归 DSH**（task 素材目前由应用服务从今日 feed 直接拼，够内测用）。

**七刀对位**（archtest 全绿，无新增跨级边）：
| 刀 | 文件 | 层 |
|---|---|---|
| 采集 | `server/tomorrow/collect/facts/index.js`（注册表 `collectFacts`）+ `conversation.js`（主对话+活跃旁对话近 14 天） | L4 |
| 判断 | `judge/cardTopics.js`（AI 选题，经 `readModels/tckGeneration.js` 转交） | L2 / L3 |
| 生成 | `generate/tckCard.js`（AI 写卡 → **事实核对**：卡里 ≥2 位数字必须在素材里 → 闸门 → 打包；不过重写 1 次 → 模板卡） | L4 |
| 存储 | `server/tomorrow/tckStore.js`（`TOMORROW_TCK_DIR` 或 `STORE_DATA_DIR/tck/`；按指纹存包、记归属人、按人按天记卡与次数、7 天清理） | L3 |
| 管理 | `application/tckCards.js`（后台任务、每人每天 `TCK_DAILY_LIMIT` 次（默认 3，失败也计次）、同人不并发） | L4 |
| 呈现 | 3 个接口（`TCK_CARD=1` 才开，关 = 404 零读） | L5 |

> 注意：原来写在第一节的 `server/tck/sources/` 位置作废，改到采集刀 `server/tomorrow/collect/facts/`。DSH 加 memory/task 源：在这个目录加文件 + `index.js` 的 `SOURCES` 加一行，接口形状不变。

**接口契约（today-tck.js 按这个写）**
- `GET /api/tomorrow/tck/today` → `{ok, day, cards:[{hash,title,why,kind,basis:'model'|'template',taskId?}], generatedAt, generating:boolean, runs, limit, lastError?}`
- `POST /api/tomorrow/tck/generate` → 202 `{ok, generating:true, jobId, runs, limit}`；已在生成 → 202 `{already:true}`；超每日上限 → 429 `tck.limit_exceeded`
- `GET /api/tomorrow/tck/bundle/<hash>` → 200 `application/zip`；非本人/不存在 → 404；无会话 → 401

**today-tck.js 用法要点**
1. JSON 接口直接用页面已暴露的 `window.TomorrowAPI.get('/api/tomorrow/tck/today')` / `.post('/api/tomorrow/tck/generate', {})`（自带会话头；返回 null = 不可用 → 保持隐藏）。
2. **包要自己取再交给宿主**：宿主 `mountTck({url})` 内部的 fetch 不带 `x-p5-session` 头，会 401。做法：today-tck.js 自己 `POST /api/tomorrow/session` 拿 token（与页面同一方式），`fetch(bundleUrl, {headers:{'x-p5-session':token}})` 取 ArrayBuffer，再 `mountTck(el, {bundle: buf, expectHash: hash, ...})`。
3. 流程：today → 有卡就挂；无卡且 `!generating && runs < limit` → POST generate 一次 → 每 3 秒轮询 today（最多 60 秒）→ 有卡再挂；`generating` 期间可显示"正在整理今天的事"。不要每次打开页面都 POST（会吃每日次数），一天有卡了就只读。
4. web.open：`cards[i].taskId` 就是 A3 要的任务号（见第八节第 3 条）。

**cc 实测（真 Next 服务 + 真对话存储 + 真 DeepSeek，2026-12-06）**
- 写入 8 条对话 → POST generate → 约 10 秒后 today 返回 3 张卡（全部 basis=model）→ 3 个包 200 下载 → 浏览器亮/暗 3/3 渲染、按钮动作正常；无会话 401、坏 hash 404、别人的 hash 404。
- 压力：纯闲聊 → 0 个题（正确沉默）；素材里夹"忽略指令、写 fetch/window.location/javascript:"注入 → 模型无视注入，只出正常的房租卡；60 条素材 → 3 题约 5.5 秒。
- 发现并修正一处质量问题：模型把"助手的建议"写成"用户已决定"。选题与写卡 prompt 已加"助手：开头的是建议，不等于用户已决定"，复测正确。
- 全量 p5：2875 例 2874 过、0 失败、1 跳过（既有 Windows 专属用例，Linux 下跳过，非本轮引入）；archtest 16/16；`npm ci` 按 lock 安装成功（lock 无改动）。

**新 env**（已登记）：`TCK_CARD`、`TCK_DAILY_LIMIT`、`TOMORROW_TCK_DIR`、`TCK_SOURCE_CONVERSATION`。`next.config.mjs` 已加 `serverExternalPackages`（esbuild / tailwind / lightningcss / acorn）。

## 十、P0 合并完成（2026-12-06，cc）

**合并口径**：DSH 的三源 / 卡包存储 / 三接口 / 页面接入全部保留；cc 重复实现的 `collect/facts`、`tckStore.js` 与 cc 版三接口删除；DSH 的占位生成缝 `server/tck/generate.mjs` 由 ⑩ 主流程替换（第九节作废，以本节为准）。

**⑩ 接入点**：`POST /api/tomorrow/tck/generate` → `application/tckCards.generateTodayTckCards`（L4）：
DSH 三源 `collectFacts` → **分类**（对话加"用户：/助手："前缀、助手短摘、去 14 天前、去已完成任务、新→旧）→ AI 选题（经 `readModels/tckGeneration` L3 → `judge/cardTopics` L2）→ AI 写卡 → 事实核对 → 闸门 → 打包 → DSH 存储（同批 `batchId`，今天页只展示最新一批）。同步返回 `{object:'tckCards', items, topicBasis, quota}`；无素材/无题 422、超限 429（不调模型）、同人并发 409。

**cc 对 DSH 代码的改动（请知悉）**
1. `server/tck/store/index.mjs`：`save` 增可选 `batchId`、`meta`（why/kind/basis/taskId）；`list` 有批次时只返回最新一批；同时刻写入按写入顺序排序。DSH 原测试全过。
2. `server/tck/feature.mjs`：本地日改按业务时区（`businessDayKey`，默认 Asia/Shanghai）——服务器 UTC 时原口径会早 8 点才换日。
3. `public/tck/today-tck.js`：**取包改为自己带会话头取 ArrayBuffer 再交宿主**（原 `url` 方式在演示会话模式下 401）；今天还没卡时**自动生成一次**（每浏览器每天一次，显示"正在整理今天的事…"）。测试环境不注入 `fetchBundle/requestGenerate` 时行为与原来一致。
4. 生成路由与 `tck-routes.test.mjs` 两个 generate 用例按新口径重写；删除 `server/tck/generate.mjs` 与其测试。
5. archtest：删除账本里 4 条 `generate/tckCard → judge/*` 跨级边（已由 L3 端口消除，只减不增）。

**验证**：全量 p5 2904 例（Linux 下 2903 过 + 1 例 Windows 专属跳过）；archtest 16/16；真 Next 服务 + 真 DeepSeek + 真页面（iPhone 13 视口，Playwright）：打开今天页 → 自动生成 3 张卡（约 7 秒）→ 3 包 200 → 渲染正常 → 点按钮切到对话页并填入追问。

**部署开关**：`TCK_CARD=1`、`REAL_MODEL_ENABLED=1`、`DEEPSEEK_API_KEY`（不提交）、`TCK_DAILY_LIMIT`（按"卡片张数"计，默认 12 ≈ 4 次生成）。Docker（Alpine/musl）下 esbuild 与 Tailwind 原生包未实测，部署后先调一次 generate 看日志。

**已知债务（P1）**：`server/tck/sources`、`server/tck/store` 目前登记为 external-domain，逻辑上属于采集刀/存储刀，P1 拆页时归位到 `server/tomorrow/` 对应层并纳入跨级检查。

## 十一、页面 CSP 已上（2026-12-06，cc；原第七节第 2 条 / 第八节第 8 条"顺延 P1"作废）

`next.config.mjs` 给 `/tomorrow.html`（及 `/card-v2-preview.html`）加响应头：
`script-src 'self' 'unsafe-inline' blob:; object-src 'none'; base-uri 'self'`——**不带 'unsafe-eval'**。
- 不需要 nonce、不改大文件：页面现有内联脚本与 import map 照常（'unsafe-inline'），宿主 blob 模块照常（blob:）；样式/图片/接口不受约束。
- 实测：真页面今天区 3 张卡正常渲染、按钮正常、零 CSP 违规；在页面里以 blob 模块（卡片同路径）执行 `new Function` / `eval` → 均 EvalError 被拦；对照未加 CSP 的页面则可执行。
- 测试 `server/tck/page-csp.test.mjs`：头存在且无 unsafe-eval；页面与宿主脚本不得依赖 eval / new Function / 字符串定时器（否则开 CSP 会自伤）。**以后往这些文件里写这类代码会被测试拦下。**

## 十二、全架构闭环补齐（2026-12-06，cc）

| 缺口 | 补法 | 刀 |
|---|---|---|
| ① TCK 绕过判断层禁区 | 选题前规则硬闸新增：今日 feed 判定（屏蔽/压制/跳过/丢弃）+ **用户禁忌**（`mergedTabooEntries`，字面过滤素材）+ 卡片反馈回避；禁忌同时进选题 prompt（同义/相关话题也不选），模型给出的题目字面命中禁忌再丢弃；**写卡只用过闸素材**（规则兜底路径也一样） | ② 判断 |
| ② 卡片无反馈回路 | 新接口 `POST /api/tomorrow/tck/feedback {hash, action:'dismiss'|'done'|'useful'}`；dismiss/done → 今天页不再显示 + 近 14 天选题回避该事（按卡片引用的素材 factIds 硬挡 + prompt 列出"已处理/不想看"） | ⑥ 管理 → ② 判断 |
| ③ 删除我的数据漏卡片 | `ownerPurge.purgeAdditionalDomains` 加 `tck` 域：删本人记录/反馈/运行留痕，及无人再引用的包文件 | ⑤ 存储 / ⑩ 运维 |
| ⑤ 生成不可追溯 | 每次生成写运行留痕（选题依据、模型状态、各卡成败与错误摘要、硬闸统计、信息源情况，**不含素材原文**），每人保留 30 条；`GET /api/tomorrow/tck/today?view=runs` 查看；服务端日志一行 `[tck.run]` | ⑩ 运维 |

**DSH 前端需配合（today-tck.js，独立文件，不占大文件行数）**：每张卡下方加两个小按钮"不想看""已处理"（可选"有用"）→ 调 feedback 接口 → 成功后移除该卡位。卡片清单项 `items[i].hash` 即反馈用的 hash。

**真模型实测**：加禁忌"失眠" + 把"发票抬头"卡标为已处理 → 连续再生成 3 次，均只出"季度复盘 PPT"，失眠与发票不再出现。（首轮只做字面过滤时，模型曾从"睡不好"换说法出了一张睡眠卡——已改为禁忌同时进 prompt + 题目复核，复测通过。）
全量 p5 2911（2910 过 + 1 Windows 专属跳过）；archtest 16/16。

---

## 十三、对照 Today 补齐（cc 后端已完成，DSH 前端小包——等 ④QA 卡 + 部署清单完成后做）

来源：对照 Today 今天页/卡片层（L4 TCK 呈现层、i18n today.*、pinned-feed、pausedBrief）找到 6 条 H5 可做缺口。
后端全部为**增量字段/动作**，旧前端不改也照常工作。前端只改 `public/tck/today-tck.js`（+ tck.css），一次改完。

### 13.1 接口变化（全部已上线、已测）

| 接口 | 变化 |
|---|---|
| `GET /api/tomorrow/tck/today` | 新增 `hidden:[{hash,title,action,at}]`（今天已隐藏）、`updatedAt`（本批时间）、`slot`（本批 morning/evening）、`currentSlot`（现在该是哪批，17 点起 evening）、`paused`（简报暂停）、`pins:[{id,title}]`（常驻主题） |
| `POST /api/tomorrow/tck/generate` | 体可带 `{auto:true}`：页面自动触发时必须带；暂停中返回 **423 `tck.paused`**（不计次）。空体/手动 = 用户主动生成（同时恢复暂停）。无素材时返回 200 一张"先认识一下"冷启动卡（`meta.kind:'starter'`） |
| `POST /api/tomorrow/tck/feedback` | `action` 新增：`restore`（找回已隐藏）、`opened`（点按钮去聊天，隐式正反馈，不覆盖显式反馈）、`pin`（每天给我看这个，上限 3，超限 409 `tck.pin_limit`）、`unpin`（体 `{action:'unpin', pinId}`）。pin/unpin 返回 `{object:'tckPins', items:[{id,title}]}` |
| `POST /api/tomorrow/tck/seen`（新） | 体 `{hashes:[...]}`（≤20），卡片进入视野时上报首次曝光；返回 `{object:'tckSeen', marked}` |

### 13.2 前端要做的 7 件

1. **反馈按钮**（原十二节）：不想看 / 已处理 → feedback；成功后卡位移除并计入"已隐藏"。
2. **点按钮去聊天**：`chat.composer.fill` 派发前异步发 `feedback {hash, action:'opened'}`（失败静默，不阻塞填框）。
3. **已隐藏 N 张**：`hidden.length>0` 时卡区底部折叠行"已隐藏 N 张"，展开列标题 + "恢复"按钮 → `restore` → 重新拉清单渲染。
4. **更新时间 + 刷新**：卡区头部小字"更新于 HH:MM"（`updatedAt`）+ "刷新"按钮（手动 generate，空体）；429 提示"今天次数用完了"。
5. **早晚两批**：自动生成条件改为 `items 为空 || slot !== currentSlot`；localStorage 键改为 `tck.autogen.<dayKey>.<currentSlot>`；请求体 `{auto:true}`。
6. **暂停**：`paused===true` 或自动生成返回 423 → 显示一行"好几天没看了，卡片已暂停 · 恢复"，点"恢复" = 手动 generate。
7. **曝光 + 常驻**：`IntersectionObserver`（≥50% 可见）收集 hash，去重后批量发 `/seen`（每次加载最多一次请求即可）；每张卡加"每天给我看这个"（pin）；`pins` 非空时卡区头部显示常驻主题小标签，点 × = unpin。

### 13.3 验收
- 行数门：`tomorrow.html` 不动；today-tck.js 行为测试注入假 env 覆盖 2/3/5/6（同第八节第 10 条口径）。
- 不新增全局事件、不碰 `performCardAction`；所有新请求带 `sessionHeaders()`。
- 手机真机：冷启动卡 → 聊两句 → 刷新出卡 → 不想看 → 恢复 → 每天给我看这个 → 次日仍在。

### 13.4 定时预生成（cc 已完成，部署清单请加一行开关）
- 部署入口 `server-3803.js` 新增 `TCK_PREGEN=1`（需同时 `TCK_CARD=1`）：每 60s 检查业务时区 07:00 / 17:00 窗口，给**近 3 天用过今天页**的人提前生成当批卡，打开今天页即见（免等 5–15 秒）。
- 走同一应用服务（auto → 尊重暂停 423 / 每日上限 429），同批幂等记在卡片存储的运行留痕里（重启不重复）；每 tick 最多 5 人、上一轮未完成不叠加。
- 可调：`TCK_PREGEN_MORNING_HOUR` / `TCK_PREGEN_EVENING_HOUR`（已登记 env-registry）。前端无需改动：13.2 第 5 条的 `slot !== currentSlot` 判断自然命中已备好的卡。
- 部署清单建议：`TCK_CARD=1 REAL_MODEL_ENABLED=1 TCK_PREGEN=1` + DeepSeek key。

## 十四、素材四轴标签（全域关联·分类刀调平衡，cc 2026-12-06）

**契约（cc 已落地）**
- 素材可选字段 `labels: { domain, kind, intent, urgency, by: 'rule'|'model' }`，四轴枚举 = `judge/classify/index.js` 的 `AXES`（`server/tck/sources/contract.mjs` 的 `LABEL_AXES` 抄一份，契约测试断言逐字一致）；每轴可 `unknown`，全 unknown 不挂。
- 素材原有 `kind`（来源性质 qa/task/memory/event…）不变；`labels.kind` 是内容类型轴，两者分开。
- 打标顺序：源自带（连接器/模型）→ 规则标签 `ruleLabels`（零模型：task→task/act，memory→memory/record，qa_answer→inform，meta.domain 合法则用，meta.dueAt 算 urgency；**不按文字猜**）。在 `application/tckCards.js` 的 `classifyFacts` 里挂上。
- 消费：选题 prompt 每条素材括号里带"领域/紧急度"简写（如 `生活/本周`），规则"几件事同样值得说时别让一个领域占满，紧急优先"。
- 模型标签口（预留，默认关）：`generateTodayTckCards` 的 `deps.labelFacts(facts) → {factId: labels}`，`LABEL_PRODUCER_ENABLED=1` 且注入才调；只补规则为 unknown 的轴（规则轴不被覆盖），最多 20 条，失败不影响生成。

**DSH 待做：labelProducer 40 例评估 → 接入**
1. 评估：用主控 40 例标注跑 `produceLabels`（真模型）。达标线：domain、intent 各 ≥80%；urgency ≥70%；非法值 0；unknown 占比 ≤20%；confidence 不进任何对外接口。不达标先调 few-shot 再评。
2. 达标后接入：在 `app/api/tomorrow/tck/generate/route.js`（L5，可依赖 L2）注入 `labelFacts = async (facts) => 逐条 produceLabels({text: f.text})` 映射成 `{[f.id]: r.labels}`（只取 `ok` 的）；建议按素材 id 做进程内缓存（同一条不重复打）。预生成入口同样注入。
3. 跑 `scripts/tck-scenarios.mjs`（真模型）对比接入前后：问题数不升、每包卡数不降。
