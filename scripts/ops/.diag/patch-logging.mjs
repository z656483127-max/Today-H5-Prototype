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
console.log('diag logging patched');
