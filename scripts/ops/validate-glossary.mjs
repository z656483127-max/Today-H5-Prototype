#!/usr/bin/env node
// Minimal validator for docs/glossary/lexicon.json (cc/muse/gpt shared glossary).
// No runtime use: this only keeps the canonical glossary machine-checkable.
// Run: node scripts/ops/validate-glossary.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const file = path.join(repoRoot, 'docs', 'glossary', 'lexicon.json');
const errors = [];
const fail = (m) => errors.push(m);
let doc;
try {
  doc = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (error) {
  console.error('[glossary] cannot parse ' + file + ': ' + error.message);
  process.exit(1);
}
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
if (doc.version !== 1) fail('version must be 1');
if (!isStr(doc.updatedAt)) fail('updatedAt missing');
if (!Array.isArray(doc.terms) || !doc.terms.length) fail('terms must be a non-empty array');
if (!Array.isArray(doc.intentExamples)) fail('intentExamples must be an array');
if (!Array.isArray(doc.agentRules) || !doc.agentRules.every(isStr)) fail('agentRules must be strings');

const termIds = new Set();
for (const [i, t] of (doc.terms || []).entries()) {
  const at = 'terms[' + i + ']';
  for (const k of ['id', 'zh', 'en', 'definition', 'where']) if (!isStr(t[k])) fail(at + '.' + k + ' must be a non-empty string');
  if (!Array.isArray(t.aliases)) fail(at + '.aliases must be an array');
  if (!Array.isArray(t.notToConfuse)) fail(at + '.notToConfuse must be an array');
  if (isStr(t.id)) {
    if (termIds.has(t.id)) fail(at + ' duplicate id ' + t.id);
    termIds.add(t.id);
  }
}
const intentIds = new Set();
const routes = new Set(['chat', 'plan']);
const statuses = new Set(['confirmed', 'needs_product_decision']);
for (const [i, e] of (doc.intentExamples || []).entries()) {
  const at = 'intentExamples[' + i + ']';
  for (const k of ['id', 'utterance', 'expectedRoute', 'expect', 'status', 'source']) if (!isStr(e[k])) fail(at + '.' + k + ' must be a non-empty string');
  if (!routes.has(e.expectedRoute)) fail(at + ' expectedRoute must be chat|plan');
  if (!statuses.has(e.status)) fail(at + ' status must be confirmed|needs_product_decision');
  if (isStr(e.id)) {
    if (intentIds.has(e.id)) fail(at + ' duplicate id ' + e.id);
    intentIds.add(e.id);
  }
}
if (errors.length) {
  console.error('[glossary] INVALID (' + errors.length + ')');
  for (const e of errors) console.error(' - ' + e);
  process.exit(1);
}
console.log('[glossary] OK: ' + doc.terms.length + ' terms, ' + doc.intentExamples.length + ' intent examples, ' + doc.agentRules.length + ' agent rules');
