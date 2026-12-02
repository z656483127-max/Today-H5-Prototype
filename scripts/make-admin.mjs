// Promote an account to admin (creating it first when it does not exist).
// Usage: node scripts/make-admin.mjs <username>
// A new account reads its password from stdin; an existing account needs no
// password and is just promoted. Prints JSON on success.
// Exit codes: 0 ok, 1 error, 2 usage.
import { normalizeUsername } from '../server/tomorrow/authn/config.js';
import { provisionAccount } from '../server/tomorrow/authn/index.js';
import { accountFor, ensureAdminSchema, updateAccountRole, withAuthDatabase } from '../server/tomorrow/authn/store.js';

const username = process.argv[2];
const account = normalizeUsername(username);

if (!account) {
  console.error('用法：node scripts/make-admin.mjs <username>（新建账号时从标准输入提供密码）');
  process.exitCode = 2;
} else {
  try {
    withAuthDatabase(process.env, (db) => ensureAdminSchema(db), { create: true });
    const existing = withAuthDatabase(process.env, (db) => accountFor(db, account), { readOnly: true });
    if (existing) {
      withAuthDatabase(process.env, (db) => updateAccountRole(db, existing.owner_id, 'admin'));
      console.log(JSON.stringify({ ownerId: existing.owner_id, username: account, role: 'admin', created: false }));
    } else if (process.stdin.isTTY) {
      console.error('用法：新建账号时从标准输入提供密码，运行 node scripts/make-admin.mjs <username>');
      process.exitCode = 2;
    } else {
      process.stdin.setEncoding('utf8');
      let input = '';
      for await (const chunk of process.stdin) {
        input += chunk;
        if (input.length > 1024) break;
      }
      const result = await provisionAccount({ username: account, password: input.replace(/\r?\n$/, '') });
      if (!result.ok) {
        console.error(result.code + ' ' + result.error);
        process.exitCode = 1;
      } else {
        withAuthDatabase(process.env, (db) => updateAccountRole(db, result.ownerId, 'admin'));
        console.log(JSON.stringify({ ownerId: result.ownerId, username: result.username, role: 'admin', created: true }));
      }
    }
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
