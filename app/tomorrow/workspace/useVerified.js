import { useEffect, useRef, useState } from 'react';
import { api } from './api';

function explain(e) {
  if (e.status === 403) return '当前账号无权执行此操作。';
  if (e.status === 409) return '状态已变化或正在处理，请刷新核对。' + e.message;
  if (e.status === 429) return '已达到配额或请求过于频繁，请稍后再试。' + e.message;
  if (e.code?.endsWith('.disabled')) return '此功能尚未开启。';
  return e.message || '读取失败，请重试。';
}

// A retry after a successful write must only repeat the read, never the command.
export function useVerified(path) {
  const [state, set] = useState({ busy: true });
  const active = useRef(null);
  const pending = useRef(null);
  async function run(command, verify) {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    set(old => ({ data: old.data, busy: true }));
    try {
      if (command) {
        const receipt = await command(signal);
        if (signal.aborted) return;
        pending.current = data => verify(data, receipt);
      }
      const data = await api(path, 'GET', undefined, signal);
      if (signal.aborted) return;
      set({ data, busy: true });
      const notice = await pending.current?.(data);
      if (signal.aborted) return;
      pending.current = null;
      set({ data, notice });
    } catch (e) {
      if (!signal.aborted) set(old => ({ data: old.data, disabled: e.code?.endsWith('.disabled'),
        error: (pending.current ? '提交后未能核实结果。' : '') + explain(e) }));
    } finally {
      if (active.current === controller) active.current = null;
    }
  }
  useEffect(() => {
    run();
    return () => {
      active.current?.abort();
      active.current = null;
      pending.current = null;
    };
  }, [path]);
  return { ...state, locked: !!state.busy || !!pending.current, run, retry: () => run() };
}
