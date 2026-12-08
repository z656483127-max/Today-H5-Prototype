// Deliberate reviewed update only; CI never runs this command.
const fs=require('node:fs');const {snapshot}=require('./p5-integrity.cjs');
const cases=Number(process.argv[2]);if(!Number.isSafeInteger(cases)||cases<1)throw Error('Supply reviewed case count');
fs.writeFileSync(require('node:path').join(__dirname,'p5-manifest.json'),JSON.stringify({...snapshot(),cases},null,2)+'\n');
