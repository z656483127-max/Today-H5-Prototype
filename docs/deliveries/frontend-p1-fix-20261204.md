# 前端 P1 契约错配修复报告（K1–K8）

- 日期：2026-12-04
- 修复线：DSH（本线），非 Muse 线
- 契约（权威）：`server/tomorrow/generate/schemaV2.js`（validateCardV2）
- 修改文件（仅两处）：`public/card-v2-renderer.js`、`public/card-v2-preview.html`
- 提交：`fix(card): 前端 P1 契约错配修复 K1-K8`

## 总览

审核发现 8 项 P1 契约错配：渲染器消费的形状与 schemaV2.js 权威契约不一致，导致契约合法卡片被整卡拒绝（fail-closed 过严）或错误渲染。本次全部修复，并保留「结构 fail-closed / 样式 fail-soft」分层语义不变。

| 项 | 修了什么 | 验收结果 |
| --- | --- | --- |
| K1 | chart kind 枚举 + sparkline series 形状 | ✅ 9 kind 全渲染 |
| K2 | actionRefs 对象数组 + mount 唯一 | ✅ 三挂载点 + 负例全拒 |
| K3 | surface.gradient from/to/angle/padding | ✅ CSS linear-gradient + fail-soft |
| K4 | statTile.miniBar 数值数组 | ✅ max 归一化分段条 |
| K5 | 主题显式对称 [data-theme="light"] | ✅ 双向验证通过 |
| K6 | progressGroup / timeline / eventRow / stageBadge / dotStreak / style.theme 对象对 | ✅ 形状对齐 + 负例全拒 |
| K7 | tracks 仅 grid、auto 无 value、fr 1..12 | ✅ 非 grid tracks 整卡拒绝 |
| K8 | 表格列宽（columns 1..8 字符串、行宽一致、单元格 scalar） | ✅ 行宽不一致整卡拒绝 |

## 逐项说明

### K1 chart 契约错配（最重）

**问题**：渲染器 `validateNodeTree` 只认 `kind === 'sparkline'`，其余 kind 一律 failStructure「未知图表类型」；`renderSparkline` 把 series 当数值数组消费，而契约 series 是 `[{label, points, tone?}]`。

**修**：
- 结构校验：`CHART_KINDS = ['line','bar','donut','gauge','stacked','gantt','sparkline','route','dots']` 全枚举通过；新增 ariaLabel 必填、series ≤40、points ≤1000（累计）、点形状（finite 或 `{x,y}` / `{start,end}`，`end >= start`，可带 label）校验，未知 kind 仍 fail-closed。
- 渲染：`normalizeChartSeries` 归一化 `series[].points`（finite 直接取；`{x,y}` 取 y；`{start,end}` 取时长）；sparkline 用 `series[].points` 画竖条；line/route 为 SVG polyline（route 加虚线+端点圆）、bar/stacked/dots 为 SVG rect/circle、donut 为弧段环、gantt 为 `{start,end}` 区间条、gauge 为半圆仪表+中心百分比。所有 SVG 经 `createElementNS` 受控构造、`role="img"` + aria-label。数据不可用时渲染 `card-v2-chart-placeholder` 受控占位（recordUnknown，不整卡拒绝）。

**验收**：preview 契约组「chart 九种 kind」9 个图表全部渲染（8 SVG + 1 sparkline），gantt 2 区间条、gauge 中心值、unknown=0；未知 kind `pie3d` 整卡拒绝且记录 unknown。

### K2 actionRefs

**问题**：契约 `[{id, mount, ariaLabel?}]`（mount ∈ inline/footer/icon 且全卡唯一），渲染器只接受 `string[]` 且全部挂 inline。

**修**：
- 结构校验：接受对象数组（≤20）；mount 枚举校验；`mount==='icon'` 时 ariaLabel 必填；id 必须可解析到动作表；同一动作 id 全卡只允许挂载一次（`ctx.mountedActionIds`，重复 → 整卡拒绝）。旧 `string[]` 兼容为 inline。
- 渲染：`renderActionRefs` 按 mount 分流——inline 渲染在块内、icon 渲染为带 ariaLabel 的图标按钮（`.card-v2-action-icon`）、footer 收集到 `ctx.footerActionRefs` 由 renderCard 渲染到卡 footer（排除已由 slots.actions 渲染的 id，避免同按钮两次）。

**验收**：契约组「actionRefs 三挂载点」3 个按钮分落 inline/icon/footer，icon aria-label=「打开日历设置」，unknown=0；负例（重复挂载、非法 mount、icon 缺 ariaLabel、孤立引用）全部整卡拒绝。

### K3 surface.gradient

**问题**：渲染器读 `surface.colors`（两 hex 数组），契约是 `{variant:'gradient', from, to, angle, padding}`（from/to 允许 11 色板名或 #hex，angle 0..360，padding none/sm/md/lg）。

**修**：`applySurface` 改为消费 `from`/`to`（色板名 → `var(--cv-accent-*)`，hex 直用）、`angle`（缺省 135）、`padding`（none→0，sm/md/lg→12/16/24px），CSS `linear-gradient(var(--card-v2-gradient-angle), var(--card-v2-gradient-from), var(--card-v2-gradient-to))`。非法颜色/角度 → fail-soft（recordUnknown，卡照常渲染）。

**验收**：契约组「surface 渐变」渲染成功（from 色板名 sky + to #1d1d1f、135°、lg 内边距）；负例（非法 from、角度 720）卡片照常渲染且 unknown 记录。

