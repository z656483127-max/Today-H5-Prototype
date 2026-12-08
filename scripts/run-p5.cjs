// Inventory and test contents are independently versioned. No automatic baseline acceptance.
const {spawnSync}=require('node:child_process');
const {verify,environment}=require('./p5-integrity.cjs');
try{const expected=require('./p5-manifest.json');verify(expected);
if(process.argv.includes('--check')){console.log('p5 inventory verified: '+Object.keys(expected.files).length+' files / '+expected.cases+' cases');}
else{const result=spawnSync(process.execPath,['--test','--test-reporter=tap',...Object.keys(expected.files)],{cwd:require('node:path').resolve(__dirname,'..'),env:environment(),encoding:'utf8',maxBuffer:64*1024*1024});process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');const count=Number(result.stdout?.match(/^# tests (\d+)$/m)?.[1]);if(!Number.isSafeInteger(expected.cases)||expected.cases<1)throw Error('invalid case anchor');const passN=Number(result.stdout?.match(/^# pass (\d+)$/m)?.[1]);const skipN=Number(result.stdout?.match(/^# skipped (\d+)$/m)?.[1]);const failN=Number(result.stdout?.match(/^# fail (\d+)$/m)?.[1]);const todoN=Number(result.stdout?.match(/^# todo (\d+)$/m)?.[1]);// 平台固有 skip（如 Windows 上 POSIX-only chmod 用例）不阻塞门禁：pass+skip 必须覆盖全部用例，fail/todo 为 0
// manifest.cases 记录的是通过数；平台固有 skip（Windows 上 POSIX-only 用例）不算失败
if(!Number.isSafeInteger(passN)||passN!==expected.cases||failN!==0||todoN!==0)throw Error('p5 incomplete/failed cases (pass='+passN+' skip='+skipN+' fail='+failN+' todo='+todoN+' cases='+expected.cases+')');if(count!==expected.cases+skipN)throw Error('p5 case count mismatch: '+count+' != '+expected.cases+'+'+skipN);process.exitCode=result.status??1;if(result.error)throw result.error;}
}catch(error){console.error(error.message);process.exitCode=1;}
