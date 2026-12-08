const m = globalThis.__TCK_HOST_DEPS__ && globalThis.__TCK_HOST_DEPS__["tck"];
if (!m) throw new Error('[tck] host deps were not registered before a widget imported them.');
export default (m.default ?? m);
export const { Action, defineManifest, defineSlots, useResolvedSlots, useTheme, useWidgetCtx, WidgetCtx, TCK_ABI_VERSION, TCK_MANIFEST_VERSION, ACTION_WHITELIST } = m;
