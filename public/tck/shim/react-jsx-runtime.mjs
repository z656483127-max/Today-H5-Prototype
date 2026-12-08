const m = globalThis.__TCK_HOST_DEPS__ && globalThis.__TCK_HOST_DEPS__["react/jsx-runtime"];
if (!m) throw new Error('[tck] host deps were not registered before a widget imported them.');
export default (m.default ?? m);
export const { jsx, jsxs, Fragment } = m;
