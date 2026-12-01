import { provisionAccount } from './index.js';

// Accept the password through stdin so it does not appear in the process arguments.
const username = process.argv[2];
if (!username || process.stdin.isTTY) {
  console.error('用法：从标准输入提供密码，运行 node server/tomorrow/authn/provision.mjs <username>');
  process.exitCode = 2;
} else {
  process.stdin.setEncoding('utf8');
  let input = '';
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 1024) break;
  }
  const result = await provisionAccount({ username, password: input.replace(/\r?\n$/, '') });
  if (result.ok) console.log(JSON.stringify({ ownerId: result.ownerId, username: result.username }));
  else {
    console.error(result.code + ' ' + result.error);
    process.exitCode = 1;
  }
}
