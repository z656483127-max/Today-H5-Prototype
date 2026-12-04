# Issue 12 存储回喂接线交付 · 2026-12-04

分支 `gpt/store-feedback`；基线本地主仓 `e1662f6`。
依据：C:/todaycap/store-feedback-plan.md、STORE-MAP v1。

## 改动

- judge/decide.js：在 buildDecideContext 构造原上下文之前调用 withStoreProfile，合入只读画像输入；提供 profileStore 注入点用于隔离反例。
- judge/storeContext.js：STORE_PROFILE=1 才延迟创建现有 memory store；仅读 profileSnapshot，经既有 listProfile 做来源指纹/撤下/过期校验。缺失、错误、过期、重复或并行画像返回 profileStatus=unknown，不阻断判断。
- store-feedback.test.mjs：5 组生产上下文接线反例；package.json 挂载。
- 本报告及最终全量原始输出。

## 三轮复审与验收

1. 结构/来源：核对方案与实际入口；实际组装函数就是 buildDecideContext，在其原构造前读取画像，不新增模型/存储引擎/表。关态 withStoreProfile 返回原对象，不访问 profileStore。
2. 链路/失败：真实临时 memory.json + 原 createMemoryStore/CAS 画像；生产 buildDecideContext 接线测试证明读取一次、字段及有效 tabooRefs 到达上下文，源更正/否定后撤下，v1→v2 每次读当前版本不缓存；原文件字节读前后不变。错误读取、过期、跨账号缺失都 unknown 非阻塞。
3. 反证/全局：父代理指出多版本/并行画像歧义；新增反例同ID重复版本及不同ID并行均拒绝采信，不在损坏数据中任意挑高版本。已有 judge4 裁决及公开 Feed 输出相同，画像和约束不被展开到对外 Feed。最终全量重新跑过。

专项5/5；原画像专项4/4；全量2386/2386 exit0；架构13/13，fiveLayers --target40 为24/40、35/56；git diff --check通过。
命令：node --test server/tomorrow/store-feedback.test.mjs server/tomorrow/store-profile.test.mjs；node scripts/run-p5.cjs；架构 fiveLayers/dependencies/p0.test.mjs。
保护文件SHA256保持：5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。

## 状态和边界（必须保留）

生产 buildDecideContext 已真实导入并调用画像组装器；开关默认未启用。profile.facts 是输入标签，profileConstraints.tabooRefs 是来源为userFacts、authority=hint_only的硬约束提示，不冒充新增 task↔fact 映射或新拦截器。现有 suppression/taboo 主链不动，judge4 参数/裁决权不变。本批不宣称这些提示已单独改变裁决或增加禁提策略；依照方案“画像只旁路诊断”处理。

画像缺失时没有 profile 内容，但有显式 unknown 状态。画像源失效仅在读时撤下可用条目，不写回文件。模型、聊天、前端、冻结反例及管理实现不改。既有 storeContext 架构归层不变，没有新增跨级边。源数据版本冲突由现有 CAS 写口控制；读端不缓存旧版本，歧义记录fail-closed。

未运行真实HTTP/浏览器/生产3803验证，未部署或重启生产。DSH需合并后在目标环境开 STORE_PROFILE=1 检查账号画像读取；本批只做本地分支提交，未push。
