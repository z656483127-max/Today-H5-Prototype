# Issue 5 采集补刀交付 · 2026-12-04

分支 gpt/collect-types；实际起点 65ee0d3184d27c3c9fe5445850c1f3619613c5b5。
交付前多次 fetch，远端 master 仍是此提交，未见任务所提的后续 API commit；本批无 API 改动。

## 文件

- server/tomorrow/collect/index.js：L3 无副作用信封投影、实体归一及旁路开关。
- server/tomorrow/collect/collect.test.mjs：14 项专项，含六类契约反例和真实 journal 隔离集成。
- server/tomorrow/collect/README.md：接口、信任边界及未采用能力。
- package.json：挂载新增专项；archtest/fiveLayers.mjs：登记 collect/index 为 L3。
- 本报告与 collect-types-full-20261204.txt 原始全量输出。

## 三轮复审

1. 契约/底座：读取 COLLECT-MAP、events/record、events/identity、eventJournal、fourHashes；
   先红测（缺模块），再实现。未新建 hash、store、去重系统。
2. 链路/隔离：实体字典按 owner+source 精确匹配，依据限定 user_explicit/memory_fixed；
   冲突保留原文 unknown；无效时间不补现在，缺审计时间不伪造四哈希。
   真实子进程临时 SQLite 调用 recordEvent→eventJournal，三种类型各重放两次：
   最终三条记录，重复 ID 不增，四哈希与信封逐字段一致。
3. 异常/全局：NaN/undefined/Infinity/非普通对象/循环值不生成内容身份；
   非首版本或父内容不生成 recordInput，防止冒充现有记录入口已支持版本写入。
   全量对应最终实现重跑通过，零生产引用、冻结文件不改。

## 最终验证

- node --test server/tomorrow/collect/collect.test.mjs：14/14。
- node scripts/run-p5.cjs：2361/2361，exit 0。
- archtest fiveLayers.test + dependencies.test + p0.test：13/13。
- node server/tomorrow/archtest/fiveLayers.mjs --target 40：24/40，35/56，跨级不增。
- git diff --check 通过。
- 主仓 .data/store.json SHA256 前后均：
  5E8839C8CCFF09382B9771447FC6445D48A2B826EF5287E3CBF9EADE9EEBEA71。

## 真实完成范围及遗留

COLLECT_TYPES 默认关；关闭不读取 input。开启也只返回信封，未调用生产写入。
既有 Event 原样复用 journal 身份与哈希；Sample/Document 用类型前缀进入既有四哈希，
identityKeyOf/eventIdOf 负责身份，现有 journal 负责去重（专项已真实验证）。
新信封的 recordInput 是未来交接描述，非自动写入；原 record.js/schema 未改。
现有 eventJournal 不持久化本信封全部 type/payload/entityRefs，生产采用仍需后续明确接线，
本批不宣称生产采集链完成。实体字典由调用方提供，未建立自动实体发现或字典存储。
未知类型/缺审计时间仍可输出 unknown 信封，但无可写交接参数。
DSH 接续 review、13 条浏览器回归、合并部署。本批未启停生产或修改前端/聊天。
