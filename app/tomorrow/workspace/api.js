import { useEffect, useState } from 'react';

export async function api(path, method = 'GET', body, signal) {
  const response = await fetch('/api/tomorrow/' + path, {
    method, signal, cache: 'no-store', credentials: 'same-origin',
    headers: { 'X-Requested-With': 'fetch', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: JSON.stringify(body),
  });
  if (response.status === 401) {
    location.assign('/user-login.html?next=' + encodeURIComponent(location.pathname + location.search));
    throw Error('请重新登录');
  }
  if (path === 'export' && response.ok) {
    const name = response.headers.get('Content-Disposition')?.match(/tomorrow-my-data-\d{4}-\d{2}-\d{2}\.json/)?.[0];
    if (!name || !response.headers.get('Content-Type')?.startsWith('application/json')) throw Error('导出格式异常，请重试');
    const blob = await response.blob();
    if (!blob.size) throw Error('导出文件为空，请重试');
    return { name, blob };
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw Object.assign(
    Error(result?.message || '请求失败，请稍后重试（' + response.status + '）'), { status: response.status, code: result?.code });
  return result;
}

export function useResource(path) {
  const [revision, refresh] = useState(0);
  const [result, set] = useState({});
  useEffect(() => {
    const controller = new AbortController();
    const update = value => {
      if (!controller.signal.aborted) set({ path, revision, ...value });
    };
    api(path, 'GET', undefined, controller.signal).then(data => update({ data }), err => update({ error: err.message }));
    return () => controller.abort();
  }, [path, revision]);
  return {
    ...(result.path === path && result.revision === revision ? result : {}),
    reload: () => refresh(v => v + 1),
  };
}
