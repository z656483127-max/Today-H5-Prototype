// @tomorrow/tck 运行时（浏览器 ESM）。卡片 import 的符号，覆盖 38 个 Today 真包实际用到的全部 5 个：
// Action / defineManifest / defineSlots / useResolvedSlots / useTheme（其余 API 无证据，不实现）。
// 由宿主注册为单例（globalThis.__TCK_HOST_DEPS__.tck），卡片经 import map 拿到同一实例。
import React, { createContext, useContext, createElement } from 'react';
import { normalizeManifest, TCK_ABI_VERSION, TCK_MANIFEST_VERSION } from './manifest.mjs';

export { TCK_ABI_VERSION, TCK_MANIFEST_VERSION };
export const ACTION_WHITELIST = Object.freeze(['chat.composer.fill', 'web.open', 'connector.navigate']);

const DEFAULT_CTX = Object.freeze({ theme: 'light', slotOverrides: {}, dispatchAction() {} });
export const WidgetCtx = createContext(DEFAULT_CTX);
export function useWidgetCtx() { return useContext(WidgetCtx) || DEFAULT_CTX; }

export function defineManifest(definition) { return normalizeManifest(definition); }
export function defineSlots(slots) { return slots; }

/** 真包用法：const { actions, updatedAt } = useResolvedSlots(slots)。宿主覆盖值优先，否则取 defaultValue。 */
export function useResolvedSlots(slots) {
  const ctx = useWidgetCtx();
  const o = ctx.slotOverrides || {};
  const out = {};
  for (const k of Object.keys(slots || {})) {
    out[k] = Object.prototype.hasOwnProperty.call(o, k) ? o[k] : (slots[k] && 'defaultValue' in slots[k] ? slots[k].defaultValue : null);
  }
  return out;
}

export function useTheme() { return useWidgetCtx().theme === 'dark' ? 'dark' : 'light'; }

/** 动作只上报给宿主，不在卡内执行；白名单外动作渲染为禁用按钮。 */
export function Action({ action, payload, id, label, children, className, style, disabled, variant, color, ...rest }) {
  const ctx = useWidgetCtx();
  const allowed = ACTION_WHITELIST.includes(action);
  return createElement('button', {
    type: 'button', className, style, 'data-action-id': id, 'data-action': action,
    'aria-label': rest['aria-label'], title: rest.title,
    disabled: disabled || !allowed,
    onClick(e) { e.preventDefault(); e.stopPropagation(); if (allowed) ctx.dispatchAction({ id: id ?? null, action, payload: payload ?? {} }); },
  }, children ?? label);
}

export default { Action, defineManifest, defineSlots, useResolvedSlots, useTheme, useWidgetCtx, WidgetCtx, TCK_ABI_VERSION, TCK_MANIFEST_VERSION };
void React;
