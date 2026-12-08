import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { importEdges, parseProgram, runtimeSources } from './importGraph.mjs';
import { p0Violation, p0Violations } from './p0Boundaries.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));

test('P0 boundaries hold for production imports, including re-exports and literal dynamic imports', () => {
  assert.deepEqual(p0Violations(importEdges(root)), []);
});

test('architecture rules distinguish data stores, presentation and concrete providers from ports', () => {
  const domain = 'server/tomorrow/';
  for (const [rule, source, target] of [
    ['P0-1',domain+'events/ingest.js','server/store/sqlite.js'],
    ['P0-3',domain+'judge/decide.js',domain+'presentation/feed.js'],
    ['P0-3',domain+'judge/notificationPolicy.js',domain+'presentation/notificationHold.js'],
    ['P0-3',domain+'readModels/notificationHold.js',domain+'presentation/notificationHold.js'],
    [null,domain+'brake.js',domain+'presentation/notificationHold.js'],
    ['P0-3',domain+'feedback.js','public/tomorrow-reactions.js'],
    ['P0-4','app/api/tomorrow/tasks/[taskId]/state/route.js',domain+'authn/ownerStore.js'],
    ['P0-4','app/api/tomorrow/feed/route.js',domain+'judge/decide.js'],
    ['P0-5',domain+'judge/decide.js',domain+'brake.js'],
    ['P0-6',domain+'runService.js','server/ports/fakePlanner.js'],
    ['P0-6',domain+'runService.js','server/ports/planning.js'],
    ['P0-6',domain+'planService.js',domain+'rules.js'],
    [null,domain+'runService.js','server/store/planDrafts.js'],
    [null,domain+'modelPreview.js','server/ports/planning.js'],
    [null,domain+'events/ingest.js',domain+'judge/eventIntake.js'],
  ]) assert.equal(p0Violation(source, target), rule, source+' -> '+target);
});

test('the event intake contains no database primitive and tagging functions have one implementation', () => {
  const ingest = readFileSync(path.join(root,'server/tomorrow/events/ingest.js'),'utf8');
  assert.doesNotMatch(ingest,/\bDatabaseSync\b|\bnode:sqlite\b|\.(?:prepare|exec)\s*\(|\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i);
  const definitions = { buildTags: [], depthOf: [] };
  for (const file of runtimeSources(root)) {
    const text = readFileSync(path.join(root,file),'utf8');
    if (!/\b(?:buildTags|depthOf)\b/.test(text)) continue;
    for (const node of parseProgram(file,text).body) {
      const decl = node.declaration || node;
      if (decl.type === 'FunctionDeclaration' && decl.id?.name in definitions) definitions[decl.id.name].push(file);
      if (decl.type === 'VariableDeclaration') {
        for (const v of decl.declarations) if (v.id?.name in definitions && /FunctionExpression$/.test(v.init?.type || '')) definitions[v.id.name].push(file);
      }
    }
  }
  assert.deepEqual(definitions, { buildTags: ['server/tomorrow/judge/behaviorTag.js'], depthOf: ['server/tomorrow/judge/behaviorTag.js'] });
});
