// StorePort 门面：默认 SQLite（node:sqlite），可用 STORE_BACKEND=json 回退 JSON。
// EVIDENCE: A —— 两种后端输出字段一致（见 /api/diag/store-parity）
import { jsonStore } from './json.js';
import { sqliteStore, sqliteAvailable } from './sqlite.js';

const backend = process.env.STORE_BACKEND === 'json' ? 'json' : (sqliteAvailable() ? 'sqlite' : 'json');
export const storeBackend = backend;
export const store = backend === 'sqlite' ? sqliteStore : jsonStore;
export { jsonStore, sqliteStore, sqliteAvailable };
