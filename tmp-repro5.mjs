import module from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const W = 'C:/Users/Administrator/Desktop/Today-H5-Prototype';
module.registerHooks({ resolve(s,c,n){
  if(s==='next/server'){ console.log('HOOK', c.parentURL); return {url:pathToFileURL(path.join(W,'node_modules','next','server.js')).href, shortCircuit:true}; }
  return n(s,c);
}});
const c = await import('next/server');
console.log('keys',Object.keys(c));
console.log('default keys', c.default && Object.keys(c.default));
console.log('NR', c.NextResponse, 'default.NR', c.default && c.default.NextResponse);
console.log('module.exports', c['module.exports'] && typeof c['module.exports'].NextResponse);

