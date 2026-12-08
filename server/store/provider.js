// 存储后端 provider 接口（预留，cc 指派 ①）：
// 现状：STORE_BACKEND 双轨（sqlite/json）。本模块定义 provider 契约与扩展位注册表——
//   默认只注册 sqlite/json；webdav|s3 是预留扩展位，未注入实现时一律返回显式"未实现"错误，
//   绝不静默回落（fail-closed）。
//
// provider 契约形状（get/set/scan）：
//   provider.kind                     → 后端名（'sqlite' | 'json' | 'webdav' | 's3' | 自定义名）
//   provider.get(key)                 → { ok:true, value } | { ok:false, code, message }
//   provider.set(key, value)          → { ok:true } | { ok:false, code, message }
//   provider.scan({ prefix, limit })  → { ok:true, rows:[{key,value}] } | { ok:false, code, message }
// 注入：registerStoreProvider(name, impl) —— 三方法缺一即拒绝注册（显式 TypeError，不静默）。
// 注：注入的 provider 由 server/store/index.js 在解析后端时原样作为 store 出口（get/set/scan 即门面）；
//   领域面（batches/briefs/preferences…）的映射由未来 provider 适配器自行承担。

export const RESERVED_STORE_BACKENDS = Object.freeze(['webdav', 's3']);

export const STORE_PROVIDER_METHODS = Object.freeze(['get', 'set', 'scan']);

export function storeUnimplementedError(backend) {
  return {
    ok: false,
    code: 'store.unimplemented',
    message: '存储后端 ' + String(backend || '?') + ' 未实现（预留扩展位）：请通过 registerStoreProvider 注入实现，或改用默认的 sqlite/json',
  };
}

const providers = new Map();

export function validateStoreProvider(impl) {
  if (!impl || typeof impl !== 'object') return { ok: false, error: 'provider 必须是对象（get/set/scan 三方法）' };
  for (const method of STORE_PROVIDER_METHODS) {
    if (typeof impl[method] !== 'function') return { ok: false, error: 'provider 缺方法 ' + method };
  }
  return { ok: true };
}

export function registerStoreProvider(name, impl) {
  const check = validateStoreProvider(impl);
  if (!check.ok) throw new TypeError('registerStoreProvider(' + String(name) + '): ' + check.error);
  providers.set(name, impl);
}

export function registeredStoreProvider(name) {
  return providers.get(name) || null;
}

export function listRegisteredStoreProviders() {
  return [...providers.keys()];
}

// 未实现占位 store：任意方法调用（含 get/set/scan 与领域方法）都返回显式"未实现"错误，
// 不抛 TypeError、不返回 undefined、不静默落到 sqlite/json。
// 属性探测：store.backend → 后端名；store.unimplemented → true；非 thenable（防 await 悬挂）。
export function createUnimplementedStore(backend) {
  const fail = () => storeUnimplementedError(backend);
  return new Proxy(fail, {
    get(_target, prop) {
      if (prop === 'backend') return backend;
      if (prop === 'unimplemented') return true;
      if (prop === 'then' || prop === 'catch' || prop === 'finally') return undefined;
      if (typeof prop === 'symbol') return undefined;
      return createUnimplementedStore(backend); // 深层链：store.batches.list() 也落在同一错误
    },
    apply() {
      return storeUnimplementedError(backend);
    },
  });
}
