# DSH 自动化运行报告（AUTO-RUN-20261206-dsh）

> 用户睡觉期间自动完成 DSH 对应档位任务。基线 master 8bca739 → 当前 e0d8ed5。

## 一、完成清单

### 第一档 4：D-P0 部署开关固化（f0eeed2）✅

```
问题：运行态开关（TCK_CARD/TCK_PREGEN/QA_CARD_V2/MANAGE_BYPASS/
ROUTINES_TICK/TASK_REAPER_TICK/TOMORROW_EXTRACT_MODEL/TCK_DAILY_LIMIT）
在 .env.local 但启动脚本不注入——重启即回退。

修法：
· 8 开关唯一清单写进部署脚本（scripts/ops/start-all.ps1 + watch3803.ps1 + sync-demo.ps1 三条重启路径统一注入）
· 启动后三段校验（进程真实 env/启动日志/接口）
· kill+watchdog 重启实测：8 开关逐键生效（-Check 9/9 exit 0）

证据：f0eeed2（6 文件 +913/−1）
```

### 第二档 5：记忆写入接口 OOM（2ecdbfc）✅

```
问题：/api/tomorrow/memory POST 在 parseJsonObject 之前 clone().text()/json()
全量预读 body——1MiB 上限被绕过（认证用户可 OOM）。
实测旧行为：16MiB 无 content-length → 返回 413 但源流已读完 16MiB（RSS 146MiB）。

修法：ownerWriteSession 先于读体；请求体只经 parseJsonObject 单次流式读。

证据：2ecdbfc（4 文件：route.js+新测试 9 例+package.json+manifest）
新测试：>1MiB→413 不 OOM
```

### 第二档 8：改时间 CAS 空转+取消覆盖（4c25ffa）✅

```
问题：
· D-01 改时间 CAS 空转：dueAt 不是内容字段、不推进 version——
  expectedVersion 永远等于当前版本→并发两次改时间都成功、后写覆盖
· D-02 取消盲写：applyDisposition 不校验版本，可能覆盖并发改动

修法：dueAt 更新纳入版本推进；cancel 走原子 CAS。

证据：4c25ffa（11 文件）
验收：并发模拟（两次改时间→第二次 409）+ cancel 覆盖测试
```

### 已完成（上一轮，cc 可划掉的两项）

```
✅ D3b 前端"记忆已更新"行（8bca739）：
   收到 memory.updated→那条消息下「记忆已更新：X」/「早就记着了：X」
✅ 部署开关打开（ROUTINES_TICK=1/TASK_REAPER_TICK=1）+健康表确认
   （/api/health?detail=1 的 loops 数组）
```

## 二、验证数据

```
✅ 全量 p5：3252/3252 全绿 0 跳过（manifest 392 文件）
✅ 统一 manifest 重算（三件收口后一次）
✅ 部署：16 文件同步+build+重启 3803（200）+公网 200
✅ 已推 GitHub（master e0d8ed5）
```

## 三、过程中遇到的问题（诚实）

```
① 部署时 3803 起不来（.next 损坏：prerender-manifest 缺失）
   → 清 .next 全量重建解决（这是重复出现的问题——原因：多次 kill/build
     中断导致 .next 半成品——建议后续部署脚本加"build 完整性校验"）
② 三 agent 并发改 manifest 冲突——统一收口时重算一次解决
   （agent 之间无法互相 send_message——平级关系，已由 lead 转告协调）
```

## 四、剩余（等 cc/用户）

```
第一档 1/2/3（卡片安全攻击链 S01-S06）——cc 做（它写的 gate）
第二档 6/7/10（labelFacts 超时/卡片指纹/90 句报红）——cc
第二档 9（浏览器自动化）——等 cc 写脚本，DSH 接门禁
第三档 11-15（双向记忆/凌晨反思/时机反馈/后台并行/版本撤回）——cc 为主
第四档（时间时区）——后置
```

## 五、大白话总结

```
你睡觉这段时间，我把 DSH 该做的三件事全做完了：
① 服务重启不再丢开关（8 个开关写进三条启动路径，实测杀进程重启后全在）
② 记忆写入接口不会再被大请求撑爆（先限流再读，实测 16MB 攻击被 413 挡住）
③ 改时间/取消任务不会互相覆盖了（版本冲突会返回 409）
测试 3252 条全过，已部署上线（3803/公网都 200）。
剩下的活都是 cc 的：卡片安全攻击链（最重要）、几个小毛病、
以及"它记得自己答应过什么""夜里整理能看见"这些 Today 特色。
部署遇到一次 .next 损坏，清掉重建就好了——建议以后加个构建完整性检查。
```
