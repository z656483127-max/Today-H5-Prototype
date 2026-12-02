import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dependencies, importEdges, localTarget, parseProgram } from './importGraph.mjs';
import { layerOf as historicalLayerOf } from './fiveLayersHistorical.mjs';

export const target = 40;
export const root = fileURLToPath(new URL('../../../', import.meta.url));
const floor = 'server/tomorrow/';
const inHistoricalScope = file => /^(server|app\/api|public|lib|components)\//.test(file);

// Files introduced since 6174355 outside its mapped directories. Each entry is
// reviewed by responsibility. Pure code dictionaries are the only shared exclusions.
const additions = new Map();
function addFiles(layer, names) {
  for (const name of names) additions.set(floor + name + '.js', layer);
}
addFiles(4, ['application/briefViews', 'application/feed', 'application/feedback', 'application/plans',
  'application/tasks', 'application/wakes', 'application/layoutProfile']);
addFiles(3, ['readModels/briefContext', 'readModels/feed', 'readModels/notificationHold']);
// Gates model/rule/fallback and checks anchors; it never reads persisted state.
addFiles(2, ['readModels/layoutProfile']);
addFiles(5, ['presentation/brief', 'presentation/briefViews', 'presentation/feed', 'presentation/feedResponse',
  'contracts/notificationAction', 'presentation/notificationHold']);
addFiles('shared-contract', ['contracts/cardFeedback', 'contracts/feedbackAxes', 'contracts/layoutSuggestions']);
additions.set('lib/contracts/messageReactions.cjs', 'shared-contract');

// Entry services coordinate owner-scoped reads, updates and protocol decisions.
addFiles(4, ['application/calendar', 'application/chat', 'application/profile', 'application/taboos',
  'application/voice', 'application/voiceNotes']);
addFiles(3, ['chat/turn', 'chat/context', 'chat/admission', 'readModels/profile', 'readModels/taboos',
  'readModels/voiceResult', 'voiceNoteStore']);
addFiles(2, ['chat/reply']);
addFiles(5, ['presentation/voice', 'presentation/profile', 'presentation/atlas']);
// The old voice paths now expose only compatibility exports for HTTP and note callers.
addFiles(5, ['voiceHttp']);
addFiles(4, ['voiceNotes']);

// Original map exclusions have an explicit disposition in the complete view.
// Both views are ratcheted, so moving calls to a previously omitted owner/legacy
// store cannot make an existing route-to-store dependency disappear from the gate.
const completeMap = new Map();
function supplemental(layer, ...names) { for (const name of names) completeMap.set(name, layer); }
supplemental(2, floor + 'priorityOf.js', floor + 'events/identity.js', 'lib/memory.js');
supplemental(3, floor + 'authn/ownerStore.js', floor + 'authn/store.js', floor + 'preferences.js',
  floor + 'judge/wakeStore.js', 'lib/store.js');
supplemental(4, floor + 'billing/providerDispatch.js', 'lib/scheduler.js', 'instrumentation.js');
supplemental(5, 'lib/tomorrowClient.js', 'lib/api.js', 'lib/cards.js', 'lib/cardgen.js',
  'lib/ui/onboarding-steps.js', 'lib/ui/settings-nav.js');
supplemental('shared-contract', floor + 'feedbackId.js');
supplemental('infrastructure', 'lib/rateLimit.js', 'middleware.js',
  ...['actor.js', 'ownerRead.js', 'parseJsonObject.js', 'errorEnvelope.js', 'fileLock.js', 'authn/config.js',
    'authn/http.js', 'authn/index.js', 'authn/loginLimiter.js', 'authn/provision.mjs'].map(name => floor + name));
supplemental('external-domain', 'server/tck/actions.mjs', 'lib/demo.js', 'lib/demo/share-sample.js', 'lib/fake.js');

export function classify(file, complete = false) {
  if (complete && completeMap.has(file)) return completeMap.get(file);
  if (complete && file.endsWith('.css')) return 'asset';
  if (complete && file.startsWith('app/')) return 5;
  if (additions.has(file)) return additions.get(file);
  const original = historicalLayerOf(file);
  if (original > 0) return original;
  if (original < 0) return 'external-domain';
  if (completeMap.has(file) || !inHistoricalScope(file)) return 'original-exclusion';
  return 'unclassified';
}

function* publicScripts(directory, relative = 'public') {
  for (const entry of readdirSync(path.join(directory, relative), { withFileTypes: true })) {
    const file = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) yield* publicScripts(directory, file);
    else if (entry.isFile() && /\.(?:[cm]?[jt]s|[jt]sx)$/.test(file) && !/\.(?:test|spec|d)\.[^.]+$/.test(file)) yield file;
  }
}

export function inspectEdges(graph) {
  const result = { originalScope: [], complete: [], unclassified: [], contractImports: [] };
  for (const [from, imports] of graph) {
    if (classify(from, true) === 'unclassified') result.unclassified.push(from);
    for (const to of imports) {
      if (classify(from, true) === 'shared-contract' && classify(to, true) !== 'shared-contract') {
        result.contractImports.push(from + ' -> ' + to);
      }
      for (const profile of ['originalScope', 'complete']) {
        if (profile === 'originalScope' && !inHistoricalScope(from)) continue;
        const a = classify(from, profile === 'complete'), b = classify(to, profile === 'complete');
        if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) >= 2) {
          result[profile].push('L' + a + '->L' + b + ' ' + from + ' -> ' + to);
        }
      }
    }
  }
  for (const list of Object.values(result)) list.sort();
  return result;
}

export function scan(directory = root) {
  const graph = importEdges(directory);
  const extras = [...publicScripts(directory), ...['middleware.js', 'instrumentation.js'].filter(f => existsSync(path.join(directory, f)))];
  const files = new Set([...graph.keys(), ...extras]);
  for (const file of extras) {
    const program = parseProgram(file, readFileSync(path.join(directory, file), 'utf8'));
    graph.set(file, new Set([...dependencies(program)].map(spec => localTarget(file, spec, files)).filter(Boolean)));
  }
  return inspectEdges(graph);
}

export function baselineLines(result) {
  return ['originalScope', 'complete'].flatMap(profile => result[profile].map(edge => profile + ' ' + edge));
}

export function compareBaseline(known, actual) {
  const current = new Set(actual), approved = new Set(known);
  return { added: actual.filter(edge => !approved.has(edge)), removed: known.filter(edge => !current.has(edge)) };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const mode = process.argv[2];
  if (!['--list', '--target'].includes(mode)) {
    console.error('Usage: node server/tomorrow/archtest/fiveLayers.mjs --list | --target');
    process.exitCode = 2;
  } else {
    const result = scan();
    if (mode === '--list') console.log(baselineLines(result).join('\n'));
    else {
      console.log('原范围补图 ' + result.originalScope.length + '；完整运行时 ' + result.complete.length + '；目标 ≤ ' + target);
      if (result.originalScope.length > target || result.complete.length > target) process.exitCode = 1;
    }
    if (result.unclassified.length || result.contractImports.length) {
      console.error('尚待归层或契约依赖复核', result.unclassified, result.contractImports);
      process.exitCode = 1;
    }
  }
}
