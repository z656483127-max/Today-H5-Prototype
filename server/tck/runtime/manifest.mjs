// TCK manifest 规范化（纯函数、无依赖）：运行时 defineManifest 与服务端打包器共用同一份逻辑。
// 口径来自 38 个真包实测：feed 卡 layout 只允许 auto-height；sizes 固定 fill-auto；abi v1。
export const TCK_ABI_VERSION = 'v1';
export const TCK_MANIFEST_VERSION = 3;
export const TCKB_FORMAT = 2;

export function normalizeManifest(definition) {
  if (!definition || typeof definition !== 'object') throw new Error('defineManifest: definition required');
  const type = definition.type ?? definition.cardType;
  if (!type) throw new Error('defineManifest: type is required');
  if (type === 'feed') {
    if (definition.layout !== undefined && definition.layout !== 'auto-height') throw new Error('defineManifest: feed manifests support only auto-height layout');
    const out = {
      manifestVersion: definition.slots != null ? 3 : 2,
      type: 'feed', id: definition.id, name: definition.name, version: definition.version ?? '0.1.0',
      schemaVersion: 1, sizes: ['fill-auto'], defaultSize: 'fill-auto', engines: { abi: TCK_ABI_VERSION },
    };
    if (definition.locale != null) out.locale = definition.locale;
    if (definition.summary != null) out.summary = definition.summary;
    if (definition.slots != null) out.slots = definition.slots;
    return out;
  }
  return { ...definition, manifestVersion: TCK_MANIFEST_VERSION, type, engines: { abi: TCK_ABI_VERSION } };
}
