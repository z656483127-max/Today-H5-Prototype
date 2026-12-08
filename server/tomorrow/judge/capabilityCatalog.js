// 判定层（L2）对基础能力层（L1）的相邻依赖入口。
// 能力编目/探针属于 L1（capabilities/registry），应用层（L4）不能跨级直连，
// 因此经判定层转出给读取模型（L3）使用；HTTP 入口只依赖应用服务。
export { listCapabilities, getCapability, probeAll } from '../capabilities/registry.js';
