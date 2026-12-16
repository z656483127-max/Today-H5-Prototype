# Muse 任务 #2：数据源管理与采集状态前端（3 个 API 已就绪）

> 给 Muse（网页版）：后端 3 个 API 已上线，你直接消费做前端页面。
> 上下文：docs/muse/ 之前的对齐说明 + 任务书；本任务书自包含 API 契约。

## 背景

Tomorrow 采集层后端已就绪：14 个数据源注册表（H5 能采 8 个 + 演示 1 个 + 原生预留 5 个）。
现在做前端三页，让用户能看到/管理采集状态。**数据从下面 3 个 API 拿，全部只读。**

## 三个 API 契约（实测返回）

### ① GET /api/tomorrow/collect/sources（数据源列表）
```json
{
  "object": "collect-sources",
  "total": 14, "h5": 8, "mock": 1, "reserved": 5,
  "sources": [
    {"id":"chat","name":"对话","kind":"h5","capabilities":["read"],
     "status":"active","note":"","lastCollectedAt":null,"itemCount":0},
    {"id":"health","name":"健康（演示）","kind":"mock",
     "status":"active","note":"H5 手动录入+演示数据（simulated:true）；HealthKit 为原生能力"},
    {"id":"health-connect","name":"健康（设备）","kind":"native",
     "status":"reserved","note":"原生专属，H5 不可用，即将支持"}
  ]
}
```

### ② GET /api/tomorrow/collect/status（采集状态）
```json
{"object":"collect-status","dayKey":"2026-12-04","todayTotal":12,
 "activeSources":9,"reservedSources":5,
 "distribution":[{"id":"task","name":"任务","itemCount":12,"lastCollectedAt":"..."}]}
```

### ③ GET /api/tomorrow/collect/health-mock（健康演示数据）
```json
{"object":"collect-health-mock","simulated":true,"dayKey":"2026-12-04",
 "metrics":[{"key":"sleep","name":"睡眠","unit":"小时","value":7.4,"trend":"up",
             "note":"演示数据（非真实健康数据）"}],
 "note":"H5 版健康为演示数据；真实健康采集为原生能力，接口已预留"}
```

## 要做的页面（单文件 HTML，中文，无外部依赖）

### 页面 1：数据源管理页（collect-sources.html）
```
· 14 个源卡片列表，按 kind 分组三段：H5 可采集 / 演示 / 原生预留
· 每卡：源名 + kind 徽标 + status 状态点（active 绿 / reserved 灰 + "即将支持"）
· 原生预留卡片灰化 + note 显示（"原生专属，H5 不可用，即将支持"）
· 顶部统计条：总 14 · H5 8 · 演示 1 · 预留 5
· 数据来源：API ①（真实 fetch；无数据时显示"暂无数据"不报错）
```

### 页面 2：采集状态卡（collect-status.html）
```
· 顶部：今日采集总数（大数字）+ 日期
· 来源分布条：每个有计数的源一条（名字 + 条数 + 小进度条）
· 底部：活跃源 9 个 · 预留 5 个（小字）
· 数据来源：API ②
```

### 页面 3：健康仪表盘（health-mock.html）
```
· 4 个指标卡（睡眠/步数/心率/专注）：名称 + 数值 + 单位 + 趋势箭头
· 【显著标注】顶部横幅："模拟数据——H5 版演示；真实健康采集为原生能力（即将支持）"
· 数据来源：API ③（响应里 simulated:true 必须展示横幅）
```

## 技术约束（同前任务书）

```
· 单文件 HTML（内联 CSS/JS），中文，无外部依赖（不联网）
· fetch 相对路径 /api/tomorrow/collect/*（同域部署）
· 鉴权：页面在登录环境里用（beta05/[已轮换凭据：请用环境变量 BETA05_PASSWORD 或密码管理器获取，不再写入文档] 测试），fetch 带 credentials
· 文件命名：collect-sources.html / collect-status.html / health-mock.html
· 输出：三个文件代码，开头注释任务名+日期+数据来源
```

## 验收

```
① 三页都能拿到真实 API 数据（本地起服务后打开页面无报错）
② simulated:true 时健康页横幅显著可见
③ 原生预留源显示"即将支持"且灰化
④ 无外部网络请求、中文、响应式不崩
```
