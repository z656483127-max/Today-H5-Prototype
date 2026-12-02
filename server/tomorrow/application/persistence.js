// 应用层持久化门面（L4）：HTTP 入口不得直连存储端口（server/store）与属主存储访问器
// （authn/ownerStore），统一经本门面取得；有领域语义的端点应逐步下沉为独立应用服务。
export { store, storeBackend, jsonStore, sqliteStore, sqliteAvailable } from '../../store/index.js';
export { storeForOwner, ownedOperationId } from '../authn/ownerStore.js';
