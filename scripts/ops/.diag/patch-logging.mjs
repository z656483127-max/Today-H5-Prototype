// TEMP diagnostics only: surface swallowed authn/middleware errors (codes/messages, no bodies).
import { readFileSync, writeFileSync } from 'node:fs';
const edit = (file, pairs) => {
  let s = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  for (const [a, b, all] of pairs) {
    if (!s.includes(a)) throw new Error('pattern missing in ' + file + ': ' + a);
    s = all ? s.split(a).join(b) : s.replace(a, b);
  }
  writeFileSync(file, s);
};
edit('server/tomorrow/authn/index.js', [[
  '  } catch {\n    return unavailable();',
  "  } catch (e) {\n    console.error('[diag-authn]', new Error().stack.split('\\n')[1]?.trim(), e && e.code, e && e.errcode, e && e.errstr, e && e.message);\n    return unavailable();", true]]);
edit('middleware.js', [
  ["      if (sessionRes.status === 404) {", "      console.log('[diag-mw] ' + pathname + ' session=' + sessionRes.status);\n      if (sessionRes.status === 404) {"],
  ["    } catch {\n      console.log('[req] ' + JSON.stringify({ ts: new Date().toISOString(), id, method: request.method, path: pathname, sessionCheck: 'error' }));",
   "    } catch (e) {\n      console.log('[diag-mw] session fetch error ' + (e && e.message) + ' ' + (e && e.cause && (e.cause.code || e.cause.message)));\n      console.log('[req] ' + JSON.stringify({ ts: new Date().toISOString(), id, method: request.method, path: pathname, sessionCheck: 'error' }));"],
]);
edit('server/tomorrow/authn/index.js', [[
  '    const matches = await bcrypt.compare(password, row?.password_hash || DUMMY_HASH);',
  "    const __t0 = Date.now();\n    const matches = await bcrypt.compare(password, row?.password_hash || DUMMY_HASH);\n    console.log('[diag-time] bcrypt ' + (Date.now() - __t0));"]]);
edit('server/tomorrow/authn/store.js', [
  ["  const db = new DatabaseSync(filePath, { readOnly });", "  const __o = Date.now();\n  const db = new DatabaseSync(filePath, { readOnly });\n  const __od = Date.now() - __o; if (__od > 50) console.log('[diag-time] open ' + __od);"],
  ["    db.exec('COMMIT');", "    const __c = Date.now();\n    db.exec('COMMIT');\n    console.log('[diag-time] commit ' + (Date.now() - __c));"],
]);
edit('server/tomorrow/authn/http.js', [[
  "    withAuthDatabase(env, (db) => insertAuditLog(db, entry));",
  "    const __a = Date.now();\n    withAuthDatabase(env, (db) => insertAuditLog(db, entry));\n    console.log('[diag-time] audit ' + (Date.now() - __a));"]]);
console.log('diag logging patched');
