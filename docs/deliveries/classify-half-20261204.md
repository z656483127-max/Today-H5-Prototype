# Issue 4 分类旁路交付 · 2026-12-04

分支：gpt/classify-half。原始起点 b22fd03；契约基线快进至 632aa71（rev2）。

## 变更

- judge/classify/index.js：L2 纯函数，四轴校验、unknownFlags、逐轴来源依据、P5 显式适配、六组组合路由与开关。
- judge/classify/classify.test.mjs：14 项专项，覆盖 640 种有效组合及 rev2 八类反例。
- judge/classify/README.md：输入、输出、旁路边界和采用限制。
- archtest/fiveLayers.mjs：仅增加 L2 注册。
- package.json：仅挂载新增专项。
- 本报告与全量原始输出。

## rev2 逐项核对

1. now→now；low/normal/high→unknown；非法 P5 later→unknown。
2. nThreshold 必须显式正整数；缺省不启用冷却，同 kind 达阈值才返回冷却建议。
3. P5 等级不转换到 today/week/later，显式 unknown 不被适配器吞掉。
4. 空值、映射表继承键、输入原型继承的合法标签均有反例。

## 三轮复审与证据

1. 契约审查：逐项核对 rev2 四轴、六路由组、unknown 与门禁优先、P5 语义及阈值。
2. 边界审查：补强真实原型继承、未配置阈值及 P5 later 反例；无存储、模型、网络调用。
3. 集成审查：全量 2347/2347 exit 0；分类专项 14/14，架构三个文件合计 13/13；
   fiveLayers --target 40：原范围24/40，完整图35/56；git diff --check 通过。

命令：node scripts/run-p5.cjs；node --test server/tomorrow/judge/classify/classify.test.mjs
及 archtest/{fiveLayers,dependencies,p0}.test.mjs；node server/tomorrow/archtest/fiveLayers.mjs --target 40。
全量原始输出见 classify-half-full-20261204.txt。
主仓 store.json SHA256 前后均为 5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。
冻结反例、聊天、前端、生产裁决未改，无生产模块引用本模块。

## 实际边界与 DSH 接续

本批实现结构化标签校验/适配及组合路由；裸文本无标签依据时返回 unknown，未实现 NLP 自动分类。
路由为 executed:false 的建议，pending_confirmation 是返回状态，不是已入库队列。
notify/todo、memory/diary 为可选能力建议，未来采用层须选择目标并执行授权、确认及幂等。
冷却计数由调用方按 owner 提供；不读生产反馈，不修改真实配额。
CLASSIFY_BYPASS 默认关；开关开也无副作用。本批不是生产采用。
DSH 接续 review、13 条浏览器回归、merge 与部署；本地未重启或部署 3803。
Node 现有包模式产生 MODULE_TYPELESS_PACKAGE_JSON 警告，不影响本次 exit 0。
