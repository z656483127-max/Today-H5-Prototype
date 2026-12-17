// 判定层（L2）对模型基础能力（lib/llm，L1）的相邻依赖入口。
// 读取模型（L3）经本模块取得模型调用能力；应用层（L4）与 HTTP 入口不得直连 L1。
// circuitStatus：只读熔断状态（语义影子判断在熔断非 closed 时不外呼，半开探针名额留给主回复）。
export { complete, hasKey, circuitStatus } from '../../../lib/llm.js';
