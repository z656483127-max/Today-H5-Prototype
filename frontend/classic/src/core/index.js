/*
 * 经典版轻量前端 core（Sprint 1，B2）。
 *
 * 这一层只做「壳」的事：能力清单、请求封装、错误/超时、遥测、模块注册与挂载。
 * 业务口径与排序/分组/计数一律由后端读模型负责；旧脚本在迁移期继续存在，二者只通过
 * window.TM 这一个公开命名空间衔接，不往旧全局对象里继续加字段。
 */

const MANIFEST_PATH = '/api/tomorrow/ui-manifest';
const TOAST_CSS = [
  '#tm-toast-wrap{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:9999;display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none;width:min(92vw,420px)}',
  '.tm-toast{background:#1f2937;color:#fff;border-radius:12px;padding:10px 14px;font-size:13px;line-height:1.45;box-shadow:0 6px 22px rgba(0,0,0,.22);opacity:0;transform:translateY(6px);transition:opacity .16s ease,transform .16s ease;max-width:100%;word-break:break-word}',
  '.tm-toast.show{opacity:1;transform:translateY(0)}',
  '.tm-toast.err{background:#8f2d2d}',
].join('\n');

function isSessionEndpoint(input, init) {
  const raw = typeof input === 'string' ? input : (input && input.url) || '';
  const method = String((init && init.method) || 'GET').toUpperCase();
  return method === 'POST' && /\/api\/tomorrow\/session(?:\?|#|$)/.test(raw);
}

function friendlyMessage(error, fallback) {
  if (!error) return fallback;
  if (error.name === 'AbortError') return '请求超时，请稍后再试';
  if (error.code === 'voice.invalid_audio') return error.message || '没听到说话声，请靠近麦克风再说一次';
  return error.message || fallback;
}

export function createTM(env = {}) {
  const win = env.window || (typeof window !== 'undefined' ? window : null);
  const doc = env.document || (win && win.document) || null;
  if (!win) throw new Error('TM core requires a window');
  const nativeFetch = (env.fetch || win.fetch).bind(win);

  const state = {
    version: 'classic-core-1',
    ready: false,
    manifest: null,
    manifestError: null,
  };
  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });

  // Device-local daily counters only. Do not persist the diagnostic entries themselves.
  const counterKey = 'tm.runtime.day.v1';
  function counters(field) {
    const day = new Date().toISOString().slice(0,10);
    const safe = { day, errors:0, requests:0, slow:0 };
    try {
      const old = JSON.parse(win.localStorage.getItem(counterKey) || 'null');
      for (const name of ['errors','requests','slow']) {
        if (old?.day === day && Number.isSafeInteger(old[name]) && old[name]>=0) safe[name]=old[name];
      }
      if (field) {
        if (field === 'slow') safe.requests++;
        safe[field]++;
        win.localStorage.setItem(counterKey,JSON.stringify(safe));
      }
    } catch { /* restricted storage */ }
    return safe;
  }
  if (win.PerformanceObserver?.supportedEntryTypes?.includes('resource')) {
    new win.PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (entry.name.startsWith(win.location.origin + '/api/')) counters(entry.duration>=3000?'slow':'requests');
      }
    }).observe({type:'resource',buffered:true});
  }
  const telemetry = {
    daily: () => counters(),
    clearDaily() { try { win.localStorage.removeItem(counterKey); } catch {} },
    errors: [],
    requests: [],
    recordError(error, extra) {
      counters('errors');
      const entry = {
        at: Date.now(),
        name: error && error.name ? String(error.name) : 'Error',
        message: error && error.message ? String(error.message).slice(0, 300) : String(error || '').slice(0, 300),
        status: error && error.status ? Number(error.status) : null,
        url: extra && extra.url ? String(extra.url).slice(0, 300) : '',
      };
      this.errors.push(entry);
      if (this.errors.length > 50) this.errors.shift();
      return entry;
    },
    snapshot() {
      return {
        errors: this.errors.slice(),
        requests: this.requests.slice(),
        manifestError: state.manifestError ? String(state.manifestError.message || state.manifestError) : null,
      };
    },
  };

  function recordRequest(entry) {
    telemetry.requests.push(entry);
    if (telemetry.requests.length > 80) telemetry.requests.shift();
  }

  /*
   * 认证模式下 /api/tomorrow/session（demo 会话端点）是故意禁用的。旧脚本里散落着
   * 若干直接 POST 该端点的调用，每次冷启动都产生一条 403 控制台噪音；服务端行为已是
   * 403 demo.session_disabled，这里在拿到 ui-manifest.authn=true 后直接返回同形状的
   * 本地 Response，不发网络请求、不改旧调用方对“无 token → 回落 cookie”的处理。
   * 迁移期兼容层：旧脚本删完后一并移除。
   */
  let bootstrapSession;
  function installFetchShim() {
    win.fetch = function tmFetch(input, init) {
      if (isSessionEndpoint(input, init)) {
        return ready.then(() => {
          if (state.manifest && state.manifest.authn === true) {
            return new Response(JSON.stringify({
              object: 'error',
              code: 'demo.session_disabled',
              message: '演示会话未启用',
            }), {
              status: 403,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (bootstrapSession && new URL(typeof input === 'string' ? input : input.url, win.location.href).origin === win.location.origin) {
            return bootstrapSession.clone();
          }
          return nativeFetch(input, init);
        });
      }
      const result = nativeFetch(input, init);
      const method = String(init?.method || input?.method || 'GET').toUpperCase();
      if (!['GET','HEAD','OPTIONS'].includes(method)) {
        const url = new URL(typeof input === 'string' ? input : input.url || input, win.location.href);
        if (url.origin === win.location.origin && /^\/api\/tomorrow\/(tasks|memory|extract|events|routines|notifications|habits|goals|projects)(\/|$)/.test(url.pathname)) {
          return result.then(res => {
            if (res.ok) win.TomorrowAPI?.invalidate?.();
            return res;
          });
        }
      }
      return result;
    };
  }

  async function loadManifest() {
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 8000);
    try {
      const headers = { 'X-Requested-With': 'fetch' };
      const navigation = win.performance?.getEntriesByType?.('navigation')?.[0];
      if (navigation?.serverTiming?.some(t => t.name === 'tm-demo')) {
        const session = await nativeFetch('/api/tomorrow/session', {
          method: 'POST', cache: 'no-store', headers: { ...headers }, signal: ctrl.signal,
        });
        if (session.ok) {
          const { token } = await session.clone().json();
          if (token) {
            headers['x-p5-session'] = token;
            bootstrapSession = session;
            setTimeout(() => { bootstrapSession = null; }, 5000);
          }
        }
      }
      const res = await nativeFetch(MANIFEST_PATH, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers, signal: ctrl.signal,
      });
      if (!res || !res.ok) {
        const err = new Error('ui-manifest ' + (res ? res.status : 'network'));
        err.status = res ? res.status : 0;
        throw err;
      }
      const data = await res.json();
      if (!data || data.object !== 'ui-manifest' || !data.features) {
        throw new Error('ui-manifest shape invalid');
      }
      state.manifest = data;
      state.manifestError = null;
    } catch (error) {
      state.manifestError = error;
      telemetry.recordError(error, { url: MANIFEST_PATH });
    } finally {
      clearTimeout(timeout);
    }
  }

  function manifestModules() {
    return state.manifest && Array.isArray(state.manifest.modules) ? state.manifest.modules : [];
  }

  function has(name) {
    if (!state.manifest || !state.manifest.features) return false;
    return state.manifest.features[name] === true;
  }

  // 模块是否由本次清单启用；清单尚未回来时先让路给模块（避免旧逻辑抢跑），
  // 清单失败时返回 false → 旧逻辑兜底，保证页面仍可用。
  function hasModule(id) {
    const mod = modules.get(id);
    if (!mod) return false;
    if (state.manifestError) return false;
    if (!state.ready) return true;
    const manifestId = mod.manifestModule || id;
    const listed = manifestModules().find((m) => m && m.id === manifestId);
    if (listed && listed.enabled === false) return false;
    if (mod.capability && state.manifest) return has(mod.capability);
    return true;
  }

  let toastWrap = null;
  function ensureToastWrap() {
    if (toastWrap && toastWrap.isConnected) return toastWrap;
    if (!doc) return null;
    if (!doc.getElementById('tm-toast-style')) {
      const style = doc.createElement('style');
      style.id = 'tm-toast-style';
      style.textContent = TOAST_CSS;
      (doc.head || doc.documentElement).appendChild(style);
    }
    toastWrap = doc.getElementById('tm-toast-wrap');
    if (!toastWrap) {
      toastWrap = doc.createElement('div');
      toastWrap.id = 'tm-toast-wrap';
      toastWrap.setAttribute('aria-live', 'polite');
      (doc.body || doc.documentElement).appendChild(toastWrap);
    }
    return toastWrap;
  }

  function toast(message, options = {}) {
    const text = String(message == null ? '' : message).trim();
    if (!text) return;
    const wrap = ensureToastWrap();
    if (!wrap) return;
    const node = doc.createElement('div');
    node.className = 'tm-toast' + (options.kind === 'error' ? ' err' : '');
    node.setAttribute('role', options.kind === 'error' ? 'alert' : 'status');
    node.textContent = text;
    wrap.appendChild(node);
    requestAnimationFrame(() => node.classList.add('show'));
    setTimeout(() => {
      node.classList.remove('show');
      setTimeout(() => { if (node.parentNode) node.parentNode.removeChild(node); }, 220);
    }, Number(options.duration) > 0 ? Number(options.duration) : 2800);
  }

  function buildUrl(path) {
    const raw = String(path || '');
    if (/^https?:\/\//i.test(raw) || raw.startsWith('/api/')) return raw;
    return '/api/tomorrow/' + raw.replace(/^\/+/, '');
  }

  class TMApiError extends Error {
    constructor(status, code, message, body) {
      super(message || ('请求失败（' + status + '）'));
      this.name = 'TMApiError';
      this.status = status || 0;
      this.code = code || '';
      this.body = body;
    }
  }

  async function request(method, path, options = {}) {
    const url = buildUrl(path);
    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15000;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    const started = Date.now();
    const headers = { 'X-Requested-With': 'fetch', ...(options.headers || {}) };
    const init = {
      method: String(method || 'GET').toUpperCase(),
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      signal: controller.signal,
    };
    if (options.body !== undefined) {
      if (typeof options.body === 'string' || (typeof FormData !== 'undefined' && options.body instanceof FormData)) {
        init.body = options.body;
      } else {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(options.body);
      }
    }
    try {
      if (url.startsWith('/api/') && win.__tmSessionToken) {
        const token = await win.__tmSessionToken();
        if (token) headers['x-p5-session'] = token;
      }
      const res = await nativeFetch(url, init);
      if (res.ok && !['GET','HEAD'].includes(init.method)) win.TomorrowAPI?.invalidate?.();
      const contentType = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
      let data = null;
      if (contentType.includes('json')) data = await res.json().catch(() => null);
      else data = await res.text().catch(() => '');
      recordRequest({ at: Date.now(), method: init.method, url, status: res.status, ms: Date.now() - started });
      if (res.status === 401) {
        // 与旧壳保持一致：未登录/会话失效回登录页。保留 next，登录后回原页面。
        if (env.redirectOn401 !== false && win.location && typeof win.location.assign === 'function') {
          const next = (win.location.pathname || '/tomorrow.html') + (win.location.search || '');
          win.location.assign('/login?next=' + encodeURIComponent(next));
        }
        throw new TMApiError(401, 'authn.unauthorized', '登录已过期，请重新登录', data);
      }
      if (!res.ok) {
        const code = data && (data.code || data.error) || '';
        const message = data && (data.message || data.error) || ('请求失败（' + res.status + '）');
        throw new TMApiError(res.status, code, message, data);
      }
      return data;
    } catch (error) {
      const isAbort = error && error.name === 'AbortError';
      if (isAbort) {
        const timeoutError = new Error(timedOut ? '请求超时，请稍后再试' : '请求已取消');
        timeoutError.name = 'AbortError';
        timeoutError.code = 'tm.timeout';
        telemetry.recordError(timeoutError, { url });
        recordRequest({ at: Date.now(), method: init.method, url, status: 0, ms: Date.now() - started, aborted: true });
        throw timeoutError;
      }
      if (error instanceof TMApiError) {
        telemetry.recordError(error, { url });
        throw error;
      }
      const netError = new Error('连不上服务，请检查网络后重试');
      netError.name = 'TMNetworkError';
      netError.cause = error;
      telemetry.recordError(netError, { url });
      recordRequest({ at: Date.now(), method: init.method, url, status: 0, ms: Date.now() - started });
      throw netError;
    } finally {
      clearTimeout(timer);
    }
  }

  const modules = new Map();

  function registerModule(id, definition) {
    if (!id || !definition) return;
    modules.set(id, { ...definition, id, mounted: false, mounting: false });
  }

  function moduleContext(mod) {
    return { TM, api: api, toast, telemetry, moduleId: mod.id, state };
  }

  async function mountModule(id) {
    const mod = modules.get(id);
    if (!mod || mod.mounted || mod.mounting) return;
    if (!hasModule(id)) return;
    mod.mounting = true;
    try {
      await mod.mount(moduleContext(mod));
      mod.mounted = true;
    } catch (error) {
      telemetry.recordError(error, { url: 'module:' + id });
    } finally {
      mod.mounting = false;
    }
  }

  function refresh(id) {
    const mod = modules.get(id);
    if (!mod) return;
    if (!state.ready) {
      ready.then(() => { if (hasModule(id)) refresh(id); });
      return;
    }
    if (!hasModule(id)) return;
    if (mod.mounted) {
      try {
        const out = mod.refresh ? mod.refresh(moduleContext(mod)) : null;
        if (out && typeof out.catch === 'function') {
          out.catch((error) => telemetry.recordError(error, { url: 'module:' + id }));
        }
      } catch (error) {
        telemetry.recordError(error, { url: 'module:' + id });
      }
    } else {
      mountModule(id);
    }
  }

  function whenDomReady(fn) {
    if (!doc || doc.readyState !== 'loading') { fn(); return; }
    doc.addEventListener('DOMContentLoaded', fn, { once: true });
  }

  async function boot() {
    if (boot._started) return ready;
    boot._started = true;
    installFetchShim();
    try {
      await loadManifest();
    } catch (error) {
      // loadManifest 已自行记录；这里保证 ready 一定 resolve，页面不会卡在加载中。
    }
    state.ready = true;
    resolveReady();
    whenDomReady(() => {
      for (const [id] of modules) {
        if (hasModule(id)) mountModule(id);
      }
    });
    return ready;
  }

  const api = {
    request,
    get(path, options) { return request('GET', path, options); },
    post(path, body, options) { return request('POST', path, { ...(options || {}), body }); },
    del(path, options) { return request('DELETE', path, options); },
    url: buildUrl,
    ApiError: TMApiError,
    friendlyMessage,
  };

  const TM = {
    version: state.version,
    ready,
    state,
    api,
    toast,
    telemetry,
    registerModule,
    mountModule,
    refresh,
    boot,
    has,
    hasModule,
    isReady() { return state.ready; },
    manifest() { return state.manifest; },
  };

  if (doc) {
    win.addEventListener('error', (event) => {
      telemetry.recordError(event.error || new Error(event.message || 'window error'), {
        url: event.filename || '',
      });
    });
    win.addEventListener('unhandledrejection', (event) => {
      telemetry.recordError(event.reason || new Error('unhandledrejection'));
    });
  }

  return TM;
}