### K4 statTile.miniBar

**问题**：渲染器按 0..1 标量消费，契约是 ≤100 的有限数值数组。

**修**：结构校验（`statTile.miniBar` 非「≤100 finite 数组」→ 整卡拒绝，与契约 fail-closed 一致）；渲染为 `.card-v2-mini-bars` 竖向分段条组，高度按 `value / max` 归一化（max 段 = 100%）。0..1 标量保留为 renderNode 直调路径的旧形状兼容（细进度条）。

**验收**：契约组 miniBar `[6.8,7.1,7.4,6.9,7.6]` 渲染 5 段，高度 89/93/97/91/100%（max 归一化精确）；101 元素或含 NaN 的数组整卡拒绝。

### K5 主题显式对称

**问题**：CSS 只有 `[data-theme="dark"]`，light 值挂在 `:root`；暗色宿主（html[data-theme=dark]）内的浅色卡会继承暗令牌显示暗色。

**修**：设计令牌块改为 `:root,[data-theme="light"]` 显式挂载浅色令牌；`.card-v2[data-theme="light"]` / `.card-v2[data-theme="dark"]` 规则消费 style.theme 显式主题对（见 K6）。暗色宿主 + light 卡显浅色，浅色宿主 + dark 卡显暗色，theme:auto 卡继续跟随宿主。

**验收**（浏览器 computed style）：暗宿主下 light 卡背景 `rgb(255,255,255)` 前景 `rgb(29,29,31)`，显式主题对卡同；auto 卡背景 `rgb(28,28,30)`（跟随宿主）；浅宿主下 dark 卡背景 `rgb(28,28,30)` 前景 `rgb(245,245,247)`。

### K6–K8 自查（对照 schemaV2.js 逐条核对）

- **progressGroup**：新增结构校验（items ≤12、label str、ratio 0..1、value scalar），负例（ratio=2）整卡拒绝；渲染层消费 ratio/value 一致。
- **timeline**：新增校验（items ≤24、text 必填 str、at 缺失/非法 ISO 记 unknown——与服务端 unknown 语义一致、不整卡拒绝）；渲染时 displayTime 优先、at 缺 displayTime 时格式化为本地时间。
- **tracks**：新增「tracks 只允许 grid 布局」整卡拒绝；`auto` 不得带 value、`fr` value 1..12；渲染 `fr` 映射为 `minmax(0, Xfr)` 允许收缩。
- **表格行列宽**：新增 columns 1..8 全字符串、rows ≤40、每行数组长度 === 列数、单元格 scalar（str/finite）；渲染层 `table-layout:fixed` + `overflow-wrap:anywhere` 防窄容器溢出。
- **chart kind 枚举**：与契约完全一致（含 dots），见 K1。
- 其他顺带对齐：**eventRow**（title 必填、at 非法记 unknown）、**stageBadge**（state ∈ locked/active/done，中文文案映射）、**dotStreak**（state ∈ done/pending/unknown，pending/unknown 灰点）、**style.theme 对象对**（`{light:{foreground,background,border}, dark:{...}}` 消费到卡面三元色 CSS 变量）。

## 验证数据

### node 语法检查

- `node --check card-v2-renderer.js` → OK
- preview 内联脚本提取后 `node --check` → OK

### 权威契约校验（新增用例先过 validateCardV2）

5 张契约形状用例（chart 全枚举 / actionRefs / surface 渐变 / 块形状 / 显式主题对）全部 `validateCardV2` OK。

### preview 页 17 组变异回归

「17 组变异：17/17 通过」（12 组样式 fail-soft + 5 组结构 fail-closed），页面判定 `.is-missing` 计数 = 0。

### 浏览器三档宽度（Playwright，http://127.0.0.1:3803/card-v2-preview.html）

| 档 | 页面 scrollWidth/clientWidth | 横向溢出 | 17 组变异 | 契约组 5/5 | console error |
| --- | --- | --- | --- | --- | --- |
| 375 | 360 / 360 | 无 | 17/17 | 通过 | 0 |
| 768 | 753 / 753 | 无 | 17/17 | 通过 | 0 |
| 1280 | 1265 / 1265 | 无 | 17/17 | 通过 | 0 |

### 负例边界（浏览器内直跑 renderEnvelope）

fail-closed（整卡拒绝 + unknown）：未知 chart kind、actionRef 重复挂载 / 非法挂载点 / icon 缺 ariaLabel / 孤立引用、miniBar >100 或含 NaN、非 grid tracks、表格行宽不一致、progressGroup ratio 越界 —— 12/12 全部正确拒绝。
fail-soft（照常渲染 + unknown）：渐变 from/to 非法、渐变角度超限 —— 2/2 正确。

## 剩余缺口

1. chart 的 `axes / annotations / thresholds` 字段：结构形状已通过校验，但渲染层暂不绘制（契约合法、渲染忽略），后续可在图表上叠加标注线。
2. `sparkline` 旧形状（series 为纯数值数组）在结构校验层不再接受（与契约 fail-closed 一致），仅渲染函数保留直调兼容；历史宿主卡需随服务端一起切到 `[{label, points}]`。
3. `theme:'auto'` 跟随宿主的判定依赖宿主 html 上的 data-theme 或系统 prefers-color-scheme；渲染器未主动探测 prefers-color-scheme（继承浏览器默认行为）。
4. 3803 验证环境为 demo-acceptance 部署副本，验证前已将两文件同步并重启（TOMORROW_AUTHN_ENABLED=0）；线上部署需按常规 sync 流程同步。
