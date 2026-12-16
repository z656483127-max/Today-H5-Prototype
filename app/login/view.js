const ACCOUNT_ASSETS = '<link rel="stylesheet" href="/authn.css"><script src="/authn.js"></script>';

const ERROR_MESSAGES = {
  'authn.factor_required': '请输入未使用的动态码或恢复码',
  'authn.invalid_credentials': '账号或密码错误',
  'authn.rate_limited': '登录尝试过多，请稍后重试',
  'authn.invalid_input': '请输入有效账号和密码',
  'authn.unavailable': '登录服务暂时不可用',
  'authn.account_suspended': '账号已被停用，请联系管理员',
};

function htmlText(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

// Only same-origin absolute paths are accepted as a post-login destination:
// it must start with '/' but must not start with '//' and must not contain '://'.
// Any backslash is also rejected: WHATWG URL parsing treats it as a slash,
// so '/\evil.com' would resolve to '//evil.com' (off-site).
export function validNext(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('://') || value.includes('\\')) return null;
  return value;
}

export function safeNext(value) {
  return validNext(value) ?? '/';
}

export function renderLoginPage({ unavailable = false, error = null, next = null } = {}) {
  const message = error && Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, error) ? ERROR_MESSAGES[error] : '';
  const safe = validNext(next);
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>登录 Tomorrow</title>
  ${ACCOUNT_ASSETS}
</head>
<body class="authn-login-page">
  <main class="authn-card">
    <h1>登录 Tomorrow</h1>
    ${unavailable ? '<p role="alert">登录服务暂不可用，请稍后刷新重试。</p>' : `
    <form id="auth-login" method="post" action="/api/tomorrow/authn/login">
      ${safe ? `<input type="hidden" name="next" value="${htmlText(safe)}">` : ''}
      <label>账号<input name="username" autocomplete="username" required></label>
      <label>密码<input name="password" type="password" autocomplete="current-password" required></label>
      <label>动态码或恢复码（已绑定时填写）<input name="mfaCode" type="password" maxlength="24" autocomplete="one-time-code"></label>
      <button type="submit">登录</button>
    </form>
    <p role="status" id="auth-status">${htmlText(message)}</p>`}
  </main>
</body>
</html>`;
}
