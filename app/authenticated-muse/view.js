const MUSE_STORAGE_KEYS = ['tomorrow.v1', 'tm-layout-adopted', 'tm-brief-len'];
const ACCOUNT_ASSETS = '<link rel="stylesheet" href="/authn.css"><script src="/authn.js"></script>';

function replaceOnce(source, marker, replacement) {
  const index = source.indexOf(marker);
  if (index < 0 || source.indexOf(marker, index + marker.length) !== -1) {
    throw new Error('Unexpected Muse authentication marker: ' + marker);
  }
  return source.slice(0, index) + replacement + source.slice(index + marker.length);
}

function htmlText(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);
}

function accountControls(username) {
  return `<section class="subpage" id="page-account-security" hidden aria-label="账号与安全">
  <div class="backbar">
    <button class="back-btn" type="button" data-sub-back aria-label="返回"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m15 6-6 6 6 6"/></svg></button>
    <span class="title">账号与安全</span>
  </div>
  <div class="sp-body">
  <div class="card authn-card">
  <p id="auth-username">当前账号：${htmlText(username)}</p>
  <details>
    <summary>修改密码</summary>
    <form id="auth-password" method="post" action="/api/tomorrow/authn/password">
      <label>当前密码<input name="currentPassword" type="password" autocomplete="current-password" required></label>
      <label>新密码<input name="newPassword" type="password" autocomplete="new-password" minlength="8" required></label>
      <button class="btn btn-primary" type="submit">保存新密码</button>
    </form>
  </details>
  <button class="btn btn-quiet" id="auth-logout" type="button">退出登录</button>
  <p role="status" id="auth-status"></p>
  </div>
  </div>
</section>`;
}

export function renderLogin(unavailable = false) {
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
      <label>账号<input name="username" autocomplete="username" required></label>
      <label>密码<input name="password" type="password" autocomplete="current-password" required></label>
      <button type="submit">登录</button>
    </form>
    <p role="status" id="auth-status"></p>`}
  </main>
</body>
</html>`;
}

export function renderAuthenticatedMuse(source, { ownerId, username }) {
  if (typeof ownerId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(ownerId) || typeof username !== 'string') {
    throw new Error('Invalid Muse identity');
  }

  const storagePrefix = 'tomorrow.owner.' + ownerId + '.';
  let muse = source.replace(/\r\n/g, '\n');
  muse = replaceOnce(muse, '<html lang="zh-CN" data-tab="chat">', '<html lang="zh-CN" data-tab="chat" data-auth-owner="' + ownerId + '">');
  const head = '<head>\n<meta charset="utf-8">';
  muse = replaceOnce(muse, head, head + '\n' + ACCOUNT_ASSETS);
  for (const key of MUSE_STORAGE_KEYS) {
    // These are the only three persisted keys in the standalone Muse document.
    muse = muse.replaceAll('"' + key + '"', '"' + storagePrefix + key + '"')
      .replaceAll("'" + key + "'", "'" + storagePrefix + key + "'");
  }
  const tokenStart = '  function apiSessionToken(){\n';
  const tokenEnd = '\n  function apiSessionHeader(token, method, path){';
  const start = muse.indexOf(tokenStart);
  const end = muse.indexOf(tokenEnd);
  if (start < 0 || end < start) throw new Error('Unexpected Muse session functions');
  muse = replaceOnce(muse, muse.slice(start, end), '  function apiSessionToken(){ return Promise.resolve(null); }');
  const baseStart = '    base: function(){\n';
  const baseEnd = '\n    get: function(path){';
  const base = muse.indexOf(baseStart);
  const get = muse.indexOf(baseEnd);
  if (base < 0 || get < base) throw new Error('Unexpected Muse API functions');
  muse = replaceOnce(muse, muse.slice(base, get), '    base: function(){ return ""; },');
  const settingsRows = muse.match(/<button\b(?=[^>]*\bid=["']briefGen["'])[^>]*>/g) || [];
  if (settingsRows.length !== 1) throw new Error('Expected one briefGen settings button');
  const settingsRow = settingsRows[0];
  const accountRow = `      <button class="mine-row" type="button" data-sub="account-security" aria-controls="page-account-security">
        <span class="t">账号与安全<span class="sub">修改密码、退出登录</span></span>
        <svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>
      </button>`;
  muse = replaceOnce(muse, settingsRow, accountRow + '\n' + settingsRow);
  const subpageAnchor = '<section class="subpage" id="page-insight" hidden aria-label="照见">';
  muse = replaceOnce(muse, subpageAnchor, accountControls(username) + '\n' + subpageAnchor);
  const notifyTags = muse.match(/<div\b(?=[^>]*\bid=["']notifyCard["'])[^>]*>/g) || [];
  if (notifyTags.length !== 1) throw new Error('Expected one notifyCard');
  muse = replaceOnce(muse, notifyTags[0], notifyTags[0].replace(/>$/, ' hidden style="display:none">'));
  muse = replaceOnce(muse, '<form class="api-form" id="apiBaseForm">', '<form class="api-form" id="apiBaseForm" hidden style="display:none">');
  muse = replaceOnce(muse, '    voiceWsEnsure(); /* 全双工桥：连上走 WS 实时，连不上回落 HTTP 一轮（无感） */',
    '    /* 账号模式的语音使用已认证的 HTTP 接口。 */');
  return muse;
}
