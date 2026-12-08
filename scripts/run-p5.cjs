// Inventory and test contents are independently versioned. No automatic baseline acceptance.
const {spawnSync}=require('node:child_process');
const {verify,environment}=require('./p5-integrity.cjs');
try{const expected=require('./p5-manifest.json');verify(expected);
if(process.argv.includes('--check')){console.log('p5 inventory verified: '+Object.keys(expected.files).length+' files / '+expected.cases+' cases');}
else{const result=spawnSync(process.execPath,['--test','--test-reporter=tap',...Object.keys(expected.files)],{cwd:require('node:path').resolve(__dirname,'..'),env:environment(),encoding:'utf8',maxBuffer:64*1024*1024});process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');const count=Number(result.stdout?.match(/^# tests (\d+)$/m)?.[1]);if(!Number.isSafeInteger(expected.cases)||expected.cases<1)throw Error('invalid case anchor');if(Number(result.stdout?.match(/^# pass (\d+)$/m)?.[1])!==expected.cases||Number(result.stdout?.match(/^# skipped (\d+)$/m)?.[1])!==0||Number(result.stdout?.match(/^# todo (\d+)$/m)?.[1])!==0)throw Error('p5 incomplete/failed/skipped cases');if(count!==expected.cases)throw Error('p5 case count mismatch: '+count+' != '+expected.cases);process.exitCode=result.status??1;if(result.error)throw result.error;}
}catch(error){console.error(error.message);process.exitCode=1;}
