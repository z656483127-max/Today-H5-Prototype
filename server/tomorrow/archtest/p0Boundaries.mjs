const domain = 'server/tomorrow/';
const coreRoutes = new Set(['feed','feed/wake','plan','plan/confirm','tasks','tasks/[taskId]',
  'tasks/[taskId]/state','task-states','feedback','feedback/[id]'].map(name => 'app/api/tomorrow/' + name + '/route.js'));
const storage = /^(?:server\/store\/|server\/tomorrow\/(?:authn\/(?:ownerStore|store)|(?:feedback|suppression|brake|candidatePipeline|calendarStore|sceneContext|messageStore|memory)(?:\.js|\/)|judge\/wakeStore\.js|events\/(?:record|state)\.js|readModels\/))/;
const presentation = /^server\/tomorrow\/(?:presentation\/|brief\.js$|cardFeedbackReasons\.js$)/;
const concreteProvider = /^(?:lib\/llm\.js|server\/ports\/(?:fakePlanner|plannerGateway)\.js)$/;
const updateServices = new Set([domain + 'runService.js', domain + 'planService.js']);
const planningSource = /^(?:server\/tomorrow\/rules\.js|server\/ports\/(?:planning|plannerGateway|fakePlanner|structuredModel)\.js)$/;
const modelUses = new Set(['dynamicLayout','fourSelf','memoryExtract','patternL2','powerPressure','riskL3','runService']
  .map(name => domain + name + '.js'));

export function p0Violation(source, target) {
  if (source === domain+'events/ingest.js' && storage.test(target)) return 'P0-1';
  // The L4 brake workflow owns manual overrides and assembles their response. Routes must still call a service.
  const storageOwner = storage.test(source) && source !== domain+'brake.js';
  if ((source.startsWith(domain+'judge/') || storageOwner || source === domain+'messageReactions.js') &&
      (presentation.test(target) || /^(?:public|components|app)\//.test(target))) return 'P0-3';
  if (coreRoutes.has(source) && (storage.test(target) || target.startsWith(domain+'judge/'))) return 'P0-4';
  if (source.startsWith(domain+'judge/') && /^server\/tomorrow\/brake(?:Policy)?\.js$/.test(target)) return 'P0-5';
  if (updateServices.has(source) && planningSource.test(target)) return 'P0-6';
  if ((modelUses.has(source) || source.startsWith(domain+'application/')) && concreteProvider.test(target)) return 'P0-6';
  return null;
}

export function p0Violations(graph) {
  const found = [];
  for (const [source, imports] of graph) {
    for (const target of imports) {
      const rule = p0Violation(source, target);
      if (rule) found.push({ rule, source, target });
    }
  }
  return found.sort((a, b) => a.rule.localeCompare(b.rule) || a.source.localeCompare(b.source) || a.target.localeCompare(b.target));
}
