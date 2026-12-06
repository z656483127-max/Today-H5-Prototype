# 全局代码审查报告（DSH 只读审查 · 2026-12-06）

> 两阶段：①任务（snoozed/长尾回归已完成）②全局审查 6 角度（3 agent 只读，未碰 cc 文件）
> 证据：C:\todaycap\full-audit-{①②线,③④,⑤⑥}.md

## 一、两阶段完成情况

```
✅ 阶段一任务：
  ① snoozed 不推（f05c430）——taskSalience 的 phase==='snoozed'
    （disposition=deferred 且 <1h）排除——测试锁定
  ② 长尾回归 90 句（c335caf）——40 口语+30 计划+20 口头完成：
    【63 PASS / 27 未通过】漏判清单交 cc
  ③ memory.updated 前端——等 cc M3（它已推 M1/M2/M4/M6，M3 未到）
  ④ 收尾报告——本报告（合并进全局审查）

✅ 阶段二全局审查（6 角度 3 线）：本报告
```

## 二、全局审查问题清单（按严重度）

### 🔴 P0（内测前必须修）

```
安全（TCK 卡片代码隔离，AI 生成）：
S01 三闸不防网络外泄：卡片直接渲染 <img src=https://…>、style url()、
    video poster → gate PASS+出包成功——模型写卡时能看到素材，
    可把私密内容烘焙进 URL 外泄
S02 元素工厂只守调用不守返回树：伪造 React 元素/__proto__ 继承 props/
    事后改写 el.props 三条均过闸——React 19 实测渲染出注入 HTML
S03 ref 通道逃逸：静态禁字面量但运行时禁表无 ref——DOM 节点+attachShadow
    逃逸 MutationObserver（静态链完整，未实机最后一跳）
S04 Tailwind 任意值 bg-[url(https://…)] 构建期写进 widget.css（实测出包）
S05 写卡 prompt 无"素材是数据"防线（素材原文含换行直拼）——与 S01
    可串成"注入→外泄"
S06 记忆/任务/QA 用户可控字符串直进 system prompt
部署单点：
D-P0 重启即降级/换库：start-all/sync-demo/watchdog 不注入运行态开关
    （TCK_CARD/TCK_PREGEN/QA_CARD_V2/MANAGE_BYPASS=1 无文件来源）
    ——重启即回退，内测环境不可复现
```

### 🟠 P1（内测期会出问题）

```
OOM/性能：
E-01 /api/tomorrow/memory POST 在 parseJsonObject 之前 clone().text()/json()
     全量预读 body——1MiB 上限被绕过（认证用户可 OOM）
T-03 labelFacts 无 deadline/signal、串行 20 条——开闸即可能超时
数据一致性：
TCK hash 只覆盖 widget.mjs（跨天同内容 manifest 陈旧/旧反馈残留
     →"生成成功但列表隐藏"）
改时间 CAS 空转、取消盲写可覆盖
测试盲区：
P1 前端交互零浏览器自动化（无 playwright/jsdom——384 测试全 node:test）
P1 cc 新功能不在 master 门禁（对话压缩/记忆生命周期/M3）
P1 648bc3e 用测试"锁定"夜间整轮拒跑的已知 bug 作为期望值
P1 90 句意图长尾只打印不设退出码、不在 p5TestFiles
环境：
C-01 运行态开关无文件来源（重启回退）
C-02 labelFacts 未开闸
B2 运行桥是 12-03 旧副本且 env mtime 晚于启动
env-registry 挡不住 env[flag] 动态键（实测漏 ASR/TTS_ENABLED）
```

### 🟡 P2（后置/技术债）

```
中12+（详见三线报告）：pregen 整点窗口无补跑+单人无超时/
采集契约校验在默认链路空转（脏 occurredAt 可绕过 14 天）/
1.3 万行 tomorrow.html/定时器泄漏面/错误吞没残留/时区残留 6 处/
activeTurns 进程内/备份恢复未测
```

## 三、需要完善的地方（可行动清单）

```
内测前必修（P0）：
① TCK 卡片外泄面（S01/S04）：gate 增加 URL 来源白名单（禁 https/img src/
   style url 外链）；或 host 渲染时过滤外链资源
② 元素工厂守返回树（S02/S03）：gate 校验渲染树（禁 proto/ref/事后改写）
③ 写卡 prompt 加"素材是数据"防线（S05）
④ 部署开关固化（D-P0）：把运行态开关写进部署脚本/watchdog 注入
内测期修（P1）：
⑤ memory POST 预读绕过（E-01）
⑥ labelFacts deadline（T-03）
⑦ TCK hash 覆盖全部文件（不止 widget.mjs）
⑧ cc 新功能合 master 进 p5 门禁
后置（P2）：技术债清单 12+ 项
```

## 四、给 cc 的问题清单（它做 M3/J1/J2/L1 时可参考）

```
① S01-S06 安全面（它写的 gate/elementGuard/host 都在这条链上）
② 648bc3e 的"锁定已知 bug"——测试锁的是 bug 不是契约（要改）
③ M3 记忆更新提示——DSH 前端等它
④ 对话压缩/记忆生命周期新功能——合 master 后要进 p5 门禁
```

## 五、大白话总结

```
DSH 这轮：任务完成（延后 1 小时内不推+90 句长尾回归 63 过 27 漏），
全局审查找出一堆问题——最严重的是【TCK 卡片代码的隔离不够】：
AI 写的卡片能外链偷数据（img/style url）、能伪造 React 元素注入 HTML、
能走 ref 通道逃逸——这是"AI 写代码"架构的实际风险，内测前必须补；
第二严重是【部署一重启就换库/降级】——运行态开关没有文件来源；
其余是测试盲区（前端没浏览器自动化/cc 新功能没进门禁）和性能
（memory POST 预读绕过上限/labelFacts 无超时）。
清单已按 P0/P1/P2 排好，等你/cc 决定修哪些。
```
