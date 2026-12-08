// StorePort 门面：默认 SQLite（node:sqlite），可用 STORE_BACKEND=json 回退 JSON。
// EVIDENCE: A —— 两种后端输出字段一致（见 /api/diag/store-parity）
// 接口预留（cc 指派 ①）：存储后端 provider 契约见 ./provider.js —— 默认只注册 sqlite/json；
// STORE_BACKEND=webdav|s3 是预留扩展位：未注入实现时返回显式"未实现"错误，不静默回落。
import { jsonStore } from './json.js';
import { sqliteStore, sqliteAvailable } from './sqlite.js';
import { createUnimplementedStore, registerStoreProvider, registeredStoreProvider, validateStoreProvider, listRegisteredStoreProviders, RESERVED_STORE_BACKENDS, storeUnimplementedError } from './provider.js';

export { jsonStore, sqliteStore, sqliteAvailable };
export { registerStoreProvider, registeredStoreProvider, validateStoreProvider, listRegisteredStoreProviders, RESERVED_STORE_BACKENDS, storeUnimplementedError };

// 后端解析（纯函数，可注入 env 测试）：
//   unset          → sqlite 可用则 sqlite，否则 json（历史口径不变）
//   'sqlite'/'json' → 对应后端；显式 sqlite 但运行时不支持 → json（兼容旧口径）
//   webdav/s3/其它 → 保留扩展位名称，交给 provider 注册表；未注入 → 显式未实现（不再静默回落）
export function resolveStoreBackend(env = process.env) {
  const requested = String(env.STORE_BACKEND || '').trim().toLowerCase();
  if (!requested) return sqliteAvailable() ? 'sqlite' : 'json';
  if (requested === 'json') return 'json';
  if (requested === 'sqlite') return sqliteAvailable() ? 'sqlite' : 'json';
  return requested;
}

export function resolveStore(backend = resolveStoreBackend()) {
  if (backend === 'sqlite') return sqliteStore;
  if (backend === 'json') return jsonStore;
  const injected = registeredStoreProvider(backend);
  return injected || createUnimplementedStore(backend);
}

export const storeBackend = resolveStoreBackend();
export const store = resolveStore(storeBackend);
