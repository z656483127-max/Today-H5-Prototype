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
