import path from 'node:path';

export const AUTHN_COOKIE = 'tomorrow_session';
export const SESSION_TTL_SECONDS = 24 * 60 * 60;

export function authnEnabled(env = process.env) {
  return env.TOMORROW_AUTHN_ENABLED === '1';
}

export function authnDbPath(env = process.env) {
  return env.TOMORROW_AUTHN_DB || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'authn.sqlite');
}

export function requestOrigin(request, env = process.env) {
  try {
    return new URL(env.TOMORROW_AUTHN_ORIGIN || request.url);
  } catch {
    return null;
  }
}

export function allowsLoopbackHttp(url, env = process.env) {
  return env.TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK === '1' && url?.protocol === 'http:'
    && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export function normalizeUsername(username) {
  if (typeof username !== 'string') return '';
  const normalized = username.trim().normalize('NFC').toLowerCase();
  return normalized && Buffer.byteLength(normalized) <= 128 && !/[\p{C}]/u.test(normalized) ? normalized : '';
}

export function validPassword(password) {
  if (typeof password !== 'string') return false;
  const length = Buffer.byteLength(password);
  return length >= 8 && length <= 72;
}
