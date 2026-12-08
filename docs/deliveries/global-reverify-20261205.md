# 全局交叉验证报告（五轮后）· 2026-12-05

> 执行方式：5 线独立 agent 交叉验证（HEAD 10e3df3）
> 详细报告：C:\todaycap\reverify-{1,fe-browser,3,4,5}.md（共 116KB）

## 一、验证结论总览

| 线 | 结论 | 关键发现 |
|---|---|---|
| ①后端五轮 | 大部分真实 | 任务版本权威/产物受控/release/意图路由/批次持久化/简报 job 代码真实；3 个 P2 待补 |
| ②前端呈现 | 真实 | 渲染器 17/17、chart 9 kind 全绘制、四态真实、Muse PR#25 全保留 |
| ③测试体系 | 真实 | 2586/2586 三次复跑一致、manifest 锚 297/297、无 mock 自证、环境隔离真实、钩子真拦截 |
| ④部署一致性 | 发现严重滞后（P0） | 3803 跑旧代码：tomorrow.html/server.js 旧 blob、23 文件落后、16 缺失、release 只报 3 开关、FEED_BATCHES 未开 |
| ⑤评估集结论 | 可复现但口径夸大 | judge 85.7%/100% 数字可复现（但 42/42 是恒等式非泛化）；classify 9.6% 真实（轴级 13/136、exact 1/34、已知轴 0/123） |

## 二、已修复的 2 个 P0

### P0-1：server-3803.js 仍保留 /downloads 匿名直读盘
- 现象：上一轮 98f2849 只删除了 server.js 的直读块，server-3803.js 的同款块未删
- 实测：修复前 `GET :3803/downloads/global-map.html` 匿名返回 200/25717B
- 修复：8b5e034 移除该块（按行精确删除，保留 createServer/gzip 逻辑）
- 修复后实测：302（重定向登录）✅

### P0-2：部署严重滞后
- 现象：3803 部署的 tomorrow.html=18c513d（缺 db255f8）、server.js=12e5d34（缺 98f2849）、全仓 23 文件落后 1 提交、16 缺失
- 修复：全量哈希对比 1247 tracked 文件 → 同步 41 个 + 补齐 16 个缺失 → build → 重启
- 修复后实测：
  · 批次流开态 200（分组数据）
  · `?dayKey=2026-12-03` 200（batchId="day-2026-12-03" 稳定派生 ✅）
  · `/api/health?detail=1` version=10e3df3 + flags 含 FEED_BATCHES ✅
  · 回归 13/13 ✅

## 三、遗留问题（P1/P2/P3，已提交 GPT 出方案）

- P2-1：JSON 后端 tasks 无 version（json.js:247）→ demo/json 下卡片 API 全 409
- P2-2：manage.js:30,52,56 仍用 version??updatedAt??createdAt 回退链
- P2-3：同值写也 version+1（"仅内容变化"未做到）
- P1-4（方法论）：judge 100% 是恒等式非泛化；classify 9.6% 轴级需改述；合成种子集场景集中 → 需独立评估集方案
- P3-5：docs 旧回退链口径未同步

## 四、可信任的基础

- 全量 2586/2586（独立复跑 3 次一致）
- 回归 13/13（部署后复验）
- archtest 20/31 + pre-commit 钩子真拦截
- 前端渲染器/四态/Muse 交付全保留
- 五轮功能运行级验证通过（批次流/批次历史/意图路由/release）
