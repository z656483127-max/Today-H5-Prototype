import module from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const ROOT = 'C:/Users/Administrator/Desktop/Today-H5-Prototype';
module.registerHooks({ resolve(s,c,n){
  if(s==='next/server') return {url:pathToFileURL(path.join(ROOT,'node_modules','next','server.js')).href, shortCircuit:true};
  if(s.startsWith('@/')){const b=path.join(ROOT,s.slice(2));for(const cand of [b+'.js',path.join(b,'index.js')]) if(fs.existsSync(cand)) return {url:pathToFileURL(cand).href,shortCircuit:true}; return {url:pathToFileURL(b).href,shortCircuit:true};}
  return n(s,c);
}});
const ns = await import('next/server');
console.log('ns keys', Object.keys(ns));
console.log('NextResponse', typeof ns.NextResponse, typeof ns.default?.NextResponse);
const r = await import(pathToFileURL(path.join(ROOT,'app/api/tomorrow/tasks/route.js')).href);
console.log('route loaded');

