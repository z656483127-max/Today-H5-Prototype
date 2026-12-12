
import { rememberExplicit, explicitMemoryText } from './server/tomorrow/application/explicitMemory.js';
import { createMemoryStore } from './server/tomorrow/memory.js';
const actor = 'own-test-explicit';
const text = '记住：我的发布会定在 12 月 20 日，地点是杭州西溪';
console.log('body:', explicitMemoryText(text));
const r = rememberExplicit(actor, text);
console.log('rememberExplicit:', JSON.stringify(r));
const facts = createMemoryStore().list({ actor, scope: 'global' }).items || [];
console.log('facts:', facts.length);
for (const f of facts.slice(-5)) console.log(' ', JSON.stringify({ text: f.text, source: f.source }));
