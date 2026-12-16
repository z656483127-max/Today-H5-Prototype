// Compare call sites, not just counts: removing one legacy call cannot pay for another.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import assert from 'node:assert/strict';

function rawCalls(source) {
  const tree = ts.createSourceFile('source.ts',source,ts.ScriptTarget.Latest,true);
  const calls = [];
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text :
        ts.isElementAccessExpression(callee) ? callee.argumentExpression.text : callee.text;
      if (name === 'fetch' || name === 'nativeFetch') calls.push(node.getText(tree));
    }
    ts.forEachChild(node,visit);
  }
  visit(tree);
  return calls;
}
assert.equal(rawCalls("/* fetch(x) */ window.fetch('/a'); fetch('/b'); self['fetch'](url)").length,3);
const files = execFileSync('git',['ls-files','-z','public','frontend/classic/src'],{encoding:'utf8'})
  .split('\0').filter(f=>/\.(?:[cm]?js|ts|html)$/.test(f) && !f.startsWith('public/build/'));
const sites = {};
for (const file of files) {
  const source = readFileSync(file,'utf8').replaceAll('\r\n','\n');
  const chunks = file.endsWith('.html') ? [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]) : [source];
  const ids = chunks.flatMap(rawCalls).map(call=>createHash('sha256').update(call).digest('hex').slice(0,16)).sort();
  if (ids.length) sites[file]=ids;
}
if (process.argv.includes('--inventory')) console.log(JSON.stringify(sites,null,2));
else {
  const allowed = JSON.parse(readFileSync(new URL('./classic-fetch-sites.json',import.meta.url)));
  assert.deepEqual(sites,allowed,'Review raw requests. Use TomorrowAPI.getResult or TM.api.');
  console.log('PASS classic request inventory',Object.keys(sites).length,'files');
}
