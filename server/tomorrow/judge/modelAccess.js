// 判定层（L2）对模型基础能力（lib/llm，L1）的相邻依赖入口。
// 读取模型（L3）经本模块取得模型调用能力；应用层（L4）与 HTTP 入口不得直连 L1。
export { complete, hasKey } from '../../../lib/llm.js';
