// Original data/labels stay byte-frozen. Two approved old-contract differences remain explicit.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {evaluateLegacyBenchmark,APPROVED_LEGACY_DIFFERENCES} from './legacyBenchmark.js';
const bytes=readFileSync(new URL('./holdout.json',import.meta.url));
const benchmark=JSON.parse(bytes.toString('utf8'));
test('legacy 31 examples: report 29 exact + 2 approved contract differences; no hidden relabeling',()=>{
 const report=evaluateLegacyBenchmark(benchmark);
 console.info(JSON.stringify({benchmark:report.kind,cases:report.cases,assertions:report.assertions,exactCases:report.exactCases,contractDifferences:report.contractDifferences,unexpectedDifferences:report.unexpectedDifferences}));
 assert.equal(report.cases,31);assert.equal(report.assertions,33);assert.equal(report.exactCases,29);
 assert.deepEqual(report.unexpectedDifferences,[]);
 assert.deepEqual(report.contractDifferences,APPROVED_LEGACY_DIFFERENCES.map(({reason,...row})=>row));
});
test('original benchmark and labels remain frozen, including known old-contract expectations',()=>{
 assert.equal(benchmark.meta.frozen,true);
 assert.equal(createHash('sha256').update(bytes.toString('utf8').replace(/\r\n/g,'\n')).digest('hex'),'df90cef492aa64dfbf974a355561bda01ded3d75df2e9c0789e946df53076478');
});
